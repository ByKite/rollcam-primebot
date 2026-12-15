import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import {
  SAFETY_CORRIDOR_CLEARANCE_M,
  STUDIO_SCENES,
  headroom,
  type CompiledShot,
  type RobotModel,
  type StudioScene,
  type TrajectoryPoint,
} from '../engine/rollcamCompiler';
import { createOakFloorTexture, createStudioWallTexture, createWalnutTexture } from './studioTextures';

export type CameraPreset = 'studio' | 'hdk' | 'top';

export interface LiveTelemetryHud {
  t: number;
  heightCm: number;
  speedMps: number;
  clearanceCm: number;
  neckLight: number;
  focalMm: number;
  tallyState: string;
  phase: string;
  actionName: string;
  imuRaw: number;
  gimbalRes: number;
  rollDeg: number;
}

interface RollCamStageProps {
  shot: CompiledShot;
  previousShot: CompiledShot | null;
  robotModel: RobotModel;
  sceneVariant: StudioScene;
  gimbalEnabled: boolean;
  isPlaying: boolean;
  eStop: boolean;
  fullscreen: boolean;
  cameraPreset: CameraPreset;
  onCameraPresetChange: (preset: CameraPreset) => void;
  onTriggerEStop: (source: '3d_back_tap' | 'toolbar') => void;
  onHudUpdate: (hud: LiveTelemetryHud) => void;
}

declare global {
  interface Window {
    __ROLLCAM_STAGE__?: {
      seek: (sec: number) => void;
      isModelReady: () => boolean;
      getDuration: () => number;
    };
  }
}

function rosToThree(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(x, z, y);
}

function rosYawToThreeRotY(rosYaw: number): number {
  return Math.atan2(Math.cos(rosYaw), Math.sin(rosYaw));
}

function focalMmToVerticalFov(focalMm: number): number {
  const effectiveMm = Math.max(24, focalMm * 1.24);
  const rad = 2 * Math.atan(24 / (2 * effectiveMm));
  return (rad * 180) / Math.PI;
}

interface StudioHandles {
  steamParticles: THREE.Mesh[];
  applySceneVariant: (variant: StudioScene) => void;
  disposables: Array<{ dispose: () => void }>;
}

function buildCreatorStudio(scene: THREE.Scene, initialVariant: StudioScene): StudioHandles {
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  const oakTex = track(createOakFloorTexture());
  const walnutTex = track(createWalnutTexture());
  const wallTex = track(createStudioWallTexture());

  // Daylight architectural studio floor
  const floor = new THREE.Mesh(
    track(new THREE.PlaneGeometry(5.6, 5.0)),
    track(new THREE.MeshStandardMaterial({ map: oakTex, roughness: 0.72, metalness: 0.04 })),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const wallMat = track(new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.92, metalness: 0.0 }));
  const backWall = new THREE.Mesh(track(new THREE.PlaneGeometry(5.6, 2.8)), wallMat);
  backWall.position.set(0, 1.4, -2.35);
  backWall.receiveShadow = true;
  scene.add(backWall);

  const leftWall = new THREE.Mesh(track(new THREE.PlaneGeometry(5.0, 2.8)), wallMat);
  leftWall.position.set(-2.7, 1.4, 0.1);
  leftWall.rotation.y = Math.PI / 2;
  leftWall.receiveShadow = true;
  scene.add(leftWall);

  // Warm daylight studio window (left wall)
  const windowGlow = new THREE.Mesh(
    track(new THREE.PlaneGeometry(2.2, 1.72)),
    track(new THREE.MeshBasicMaterial({ color: '#FFFBF2' })),
  );
  windowGlow.position.set(-2.68, 1.48, 0.12);
  windowGlow.rotation.y = Math.PI / 2;
  scene.add(windowGlow);

  const mullionMat = track(new THREE.MeshStandardMaterial({ color: '#9DA3AE', roughness: 0.48, metalness: 0.25 }));
  const borderTop = new THREE.Mesh(track(new THREE.BoxGeometry(0.024, 0.028, 2.24)), mullionMat);
  borderTop.position.set(-2.665, 2.34, 0.12);
  scene.add(borderTop);
  const borderBot = new THREE.Mesh(track(new THREE.BoxGeometry(0.024, 0.032, 2.24)), mullionMat);
  borderBot.position.set(-2.665, 0.62, 0.12);
  scene.add(borderBot);
  for (const dz of [-0.96, 0.12, 1.2]) {
    const vBar = new THREE.Mesh(track(new THREE.BoxGeometry(0.02, 1.72, 0.022)), mullionMat);
    vBar.position.set(-2.665, 1.48, dz);
    scene.add(vBar);
  }

  // Soft floor daylight reflection patch
  const sunPatch = new THREE.Mesh(
    track(new THREE.PlaneGeometry(2.3, 1.7)),
    track(new THREE.MeshBasicMaterial({ color: '#FFF7E6', transparent: true, opacity: 0.22, depthWrite: false })),
  );
  sunPatch.rotation.x = -Math.PI / 2;
  sunPatch.position.set(-0.92, 0.003, 0.35);
  scene.add(sunPatch);

  // Vertical walnut acoustic slats behind coffee bridge table
  const slatMat = track(new THREE.MeshStandardMaterial({ color: '#7D5B3E', roughness: 0.64, metalness: 0.05 }));
  const slatGeo = track(new THREE.BoxGeometry(0.045, 2.55, 0.026));
  for (let i = 0; i < 22; i += 1) {
    const slat = new THREE.Mesh(slatGeo, slatMat);
    slat.position.set(-1.05 + i * 0.1, 1.32, -2.32);
    slat.castShadow = true;
    slat.receiveShadow = true;
    scene.add(slat);
  }

  // Subtle architectural planter on far right corner (clear of robot silhouette)
  const planterGroup = new THREE.Group();
  planterGroup.position.set(2.05, 0, -1.65);
  const pot = new THREE.Mesh(
    track(new THREE.CylinderGeometry(0.18, 0.14, 0.34, 22)),
    track(new THREE.MeshStandardMaterial({ color: '#DDD8CE', roughness: 0.8 })),
  );
  pot.position.y = 0.17;
  pot.castShadow = true;
  pot.receiveShadow = true;
  planterGroup.add(pot);
  const leafMat = track(new THREE.MeshStandardMaterial({ color: '#4B6B4F', roughness: 0.62 }));
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const stemH = 0.38 + (i % 3) * 0.15;
    const stem = new THREE.Mesh(track(new THREE.CylinderGeometry(0.006, 0.009, stemH, 8)), leafMat);
    stem.position.set(Math.cos(a) * 0.05, 0.32 + stemH / 2, Math.sin(a) * 0.05);
    stem.rotation.z = -Math.cos(a) * 0.25;
    stem.rotation.x = Math.sin(a) * 0.25;
    planterGroup.add(stem);
    const leaf = new THREE.Mesh(track(new THREE.SphereGeometry(0.11, 10, 10)), leafMat);
    leaf.scale.set(1.1, 0.15, 0.72);
    leaf.position.set(Math.cos(a) * 0.15, 0.34 + stemH, Math.sin(a) * 0.15);
    leaf.rotation.y = -a;
    leaf.rotation.z = 0.28;
    leaf.castShadow = true;
    planterGroup.add(leaf);
  }
  scene.add(planterGroup);

  // --- HERO SUBJECT: Open-Span Walnut Bridge Table (1:1 synced with shared/rollcam_config.json) ---
  // X[-0.76, 0.76] (1.52m), Y[-0.45, 0.45] (0.90m), legs |X| in [0.64, 0.76] -> 1.28m open inner bay!
  const islandGroup = new THREE.Group();
  const walnutMat = track(new THREE.MeshStandardMaterial({ map: walnutTex, roughness: 0.48, metalness: 0.06 }));
  const legMat = track(new THREE.MeshStandardMaterial({ color: '#2E323A', roughness: 0.52, metalness: 0.32 }));
  const darkMetalMat = track(new THREE.MeshStandardMaterial({ color: '#343942', roughness: 0.56, metalness: 0.26 }));

  const tabletop = new THREE.Mesh(track(new THREE.BoxGeometry(1.52, 0.06, 0.9)), walnutMat);
  tabletop.castShadow = true;
  tabletop.receiveShadow = true;
  islandGroup.add(tabletop);

  // Two side panel legs (X: [-0.76,-0.64] and [0.64,0.76]) — ZERO central pedestal!
  const legGeo = track(new THREE.BoxGeometry(0.12, 1.0, 0.9));
  const leftLeg = new THREE.Mesh(legGeo, legMat);
  leftLeg.castShadow = true;
  leftLeg.receiveShadow = true;
  islandGroup.add(leftLeg);

  const rightLeg = new THREE.Mesh(legGeo, legMat);
  rightLeg.castShadow = true;
  rightLeg.receiveShadow = true;
  islandGroup.add(rightLeg);

  // Recessed warm LED bar under tabletop illuminating the open bay for quadruped reveal
  const underLedMat = track(
    new THREE.MeshBasicMaterial({ color: '#FFEBD0', transparent: true, opacity: 0.85 }),
  );
  const underLedStrip = new THREE.Mesh(track(new THREE.BoxGeometry(1.18, 0.008, 0.018)), underLedMat);
  islandGroup.add(underLedStrip);

  const underBayLight = new THREE.PointLight('#FFE8C8', 0.85, 1.8, 2);
  islandGroup.add(underBayLight);

  // Layer 1 Headroom Gate Laser Line at front edge of bridge table
  const gateBarMat = track(new THREE.MeshBasicMaterial({ color: '#0F766E', transparent: true, opacity: 0.88 }));
  const gateBar = new THREE.Mesh(track(new THREE.BoxGeometry(1.26, 0.009, 0.009)), gateBarMat);
  gateBar.layers.set(1);
  islandGroup.add(gateBar);

  // Layer 1 Safety Corridor Perimeter (0.28m clearance halo around bridge table)
  const cw = 1.52 + SAFETY_CORRIDOR_CLEARANCE_M * 2;
  const cd = 0.9 + SAFETY_CORRIDOR_CLEARANCE_M * 2;
  const corridorPts = [
    new THREE.Vector3(-cw / 2, 0.009, -cd / 2),
    new THREE.Vector3(cw / 2, 0.009, -cd / 2),
    new THREE.Vector3(cw / 2, 0.009, cd / 2),
    new THREE.Vector3(-cw / 2, 0.009, cd / 2),
    new THREE.Vector3(-cw / 2, 0.009, -cd / 2),
  ];
  const corridorGeo = track(new THREE.BufferGeometry().setFromPoints(corridorPts));
  const corridorMat = track(
    new THREE.LineDashedMaterial({ color: '#0F766E', dashSize: 0.08, gapSize: 0.05, transparent: true, opacity: 0.72 }),
  );
  const corridorLine = new THREE.Line(corridorGeo, corridorMat);
  corridorLine.computeLineDistances();
  corridorLine.layers.set(1);
  islandGroup.add(corridorLine);

  // --- TABLETOP HERO PROPS (placed at local Y=0 = exact tabletop top surface) ---
  const propsGroup = new THREE.Group();
  islandGroup.add(propsGroup);

  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: '#FFFFFF',
      roughness: 0.08,
      metalness: 0.0,
      transmission: 0.74,
      transparent: true,
      opacity: 0.82,
      ior: 1.48,
    }),
  );
  const coffeeLiquidMat = track(new THREE.MeshStandardMaterial({ color: '#4B2312', roughness: 0.18, metalness: 0.1 }));
  const ceramicWhiteMat = track(new THREE.MeshStandardMaterial({ color: '#F5F2EB', roughness: 0.36, metalness: 0.04 }));
  const matteBlackMat = track(new THREE.MeshStandardMaterial({ color: '#191C21', roughness: 0.46, metalness: 0.35 }));

  // 1) Center-front (0, 0, 0.14): V60 Glass Carafe + Dripper + Scale + Cup
  const scaleBase = new THREE.Mesh(track(new THREE.BoxGeometry(0.16, 0.022, 0.16)), darkMetalMat);
  scaleBase.position.set(0, 0.011, 0.14);
  scaleBase.castShadow = true;
  propsGroup.add(scaleBase);

  const carafe = new THREE.Mesh(track(new THREE.CylinderGeometry(0.042, 0.062, 0.11, 26)), glassMat);
  carafe.position.set(0, 0.078, 0.14);
  carafe.castShadow = true;
  propsGroup.add(carafe);

  const coffeeBody = new THREE.Mesh(track(new THREE.CylinderGeometry(0.052, 0.058, 0.048, 22)), coffeeLiquidMat);
  coffeeBody.position.set(0, 0.048, 0.14);
  propsGroup.add(coffeeBody);

  const dripper = new THREE.Mesh(track(new THREE.CylinderGeometry(0.064, 0.018, 0.076, 26, 1, true)), ceramicWhiteMat);
  dripper.position.set(0, 0.165, 0.14);
  dripper.castShadow = true;
  propsGroup.add(dripper);

  const cup = new THREE.Mesh(track(new THREE.CylinderGeometry(0.038, 0.03, 0.068, 22)), ceramicWhiteMat);
  cup.position.set(-0.15, 0.034, 0.18);
  cup.castShadow = true;
  propsGroup.add(cup);
  const cupCoffee = new THREE.Mesh(track(new THREE.CylinderGeometry(0.034, 0.034, 0.008, 18)), coffeeLiquidMat);
  cupCoffee.position.set(-0.15, 0.062, 0.18);
  propsGroup.add(cupCoffee);

  // 2) Right-center (0.22, 0, 0.08): Matte Black Gooseneck Kettle (matches pour_over_kettle target)
  const kettleGroup = new THREE.Group();
  kettleGroup.position.set(0.22, 0, 0.08);
  const kettleBody = new THREE.Mesh(track(new THREE.CylinderGeometry(0.052, 0.068, 0.135, 26)), matteBlackMat);
  kettleBody.position.y = 0.068;
  kettleBody.castShadow = true;
  kettleGroup.add(kettleBody);
  const kettleLid = new THREE.Mesh(track(new THREE.CylinderGeometry(0.048, 0.05, 0.016, 22)), matteBlackMat);
  kettleLid.position.y = 0.14;
  kettleGroup.add(kettleLid);
  const lidKnob = new THREE.Mesh(track(new THREE.SphereGeometry(0.014, 14, 14)), walnutMat);
  lidKnob.position.y = 0.156;
  kettleGroup.add(lidKnob);
  const spoutCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.056, 0.03, 0),
    new THREE.Vector3(-0.105, 0.055, 0),
    new THREE.Vector3(-0.122, 0.125, 0),
    new THREE.Vector3(-0.146, 0.138, 0),
  ]);
  const spout = new THREE.Mesh(track(new THREE.TubeGeometry(spoutCurve, 16, 0.0065, 10, false)), matteBlackMat);
  spout.castShadow = true;
  kettleGroup.add(spout);
  const handle = new THREE.Mesh(track(new THREE.TorusGeometry(0.038, 0.008, 10, 18, Math.PI)), matteBlackMat);
  handle.position.set(0.062, 0.082, 0);
  handle.rotation.z = -Math.PI / 2;
  kettleGroup.add(handle);
  propsGroup.add(kettleGroup);

  // 3) Far-right (0.42, 0, -0.10): Craft Bench & 65% Keyboard + Lens
  const deskMat = new THREE.Mesh(
    track(new THREE.BoxGeometry(0.38, 0.005, 0.28)),
    track(new THREE.MeshStandardMaterial({ color: '#393E46', roughness: 0.85 })),
  );
  deskMat.position.set(0.42, 0.003, -0.1);
  deskMat.receiveShadow = true;
  propsGroup.add(deskMat);

  const kbCase = new THREE.Mesh(
    track(new THREE.BoxGeometry(0.24, 0.022, 0.095)),
    track(new THREE.MeshStandardMaterial({ color: '#E2E4E8', roughness: 0.35, metalness: 0.45 })),
  );
  kbCase.position.set(0.42, 0.016, -0.07);
  kbCase.rotation.y = -0.12;
  kbCase.castShadow = true;
  propsGroup.add(kbCase);

  const keycapBlock = new THREE.Mesh(
    track(new THREE.BoxGeometry(0.215, 0.01, 0.075)),
    track(new THREE.MeshStandardMaterial({ color: '#272B33', roughness: 0.65 })),
  );
  keycapBlock.position.set(0.42, 0.03, -0.07);
  keycapBlock.rotation.y = -0.12;
  propsGroup.add(keycapBlock);

  const accentEscKey = new THREE.Mesh(
    track(new THREE.BoxGeometry(0.02, 0.012, 0.02)),
    track(new THREE.MeshStandardMaterial({ color: '#D92D20', roughness: 0.4 })),
  );
  accentEscKey.position.set(0.326, 0.032, -0.102);
  accentEscKey.rotation.y = -0.12;
  propsGroup.add(accentEscKey);

  // 4) Left (-0.38, 0, -0.06): Coffee Bean Canister + Copper Tin
  const beanCanister = new THREE.Mesh(
    track(new THREE.CylinderGeometry(0.052, 0.052, 0.13, 22)),
    track(new THREE.MeshStandardMaterial({ color: '#D8CFC2', roughness: 0.35, metalness: 0.1 })),
  );
  beanCanister.position.set(-0.38, 0.065, -0.06);
  beanCanister.castShadow = true;
  propsGroup.add(beanCanister);

  const copperTin = new THREE.Mesh(
    track(new THREE.CylinderGeometry(0.044, 0.044, 0.1, 22)),
    track(new THREE.MeshStandardMaterial({ color: '#B8734B', roughness: 0.3, metalness: 0.65 })),
  );
  copperTin.position.set(-0.26, 0.05, -0.12);
  copperTin.castShadow = true;
  propsGroup.add(copperTin);

  // Gentle coffee steam wisps rising above V60 dripper
  const steamParticles: THREE.Mesh[] = [];
  const steamGeo = track(new THREE.SphereGeometry(0.016, 10, 10));
  for (let i = 0; i < 6; i += 1) {
    const p = new THREE.Mesh(
      steamGeo,
      track(new THREE.MeshBasicMaterial({ color: '#FFFFFF', transparent: true, opacity: 0.22, depthWrite: false })),
    );
    p.position.set(0, 0.22 + i * 0.045, 0.14);
    propsGroup.add(p);
    steamParticles.push(p);
  }

  scene.add(islandGroup);

  const applySceneVariant = (variant: StudioScene) => {
    const cfg = STUDIO_SCENES[variant];
    const underZ = cfg.table_top.z[0];
    const topZ = cfg.table_top.z[1];
    const thick = topZ - underZ;
    tabletop.position.set(0, underZ + thick / 2, 0);
    leftLeg.scale.set(1, underZ, 1);
    leftLeg.position.set(-0.7, underZ / 2, 0);
    rightLeg.scale.set(1, underZ, 1);
    rightLeg.position.set(0.7, underZ / 2, 0);
    underLedStrip.position.set(0, underZ - 0.005, 0.38);
    underBayLight.position.set(0, Math.max(0.24, underZ - 0.08), 0.22);
    propsGroup.position.set(0, topZ, 0);

    const hr = headroom(variant);
    const pass = hr.headroomStatus === 'HEADROOM_PASS';
    gateBar.position.set(0, underZ - 0.006, 0.455);
    gateBarMat.color.set(pass ? '#10B981' : '#DC2626');
  };

  applySceneVariant(initialVariant);

  return { steamParticles, applySceneVariant, disposables };
}

function buildMagneticGimbalRig(): {
  mountBase: THREE.Group;
  stabilizedHead: THREE.Group;
  lensAnchor: THREE.Object3D;
  tallyDotMat: THREE.MeshStandardMaterial;
  xt30LedMat: THREE.MeshStandardMaterial;
  beamMat: THREE.MeshBasicMaterial;
  disposables: Array<{ dispose: () => void }>;
} {
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(o: T): T => {
    disposables.push(o);
    return o;
  };

  const cncSilverMat = track(new THREE.MeshStandardMaterial({ color: '#CFD6DF', roughness: 0.26, metalness: 0.82 }));
  const anodizedMat = track(new THREE.MeshStandardMaterial({ color: '#1F242D', roughness: 0.34, metalness: 0.72 }));
  const orangeDamperMat = track(new THREE.MeshStandardMaterial({ color: '#EA580C', roughness: 0.58, metalness: 0.06 }));
  const xt30YellowMat = track(new THREE.MeshStandardMaterial({ color: '#EAB308', roughness: 0.42, metalness: 0.15 }));
  const cableMat = track(new THREE.MeshStandardMaterial({ color: '#17191E', roughness: 0.78 }));
  const phoneMat = track(new THREE.MeshStandardMaterial({ color: '#2B3038', roughness: 0.24, metalness: 0.68 }));
  const screenMat = track(
    new THREE.MeshStandardMaterial({ color: '#1E293B', emissive: '#334155', emissiveIntensity: 0.45, roughness: 0.15 }),
  );
  const tallyDotMat = track(
    new THREE.MeshStandardMaterial({ color: '#D92D20', emissive: '#D92D20', emissiveIntensity: 2.0 }),
  );
  const xt30LedMat = track(
    new THREE.MeshStandardMaterial({ color: '#10B981', emissive: '#10B981', emissiveIntensity: 1.8 }),
  );

  // Base plate + CNC chest/back mounting bracket + 4 visible orange 40A M3 dampers + yellow XT30 cable
  const mountBase = new THREE.Group();
  // Structural mounting arm reaching back (-Z) cleanly onto robot torso/back mount point (zero floating gap)
  const torsoBracket = new THREE.Mesh(track(new THREE.BoxGeometry(0.056, 0.022, 0.095)), anodizedMat);
  torsoBracket.position.set(0, -0.008, -0.052);
  torsoBracket.castShadow = true;
  mountBase.add(torsoBracket);

  const clampFlange = new THREE.Mesh(track(new THREE.BoxGeometry(0.072, 0.044, 0.014)), cncSilverMat);
  clampFlange.position.set(0, -0.01, -0.096);
  mountBase.add(clampFlange);

  const lowerPlate = new THREE.Mesh(track(new THREE.BoxGeometry(0.092, 0.01, 0.072)), cncSilverMat);
  lowerPlate.castShadow = true;
  mountBase.add(lowerPlate);

  const offsets: Array<[number, number]> = [
    [-0.034, -0.024],
    [0.034, -0.024],
    [-0.034, 0.024],
    [0.034, 0.024],
  ];
  offsets.forEach(([ox, oz]) => {
    const damper = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0085, 0.0085, 0.016, 14)), orangeDamperMat);
    damper.position.set(ox, 0.013, oz);
    damper.castShadow = true;
    mountBase.add(damper);
  });

  const upperPlate = new THREE.Mesh(track(new THREE.BoxGeometry(0.088, 0.008, 0.068)), cncSilverMat);
  upperPlate.position.set(0, 0.025, 0);
  mountBase.add(upperPlate);

  // Yellow XT30 connector block & braided cable loop on right side of plate
  const xt30Plug = new THREE.Mesh(track(new THREE.BoxGeometry(0.016, 0.012, 0.024)), xt30YellowMat);
  xt30Plug.position.set(0.054, 0.008, -0.016);
  mountBase.add(xt30Plug);

  const xt30Led = new THREE.Mesh(track(new THREE.SphereGeometry(0.0038, 10, 10)), xt30LedMat);
  xt30Led.position.set(0.062, 0.012, -0.016);
  mountBase.add(xt30Led);

  const cableCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.054, 0.012, -0.028),
    new THREE.Vector3(0.068, 0.026, -0.044),
    new THREE.Vector3(0.042, 0.042, -0.036),
    new THREE.Vector3(0.018, 0.036, -0.012),
  ]);
  const cableMesh = new THREE.Mesh(track(new THREE.TubeGeometry(cableCurve, 14, 0.0032, 8, false)), cableMat);
  mountBase.add(cableMesh);

  // 3-Axis stabilized head + horizontal titanium smartphone (+Z points forward toward subject)
  const stabilizedHead = new THREE.Group();
  const yawMotor = new THREE.Mesh(track(new THREE.CylinderGeometry(0.018, 0.018, 0.02, 18)), anodizedMat);
  yawMotor.position.set(0, 0.039, 0);
  stabilizedHead.add(yawMotor);

  const rollArm = new THREE.Mesh(track(new THREE.BoxGeometry(0.014, 0.052, 0.014)), anodizedMat);
  rollArm.position.set(0.042, 0.066, -0.01);
  stabilizedHead.add(rollArm);

  const pitchMotor = new THREE.Mesh(track(new THREE.CylinderGeometry(0.013, 0.013, 0.016, 16)), cncSilverMat);
  pitchMotor.rotation.z = Math.PI / 2;
  pitchMotor.position.set(0.048, 0.088, 0.004);
  stabilizedHead.add(pitchMotor);

  const phoneBody = new THREE.Mesh(track(new THREE.BoxGeometry(0.152, 0.074, 0.011)), phoneMat);
  phoneBody.position.set(0, 0.088, 0.01);
  phoneBody.castShadow = true;
  stabilizedHead.add(phoneBody);

  // Back preview screen (facing behind robot so studio viewer sees live monitor glow)
  const phoneScreen = new THREE.Mesh(track(new THREE.PlaneGeometry(0.142, 0.065)), screenMat);
  phoneScreen.position.set(0, 0.088, 0.004);
  phoneScreen.rotation.y = Math.PI;
  stabilizedHead.add(phoneScreen);

  // Camera lens cluster facing +Z toward subject
  const cameraBump = new THREE.Mesh(track(new THREE.BoxGeometry(0.038, 0.038, 0.004)), anodizedMat);
  cameraBump.position.set(-0.046, 0.098, 0.017);
  stabilizedHead.add(cameraBump);

  const lensRingMat = track(new THREE.MeshStandardMaterial({ color: '#64748B', roughness: 0.22, metalness: 0.88 }));
  for (const [lx, ly] of [
    [-0.054, 0.106],
    [-0.038, 0.098],
    [-0.054, 0.09],
  ] as const) {
    const ring = new THREE.Mesh(track(new THREE.CylinderGeometry(0.007, 0.007, 0.005, 14)), lensRingMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(lx, ly, 0.02);
    stabilizedHead.add(ring);
  }

  // Broadcast Tally LED dot
  const tallyDot = new THREE.Mesh(track(new THREE.SphereGeometry(0.006, 12, 12)), tallyDotMat);
  tallyDot.position.set(0.056, 0.112, 0.017);
  stabilizedHead.add(tallyDot);

  // Subtle volumetric warm fill-light cone on Layer 1 (studio visibility only)
  const beamMat = track(
    new THREE.MeshBasicMaterial({
      color: '#FFE8BF',
      transparent: true,
      opacity: 0.08,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  const beamCone = new THREE.Mesh(track(new THREE.ConeGeometry(0.28, 0.85, 20, 1, true)), beamMat);
  beamCone.rotation.x = -Math.PI / 2;
  beamCone.position.set(0, 0.05, 0.46);
  beamCone.layers.set(1);
  stabilizedHead.add(beamCone);

  const lensAnchor = new THREE.Object3D();
  lensAnchor.position.set(0, 0.092, 0.046);
  stabilizedHead.add(lensAnchor);

  return { mountBase, stabilizedHead, lensAnchor, tallyDotMat, xt30LedMat, beamMat, disposables };
}

export function RollCamStage({
  shot,
  previousShot,
  robotModel,
  sceneVariant,
  gimbalEnabled,
  isPlaying,
  eStop,
  fullscreen,
  cameraPreset,
  onCameraPresetChange,
  onTriggerEStop,
  onHudUpdate,
}: RollCamStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loadingLabel, setLoadingLabel] = useState<string>('载入 T1 Pro 3D 实体…');
  const [pipExpanded] = useState<boolean>(false);
  const [isMobileStacked, setIsMobileStacked] = useState<boolean>(false);
  const [pipRect, setPipRect] = useState({ width: 340, height: 191, margin: 14 });
  const [liveBadge, setLiveBadge] = useState({
    t: 0,
    heightCm: 54,
    clearanceCm: 32,
    focalMm: 28,
    tally: 'recording',
    actionName: 'BIPED_LOCOMOTION_WBC',
    neckLight: 65,
    rollDeg: 0,
  });

  const shotRef = useRef(shot);
  const prevShotRef = useRef(previousShot);
  const modelRef = useRef(robotModel);
  const sceneVarRef = useRef(sceneVariant);
  const gimbalRef = useRef(gimbalEnabled);
  const playingRef = useRef(isPlaying);
  const eStopRef = useRef(eStop);
  const presetRef = useRef<CameraPreset>(cameraPreset);
  const pipExpandedRef = useRef(pipExpanded);
  const playTimeRef = useRef(0);
  const onHudRef = useRef(onHudUpdate);
  const onEStopRef = useRef(onTriggerEStop);
  const onPresetRef = useRef(onCameraPresetChange);

  shotRef.current = shot;
  prevShotRef.current = previousShot;
  gimbalRef.current = gimbalEnabled;
  playingRef.current = isPlaying;
  eStopRef.current = eStop;
  presetRef.current = cameraPreset;
  pipExpandedRef.current = pipExpanded;
  onHudRef.current = onHudUpdate;
  onEStopRef.current = onTriggerEStop;
  onPresetRef.current = onCameraPresetChange;

  const rebuildRailRef = useRef<((s: CompiledShot, prev: CompiledShot | null) => void) | null>(null);
  const switchModelRef = useRef<((m: RobotModel) => void) | null>(null);
  const applySceneRef = useRef<((v: StudioScene) => void) | null>(null);
  const applyCameraPresetRef = useRef<((p: CameraPreset) => void) | null>(null);
  const triggerResizeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    playTimeRef.current = 0;
    rebuildRailRef.current?.(shot, previousShot);
  }, [shot, previousShot]);

  useEffect(() => {
    modelRef.current = robotModel;
    switchModelRef.current?.(robotModel);
  }, [robotModel]);

  useEffect(() => {
    sceneVarRef.current = sceneVariant;
    applySceneRef.current?.(sceneVariant);
  }, [sceneVariant]);

  useEffect(() => {
    applyCameraPresetRef.current?.(cameraPreset);
  }, [cameraPreset]);

  useEffect(() => {
    triggerResizeRef.current?.();
  }, [pipExpanded, fullscreen]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#EAECEF');
    scene.fog = new THREE.Fog('#EAECEF', 6.8, 14.2);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.07;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    // Main Studio Camera (closer 3/4 commercial framing)
    const studioCam = new THREE.PerspectiveCamera(37, 16 / 9, 0.06, 40);
    studioCam.position.set(1.92, 1.48, 2.52);
    studioCam.layers.enable(1);

    const controls = new OrbitControls(studioCam, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.target.set(-0.04, 0.56, 0.16);
    controls.minDistance = 0.32;
    controls.maxDistance = 6.2;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.update();

    const camGoalPos = new THREE.Vector3(1.92, 1.48, 2.52);
    const camGoalTarget = new THREE.Vector3(-0.04, 0.56, 0.16);
    let camTransitionActive = false;

    const onControlStart = () => {
      camTransitionActive = false;
      if (presetRef.current === 'hdk') {
        onPresetRef.current('studio');
      }
    };
    controls.addEventListener('start', onControlStart);

    // Virtual Smartphone Gimbal Camera (Layer 0 ONLY)
    const gimbalCam = new THREE.PerspectiveCamera(42, 16 / 9, 0.05, 25);
    gimbalCam.layers.set(0);

    // Lighting Rig
    scene.add(new THREE.HemisphereLight('#FFFDF8', '#D3CCC0', 1.18));
    const keyLight = new THREE.DirectionalLight('#FFF6E8', 1.88);
    keyLight.position.set(-3.2, 4.4, 2.6);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 12;
    keyLight.shadow.camera.left = -2.8;
    keyLight.shadow.camera.right = 2.8;
    keyLight.shadow.camera.top = 2.8;
    keyLight.shadow.camera.bottom = -2.8;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#DCE7F7', 0.72);
    rimLight.position.set(2.8, 2.6, -2.4);
    scene.add(rimLight);

    const neckSpot = new THREE.SpotLight('#FFF2DC', 0, 4.4, Math.PI / 4.0, 0.62, 1.5);
    neckSpot.castShadow = false;
    scene.add(neckSpot);
    scene.add(neckSpot.target);

    // Studio Environment + Bridge Table
    const studio = buildCreatorStudio(scene, sceneVarRef.current);
    applySceneRef.current = studio.applySceneVariant;

    // 3D Magnetic 3-Axis Gimbal Rig
    const gimbalRig = buildMagneticGimbalRig();
    scene.add(gimbalRig.mountBase);
    scene.add(gimbalRig.stabilizedHead);

    // Layer 1 Trajectory & Ghost Rail Group
    const railGroup = new THREE.Group();
    railGroup.layers.set(1);
    scene.add(railGroup);

    const cursorOrb = new THREE.Mesh(
      new THREE.RingGeometry(0.034, 0.058, 24),
      new THREE.MeshBasicMaterial({ color: '#D92D20', side: THREE.DoubleSide }),
    );
    cursorOrb.rotation.x = -Math.PI / 2;
    cursorOrb.layers.set(1);
    scene.add(cursorOrb);

    const railDisposables: Array<{ dispose: () => void }> = [];
    const sampleFloorAndCam = (s: CompiledShot) => {
      const floorPts: THREE.Vector3[] = [];
      const camPts: THREE.Vector3[] = [];
      const step = Math.max(1, Math.floor(s.points.length / 84));
      for (let i = 0; i < s.points.length; i += step) {
        const pt = s.points[i];
        const fp = new THREE.Vector3(pt.x, 0.016, pt.y);
        const cp = new THREE.Vector3(pt.x, pt.z, pt.y);
        if (floorPts.length === 0 || floorPts[floorPts.length - 1].distanceTo(fp) > 0.015) floorPts.push(fp);
        if (camPts.length === 0 || camPts[camPts.length - 1].distanceTo(cp) > 0.015) camPts.push(cp);
      }
      const last = s.points[s.points.length - 1];
      floorPts.push(new THREE.Vector3(last.x, 0.016, last.y));
      camPts.push(new THREE.Vector3(last.x, last.z, last.y));
      return { floorPts, camPts, last };
    };

    const rebuildRail = (s: CompiledShot, prev: CompiledShot | null) => {
      while (railGroup.children.length > 0) railGroup.remove(railGroup.children[0]);
      while (railDisposables.length > 0) railDisposables.pop()?.dispose();
      if (s.points.length < 2) return;

      // Ghost Rail (high-contrast dashed previous trajectory when prompt changed)
      if (prev && prev.points.length >= 2 && prev.dslSource !== s.dslSource) {
        const prevData = sampleFloorAndCam(prev);
        if (prevData.floorPts.length >= 2) {
          const gGeo = new THREE.BufferGeometry().setFromPoints(prevData.floorPts);
          const gMat = new THREE.LineDashedMaterial({
            color: '#334155',
            dashSize: 0.07,
            gapSize: 0.045,
            transparent: true,
            opacity: 0.88,
          });
          const gLine = new THREE.Line(gGeo, gMat);
          gLine.computeLineDistances();
          gLine.layers.set(1);
          railGroup.add(gLine);
          railDisposables.push(gGeo, gMat);

          // Ghost endpoint ring marker so 120°->90° arc delta is obvious at a glance
          const gEndGeo = new THREE.RingGeometry(0.048, 0.074, 24);
          const gEndMat = new THREE.MeshBasicMaterial({ color: '#475569', side: THREE.DoubleSide, transparent: true, opacity: 0.78 });
          const gEndRing = new THREE.Mesh(gEndGeo, gEndMat);
          gEndRing.rotation.x = -Math.PI / 2;
          gEndRing.position.set(prevData.last.x, 0.009, prevData.last.y);
          gEndRing.layers.set(1);
          railGroup.add(gEndRing);
          railDisposables.push(gEndGeo, gEndMat);
        }
        if (prevData.camPts.length >= 2) {
          const gcGeo = new THREE.BufferGeometry().setFromPoints(prevData.camPts);
          const gcMat = new THREE.LineDashedMaterial({
            color: '#64748B',
            dashSize: 0.055,
            gapSize: 0.04,
            transparent: true,
            opacity: 0.65,
          });
          const gcLine = new THREE.Line(gcGeo, gcMat);
          gcLine.computeLineDistances();
          gcLine.layers.set(1);
          railGroup.add(gcLine);
          railDisposables.push(gcGeo, gcMat);
        }
      }

      const { floorPts, camPts, last } = sampleFloorAndCam(s);
      const isQ1Degraded = s.degradedMode;
      const primaryRailColor = isQ1Degraded ? '#1D4ED8' : '#D92D20';

      if (floorPts.length >= 2) {
        const floorCurve = new THREE.CatmullRomCurve3(floorPts);
        const tubeGeo = new THREE.TubeGeometry(floorCurve, Math.min(120, floorPts.length * 3), 0.013, 8, false);
        const tubeMat = new THREE.MeshBasicMaterial({ color: primaryRailColor, transparent: true, opacity: 0.84 });
        const tube = new THREE.Mesh(tubeGeo, tubeMat);
        tube.layers.set(1);
        railGroup.add(tube);
        railDisposables.push(tubeGeo, tubeMat);
      }

      if (camPts.length >= 2) {
        const camCurve = new THREE.CatmullRomCurve3(camPts);
        const elevGeo = new THREE.TubeGeometry(camCurve, Math.min(120, camPts.length * 3), 0.0065, 6, false);
        const elevMat = new THREE.MeshBasicMaterial({
          color: isQ1Degraded ? '#2563EB' : '#334155',
          transparent: true,
          opacity: isQ1Degraded ? 0.72 : 0.48,
        });
        const elev = new THREE.Mesh(elevGeo, elevMat);
        elev.layers.set(1);
        railGroup.add(elev);
        railDisposables.push(elevGeo, elevMat);

        // If Q1 degraded, show dashed T1 Pro 0.54->1.00m reference crane arc for instant comparison
        if (isQ1Degraded) {
          const refPts = camPts.map(
            (p, idx) => new THREE.Vector3(p.x, 0.54 + (idx / Math.max(1, camPts.length - 1)) * 0.46, p.z),
          );
          const refGeo = new THREE.BufferGeometry().setFromPoints(refPts);
          const refMat = new THREE.LineDashedMaterial({
            color: '#94A3B8',
            dashSize: 0.05,
            gapSize: 0.04,
            transparent: true,
            opacity: 0.65,
          });
          const refLine = new THREE.Line(refGeo, refMat);
          refLine.computeLineDistances();
          refLine.layers.set(1);
          railGroup.add(refLine);
          railDisposables.push(refGeo, refMat);
        }
      }

      const ringGeo = new THREE.RingGeometry(0.055, 0.082, 24);
      const startMat = new THREE.MeshBasicMaterial({ color: '#111317', side: THREE.DoubleSide });
      const endMat = new THREE.MeshBasicMaterial({ color: primaryRailColor, side: THREE.DoubleSide });
      const startRing = new THREE.Mesh(ringGeo, startMat);
      startRing.rotation.x = -Math.PI / 2;
      startRing.position.set(s.points[0].x, 0.008, s.points[0].y);
      startRing.layers.set(1);
      railGroup.add(startRing);

      const endRing = new THREE.Mesh(ringGeo, endMat);
      endRing.rotation.x = -Math.PI / 2;
      endRing.position.set(last.x, 0.008, last.y);
      endRing.layers.set(1);
      railGroup.add(endRing);
      railDisposables.push(ringGeo, startMat, endMat);
    };
    rebuildRailRef.current = rebuildRail;
    rebuildRail(shotRef.current, prevShotRef.current);

    // GLB Loading (fast 5-sample morph table to cut main-thread stall)
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    interface LoadedRobot {
      root: THREE.Group;
      modelRoot: THREE.Object3D;
      mixer: THREE.AnimationMixer;
      actions: Record<string, THREE.AnimationAction>;
      anchorFront: THREE.Object3D | null;
      anchorNeck: THREE.Object3D | null;
      wheelL: THREE.Object3D | null;
      wheelR: THREE.Object3D | null;
      tallyMaterials: THREE.MeshStandardMaterial[];
      baseOffsetY: number;
      morphFloorTable: number[];
    }

    const robots: Partial<Record<RobotModel, LoadedRobot>> = {};
    const loadingStarted: Partial<Record<RobotModel, boolean>> = {};

    const loadRobot = (model: RobotModel) => {
      if (robots[model] || loadingStarted[model]) return;
      loadingStarted[model] = true;
      setLoadingLabel(model === 't1_pro' ? '载入 T1 Pro 3D 实体…' : '按需载入 Q1 探索版…');

      loader.load(
        `/models/${model}.glb`,
        (gltf) => {
          const wrapper = new THREE.Group();
          const rootObj = gltf.scene;
          const tallyMaterials: THREE.MeshStandardMaterial[] = [];

          rootObj.traverse((child) => {
            if ((child as THREE.Mesh).isMesh) {
              const mesh = child as THREE.Mesh;
              mesh.castShadow = true;
              mesh.receiveShadow = true;
              const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
              mats.forEach((m) => {
                if (m && m.name && /tally|led|chest/i.test(m.name) && 'emissive' in m) {
                  tallyMaterials.push(m as THREE.MeshStandardMaterial);
                }
              });
            }
          });

          rootObj.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(rootObj);
          const baseOffsetY = Number.isFinite(box.min.y) ? -box.min.y : 0;
          rootObj.position.y = baseOffsetY;
          wrapper.add(rootObj);

          const mixer = new THREE.AnimationMixer(rootObj);
          const actions: Record<string, THREE.AnimationAction> = {};
          gltf.animations.forEach((clip) => {
            actions[clip.name] = mixer.clipAction(clip);
          });

          // Lightweight 5-point morph table (60% faster init than 11-point Box3 sweep)
          const morphFloorTable: number[] = [];
          if (model === 't1_pro' && actions.morph) {
            actions.morph.play();
            actions.morph.paused = true;
            for (let s = 0; s <= 4; s += 1) {
              actions.morph.time = s / 4;
              mixer.update(0);
              rootObj.position.y = 0;
              rootObj.updateMatrixWorld(true);
              const b = new THREE.Box3().setFromObject(rootObj);
              morphFloorTable.push(Number.isFinite(b.min.y) ? -b.min.y : baseOffsetY);
            }
            actions.morph.time = 0;
            mixer.update(0);
            rootObj.position.y = morphFloorTable[0] ?? baseOffsetY;
          }
          if (model === 'q1' && actions.idle) {
            actions.idle.play();
          }

          const loaded: LoadedRobot = {
            root: wrapper,
            modelRoot: rootObj,
            mixer,
            actions,
            anchorFront: rootObj.getObjectByName(model === 't1_pro' ? 'anchor_tally_front' : 'anchor_chest_led') ?? null,
            anchorNeck: rootObj.getObjectByName('anchor_neck_light') ?? rootObj.getObjectByName('anchor_head_cam') ?? null,
            wheelL: rootObj.getObjectByName('wheel_L') ?? null,
            wheelR: rootObj.getObjectByName('wheel_R') ?? null,
            tallyMaterials,
            baseOffsetY,
            morphFloorTable,
          };

          wrapper.visible = modelRef.current === model;
          scene.add(wrapper);
          robots[model] = loaded;
          setLoadingLabel('');
        },
        undefined,
        () => setLoadingLabel('模型载入受限，请刷新重试'),
      );
    };

    const switchModel = (m: RobotModel) => {
      if (robots.t1_pro) robots.t1_pro.root.visible = m === 't1_pro';
      if (robots.q1) robots.q1.root.visible = m === 'q1';
      if (!robots[m]) loadRobot(m);
      else setLoadingLabel('');
    };
    switchModelRef.current = switchModel;
    loadRobot(modelRef.current);

    // Camera preset transitions
    const applyCameraPreset = (preset: CameraPreset) => {
      if (preset === 'studio') {
        camGoalPos.set(1.92, 1.48, 2.52);
        camGoalTarget.set(-0.04, 0.56, 0.16);
        camTransitionActive = true;
      } else if (preset === 'top') {
        camGoalPos.set(0.0, 3.85, 0.48);
        camGoalTarget.set(0.0, 0.08, 0.24);
        camTransitionActive = true;
      } else {
        // 'hdk' macro mode tracks mountBase continuously inside RAF
        camTransitionActive = false;
      }
    };
    applyCameraPresetRef.current = applyCameraPreset;

    // Click-on-robot back-tap TouchState E-Stop via Raycaster (distinguishes tap from orbit drag)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };
    const onPointerUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      const activeRobot = robots[modelRef.current];
      if (!activeRobot) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, studioCam);
      const hits = raycaster.intersectObject(activeRobot.root, true);
      if (hits.length > 0 && !eStopRef.current) {
        onEStopRef.current('3d_back_tap');
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    // Responsive dual-viewport layout (Desktop PiP overlay vs Mobile <640px stacked zero-overlap split!)
    let viewW = container.clientWidth || 1080;
    let viewH = container.clientHeight || 600;
    let stackedMode = viewW < 640;
    let studioVpH = viewH;
    let pipW = Math.round(viewW * 0.34);
    let pipH = Math.round((pipW * 9) / 16);
    let pipMargin = 14;

    const handleResize = () => {
      viewW = Math.max(300, container.clientWidth);
      viewH = Math.max(220, container.clientHeight);
      renderer.setSize(viewW, viewH, false);

      stackedMode = viewW < 640;
      setIsMobileStacked(stackedMode);

      if (stackedMode) {
        pipMargin = 0;
        pipW = viewW;
        pipH = Math.min(Math.round((viewW * 9) / 16), Math.round(viewH * 0.45));
        studioVpH = Math.max(180, viewH - pipH);
        studioCam.aspect = viewW / studioVpH;
      } else {
        pipMargin = 14;
        const frac = pipExpandedRef.current ? 0.46 : 0.34;
        pipW = Math.round(viewW * frac);
        pipH = Math.round((pipW * 9) / 16);
        studioVpH = viewH;
        studioCam.aspect = viewW / viewH;
      }
      studioCam.updateProjectionMatrix();
      setPipRect({ width: pipW, height: pipH, margin: pipMargin });
    };
    triggerResizeRef.current = handleResize;
    handleResize();

    const resizeObs = new ResizeObserver(handleResize);
    resizeObs.observe(container);

    // Deterministic stage hook for frame capture / GIF generation
    window.__ROLLCAM_STAGE__ = {
      seek: (sec: number) => {
        const dur = Math.max(0.5, shotRef.current.durationS);
        playTimeRef.current = ((sec % dur) + dur) % dur;
      },
      isModelReady: () => Boolean(robots[modelRef.current]),
      getDuration: () => shotRef.current.durationS,
    };

    const samplePoint = (pts: TrajectoryPoint[], t: number): TrajectoryPoint => {
      if (pts.length === 0) {
        return {
          t: 0,
          x: 0,
          y: 1.5,
          z: 0.78,
          yaw: -Math.PI / 2,
          targetX: 0,
          targetY: 0,
          targetZ: 0.78,
          forwardVelocity: 0,
          lateralVelocity: 0,
          angularVelocity: 0,
          level: 0.4,
          action: 300,
          actionName: 'BIPED_LOCOMOTION_WBC',
          phase: 'standby',
          neckLightBrightness: 50,
          neckLightEnable: true,
          tallyState: 'recording',
          clearanceM: 0.32,
          focalMm: 35,
          imuRawRms: 0.05,
          gimbalResidualRms: 0.008,
          imuWarning: false,
        };
      }
      const idx = Math.min(pts.length - 1, Math.max(0, Math.floor(t * 50)));
      const nextIdx = Math.min(pts.length - 1, idx + 1);
      const a = pts[idx];
      const b = pts[nextIdx];
      const alpha = Math.max(0, Math.min(1, t * 50 - idx));
      let dyaw = b.yaw - a.yaw;
      while (dyaw > Math.PI) dyaw -= 2 * Math.PI;
      while (dyaw < -Math.PI) dyaw += 2 * Math.PI;
      return {
        ...a,
        t,
        x: a.x + (b.x - a.x) * alpha,
        y: a.y + (b.y - a.y) * alpha,
        z: a.z + (b.z - a.z) * alpha,
        yaw: a.yaw + dyaw * alpha,
        targetX: a.targetX + (b.targetX - a.targetX) * alpha,
        targetY: a.targetY + (b.targetY - a.targetY) * alpha,
        targetZ: a.targetZ + (b.targetZ - a.targetZ) * alpha,
        clearanceM: a.clearanceM + (b.clearanceM - a.clearanceM) * alpha,
      };
    };

    let rafId = 0;
    let lastNow = performance.now();
    let lastHudPush = 0;
    let wheelAngle = 0;
    const tmpTarget = new THREE.Vector3();
    const tmpForward = new THREE.Vector3();
    const tmpRight = new THREE.Vector3();
    const tmpMountPos = new THREE.Vector3();
    const tmpNeckPos = new THREE.Vector3();
    const tmpLensPos = new THREE.Vector3();
    const tmpMacroPos = new THREE.Vector3();

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;

      const curShot = shotRef.current;
      const totalDur = Math.max(0.5, curShot.durationS);
      const halted = eStopRef.current;

      if (playingRef.current && !halted) {
        playTimeRef.current = (playTimeRef.current + dt) % totalDur;
      }

      const pt = samplePoint(curShot.points, playTimeRef.current);
      const activeRobot = robots[modelRef.current];
      const speedMps = halted ? 0 : Math.hypot(pt.forwardVelocity, pt.lateralVelocity);

      cursorOrb.position.set(pt.x, 0.018, pt.y);

      // Animate coffee steam
      studio.steamParticles.forEach((p, idx) => {
        const cycle = (now * 0.00035 + idx * 0.17) % 1;
        p.position.set(
          Math.sin(now * 0.0015 + idx) * 0.014,
          0.22 + cycle * 0.28,
          0.14 + Math.cos(now * 0.0012 + idx) * 0.012,
        );
        p.scale.setScalar(0.65 + cycle * 1.1);
        (p.material as THREE.MeshBasicMaterial).opacity = Math.sin(cycle * Math.PI) * 0.22;
      });

      // Adjust visual target Z smoothly for desk_42 tabletop height & under-desk reveal look-through
      const tableDeltaY = STUDIO_SCENES[sceneVarRef.current].table_top.z[1] - STUDIO_SCENES.desk_62.table_top.z[1];
      const isUnderDeskShot = pt.action === 20 || pt.action === 102;
      if (isUnderDeskShot && pt.y < 0.72) {
        // Look through the open walnut bridge bay toward the far sunlit acoustic wall & coffee silhouette
        rosToThree(0.0, -1.65, 0.62, tmpTarget);
      } else {
        const visualTargetZ = pt.targetZ + (pt.targetZ > 0.6 ? tableDeltaY : 0);
        rosToThree(pt.targetX, pt.targetY, visualTargetZ, tmpTarget);
      }

      // Determine effective Tally state (fixes fault branch!)
      const effectiveTally = halted ? 'fault' : pt.tallyState;
      const tallyHex =
        effectiveTally === 'fault'
          ? Math.floor(now / 180) % 2 === 0
            ? '#DC2626'
            : '#450A0A'
          : effectiveTally === 'recording'
            ? '#E02424'
            : effectiveTally === 'countdown'
              ? Math.floor(now / 260) % 2 === 0
                ? '#F59E0B'
                : '#4B2E05'
              : '#10B981';

      if (activeRobot) {
        activeRobot.root.position.set(pt.x, 0, pt.y);
        activeRobot.root.rotation.y = rosYawToThreeRotY(pt.yaw);

        if (modelRef.current === 't1_pro') {
          const isQuad = pt.action === 20 || pt.action === 102;
          const morphNorm = isQuad
            ? Math.max(0, Math.min(1, (1.0 - pt.z) / (1.0 - 0.46)))
            : Math.max(0, Math.min(0.36, ((1.0 - pt.z) / (1.0 - 0.46)) * 0.42));

          if (activeRobot.actions.morph) {
            activeRobot.actions.morph.paused = true;
            activeRobot.actions.morph.time = morphNorm;
          }

          if (isQuad && speedMps > 0.02 && activeRobot.actions.walk_quad) {
            if (!activeRobot.actions.walk_quad.isRunning()) {
              activeRobot.actions.walk_quad.reset().setEffectiveWeight(0.55).play();
            }
          } else if (activeRobot.actions.walk_quad?.isRunning()) {
            activeRobot.actions.walk_quad.stop();
          }

          activeRobot.mixer.update(halted ? 0 : dt);

          if (activeRobot.morphFloorTable.length > 1) {
            const idxF = morphNorm * (activeRobot.morphFloorTable.length - 1);
            const lo = Math.floor(idxF);
            const hi = Math.min(activeRobot.morphFloorTable.length - 1, lo + 1);
            const frac = idxF - lo;
            activeRobot.modelRoot.position.y =
              activeRobot.morphFloorTable[lo] * (1 - frac) + activeRobot.morphFloorTable[hi] * frac;
          } else {
            activeRobot.modelRoot.position.y = activeRobot.baseOffsetY;
          }

          if (!isQuad && !halted && (activeRobot.wheelL || activeRobot.wheelR)) {
            wheelAngle += (pt.forwardVelocity * dt) / 0.11;
            if (activeRobot.wheelL) activeRobot.wheelL.rotation.z = wheelAngle;
            if (activeRobot.wheelR) activeRobot.wheelR.rotation.z = wheelAngle;
          }
        } else {
          if (speedMps > 0.02 || (!halted && Math.abs(pt.angularVelocity) > 0.05)) {
            if (activeRobot.actions.walk && !activeRobot.actions.walk.isRunning()) {
              activeRobot.actions.idle?.fadeOut(0.18);
              activeRobot.actions.walk.reset().fadeIn(0.18).play();
            }
          } else if (activeRobot.actions.idle && !activeRobot.actions.idle.isRunning()) {
            activeRobot.actions.walk?.fadeOut(0.18);
            activeRobot.actions.idle.reset().fadeIn(0.18).play();
          }
          activeRobot.mixer.update(halted ? 0 : dt);
        }

        activeRobot.tallyMaterials.forEach((m) => {
          m.emissive.set(tallyHex);
          m.emissiveIntensity = effectiveTally === 'fault' ? 2.6 : effectiveTally === 'recording' ? 2.0 : 1.1;
        });
        gimbalRig.tallyDotMat.color.set(tallyHex);
        gimbalRig.tallyDotMat.emissive.set(tallyHex);
        gimbalRig.xt30LedMat.color.set(halted ? '#374151' : '#10B981');
        gimbalRig.xt30LedMat.emissive.set(halted ? '#000000' : '#10B981');
        gimbalRig.xt30LedMat.emissiveIntensity = halted ? 0 : 1.8;

        activeRobot.root.updateMatrixWorld(true);
        tmpForward.set(Math.cos(pt.yaw), 0, Math.sin(pt.yaw)).normalize();

        const isQuadPoseNow = modelRef.current === 't1_pro' && (pt.action === 20 || pt.action === 102);
        if (isQuadPoseNow) {
          // Quadruped back/front-top mount: flush on T1 Pro top shell with lens clear of robot head
          tmpMountPos.set(pt.x, 0.395, pt.y).addScaledVector(tmpForward, 0.24);
        } else if (activeRobot.anchorFront) {
          activeRobot.anchorFront.getWorldPosition(tmpMountPos);
          const fwdPush = modelRef.current === 'q1' ? -0.055 : 0.045;
          tmpMountPos.addScaledVector(tmpForward, fwdPush);
          tmpMountPos.y = Math.max(0.36, tmpMountPos.y - 0.03);
        } else {
          tmpMountPos.set(pt.x, pt.z - 0.06, pt.y).addScaledVector(tmpForward, 0.11);
        }

        if (activeRobot.anchorNeck) {
          activeRobot.anchorNeck.getWorldPosition(tmpNeckPos);
        } else {
          tmpNeckPos.copy(tmpMountPos).add(new THREE.Vector3(0, 0.08, 0));
        }
        neckSpot.position.copy(tmpNeckPos);
        neckSpot.target.position.copy(tmpTarget);
        const lightOn = !halted && pt.neckLightEnable;
        neckSpot.intensity = lightOn ? (pt.neckLightBrightness / 100) * 5.2 : 0;
        gimbalRig.beamMat.opacity = lightOn ? 0.04 + (pt.neckLightBrightness / 100) * 0.06 : 0;
      } else {
        tmpForward.set(Math.cos(pt.yaw), 0, Math.sin(pt.yaw)).normalize();
        tmpMountPos.set(pt.x, pt.z - 0.06, pt.y).addScaledVector(tmpForward, 0.16);
      }

      // Mount base + 3-axis stabilized head
      gimbalRig.mountBase.position.copy(tmpMountPos);
      gimbalRig.mountBase.rotation.set(0, rosYawToThreeRotY(pt.yaw), 0);

      gimbalRig.stabilizedHead.position.copy(tmpMountPos);
      gimbalRig.stabilizedHead.up.set(0, 1, 0);
      gimbalRig.stabilizedHead.lookAt(tmpTarget);

      // Visual roll model (explicitly labeled 2-DOF offline model in HUD)
      const isMoving = !halted && (speedMps > 0.015 || Math.abs(pt.angularVelocity) > 0.03);
      const isQuadPose = pt.action === 20 || pt.action === 102;
      let rollRad = 0;
      if (!gimbalRef.current && !halted) {
        const amp = (isQuadPose ? 0.082 : 0.046) * (isMoving ? 1.0 : 0.25);
        const tSec = now * 0.001;
        const jPitch = amp * (Math.sin(tSec * 29.0) * 0.65 + Math.cos(tSec * 47.0) * 0.35);
        rollRad = amp * 1.18 * (Math.sin(tSec * 23.0 + 1.1) * 0.7 + Math.sin(tSec * 53.0) * 0.3);
        const jYaw = amp * 0.75 * Math.cos(tSec * 19.0 + 0.5);
        gimbalRig.stabilizedHead.rotateX(jPitch);
        gimbalRig.stabilizedHead.rotateZ(rollRad);
        gimbalRig.stabilizedHead.rotateY(jYaw);
      } else if (isMoving) {
        const tSec = now * 0.001;
        rollRad = 0.002 * Math.sin(tSec * 8.5);
        gimbalRig.stabilizedHead.rotateZ(rollRad);
      }

      // Sync Virtual Phone Gimbal Camera
      gimbalRig.stabilizedHead.updateMatrixWorld(true);
      gimbalRig.lensAnchor.getWorldPosition(tmpLensPos);
      gimbalCam.position.copy(tmpLensPos);
      gimbalCam.fov = focalMmToVerticalFov(pt.focalMm);
      gimbalCam.aspect = 16 / 9;
      gimbalCam.updateProjectionMatrix();
      gimbalCam.up.set(0, 1, 0);
      gimbalCam.lookAt(tmpTarget);
      if (!gimbalRef.current && !halted) {
        const amp = (isQuadPose ? 0.088 : 0.048) * (isMoving ? 1.0 : 0.22);
        const tSec = now * 0.001;
        gimbalCam.rotateX(amp * (Math.sin(tSec * 29.0) * 0.65 + Math.cos(tSec * 47.0) * 0.35));
        gimbalCam.rotateZ(rollRad * 1.06);
        gimbalCam.rotateY(amp * 0.8 * Math.cos(tSec * 19.0 + 0.5));
      }

      // Smooth camera preset tracking (Studio / Top / HDK Macro)
      if (presetRef.current === 'hdk') {
        tmpRight.crossVectors(tmpForward, new THREE.Vector3(0, 1, 0)).normalize();
        tmpMacroPos
          .copy(tmpMountPos)
          .addScaledVector(tmpForward, 0.36)
          .addScaledVector(tmpRight, 0.34)
          .add(new THREE.Vector3(0, 0.2, 0));
        studioCam.position.lerp(tmpMacroPos, 0.12);
        controls.target.lerp(
          new THREE.Vector3(tmpMountPos.x, tmpMountPos.y + 0.055, tmpMountPos.z),
          0.14,
        );
      } else if (camTransitionActive) {
        studioCam.position.lerp(camGoalPos, 0.11);
        controls.target.lerp(camGoalTarget, 0.11);
        if (studioCam.position.distanceTo(camGoalPos) < 0.015) {
          camTransitionActive = false;
        }
      }

      controls.update();

      // --- PASS 1: Main 3D Studio Viewport ---
      renderer.setScissorTest(true);
      if (stackedMode) {
        renderer.setScissor(0, pipH, viewW, studioVpH);
        renderer.setViewport(0, pipH, viewW, studioVpH);
      } else {
        renderer.setScissor(0, 0, viewW, viewH);
        renderer.setViewport(0, 0, viewW, viewH);
      }
      renderer.render(scene, studioCam);

      // --- PASS 2: 16:9 Virtual Smartphone Gimbal Monitor ---
      const pipLeft = stackedMode ? 0 : Math.max(0, viewW - pipW - pipMargin);
      const pipBottom = stackedMode ? 0 : pipMargin;
      renderer.clearDepth();
      renderer.setScissor(pipLeft, pipBottom, pipW, pipH);
      renderer.setViewport(pipLeft, pipBottom, pipW, pipH);
      renderer.render(scene, gimbalCam);
      renderer.setScissorTest(false);

      // Throttled HUD updates (~12 Hz)
      if (now - lastHudPush > 85) {
        lastHudPush = now;
        const heightCm = Math.round(pt.z * 100);
        const clearanceCm = Math.round(pt.clearanceM * 100);
        const rollDeg = +((rollRad * 180) / Math.PI).toFixed(1);
        setLiveBadge({
          t: pt.t,
          heightCm,
          clearanceCm,
          focalMm: pt.focalMm,
          tally: effectiveTally,
          actionName: halted ? 'ESTOP_HOLD' : pt.actionName,
          neckLight: halted ? 0 : pt.neckLightBrightness,
          rollDeg,
        });
        onHudRef.current({
          t: pt.t,
          heightCm,
          speedMps,
          clearanceCm,
          neckLight: halted ? 0 : pt.neckLightBrightness,
          focalMm: pt.focalMm,
          tallyState: effectiveTally,
          phase: halted ? 'estop' : pt.phase,
          actionName: halted ? 'ESTOP_HOLD' : pt.actionName,
          imuRaw: pt.imuRawRms,
          gimbalRes: pt.gimbalResidualRms,
          rollDeg,
        });
      }
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      delete window.__ROLLCAM_STAGE__;
      controls.removeEventListener('start', onControlStart);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      resizeObs.disconnect();
      controls.dispose();
      studio.disposables.forEach((d) => d.dispose());
      gimbalRig.disposables.forEach((d) => d.dispose());
      railDisposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  const formatTC = (sec: number) => {
    const whole = Math.floor(sec);
    const frames = Math.floor((sec - whole) * 30);
    return `00:${String(whole).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
  };

  const hr = headroom(sceneVariant);
  const horizonColor = Math.abs(liveBadge.rollDeg) <= 0.4 ? '#34D399' : '#F59E0B';
  const cameraOrder: readonly CameraPreset[] = ['studio', 'hdk', 'top'];
  const cameraLabels: Record<CameraPreset, string> = {
    studio: '片场全景',
    hdk: 'HDK 特写',
    top: '顶视轨图',
  };
  const nextCameraPreset = () => {
    const idx = cameraOrder.indexOf(cameraPreset);
    onCameraPresetChange(cameraOrder[(idx + 1) % cameraOrder.length]);
  };

  return (
    <div
      ref={containerRef}
      className={`relative w-full overflow-hidden bg-[#EAECEF] select-none ${
        fullscreen
          ? 'h-full'
          : isMobileStacked
            ? 'aspect-[16/19] rounded-[14px] border border-[#121418]/18 shadow-[0_12px_36px_rgba(17,19,23,0.08)]'
            : 'aspect-[16/9] max-h-[512px] rounded-[14px] border border-[#121418]/18 shadow-[0_12px_36px_rgba(17,19,23,0.08)]'
      }`}
    >
      {/* Top-Left Compact Stage Telemetry Bar */}
      <div className="pointer-events-none absolute top-2.5 left-2.5 z-10 flex flex-wrap items-center gap-1.5 rounded-[8px] bg-[#121418]/80 px-2.5 py-1 text-[11.5px] text-white backdrop-blur-sm sm:top-3 sm:left-3 sm:gap-2 sm:px-3 sm:py-1.5 sm:text-[12.5px]">
        <span className="font-num font-semibold">{robotModel === 't1_pro' ? 'T1 Pro' : 'Q1'}</span>
        <span className="opacity-35">|</span>
        <span className="font-num">高程 {liveBadge.heightCm} cm</span>
        <span className="hidden opacity-35 sm:inline">|</span>
        <span className="font-num hidden sm:inline">净空 {liveBadge.clearanceCm} cm</span>
        <span className="hidden opacity-35 sm:inline">|</span>
        <span className="font-num hidden sm:inline">
          顶空 {sceneVariant === 'desk_62' ? '62cm 准入' : '42cm 拒入'}
        </span>
        {shot.degradedMode && (
          <>
            <span className="opacity-35">|</span>
            <span className="text-[#FDE68A]">Q1 88cm 定高</span>
          </>
        )}
        {eStop && (
          <>
            <span className="opacity-35">|</span>
            <span className="animate-estop font-num font-bold text-[#FCA5A5]">急停锁止 · XT30 断电</span>
          </>
        )}
      </div>

      {/* Single-Button 3-View Camera Cycler (Desktop top-right; Mobile positioned cleanly above stacked PiP) */}
      <button
        type="button"
        onClick={nextCameraPreset}
        title="点击切换视角：片场全景 → HDK 特写 → 顶视轨图"
        className={`btn-tactile absolute z-10 flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#121418]/80 px-2.5 py-1.5 text-[11.5px] font-medium text-white backdrop-blur-sm hover:bg-[#121418]/92 sm:top-3 sm:right-3 sm:px-3 sm:text-[12px] ${
          isMobileStacked ? 'right-2.5' : 'top-3 right-3'
        }`}
        style={isMobileStacked ? { bottom: `${pipRect.height + 10}px` } : undefined}
      >
        <span>视角：{cameraLabels[cameraPreset]}</span>
        <span className="font-num text-[10.5px] text-white/65">
          {cameraOrder.indexOf(cameraPreset) + 1}/3
        </span>
      </button>

      {/* Lightweight Non-Blocking Loading Pill (never hides ready studio scene) */}
      {loadingLabel && (
        <div className="pointer-events-none absolute top-14 left-3 z-20 rounded-[8px] border border-[#D8DCE2] bg-white/92 px-3 py-1.5 text-[12.5px] font-medium text-[#111317] shadow-sm backdrop-blur-sm">
          {loadingLabel}
        </div>
      )}

      {/* Subtle Bottom-Left Interaction Hint (Desktop only) */}
      {!isMobileStacked && (
        <div className="pointer-events-none absolute bottom-3.5 left-3.5 z-10 hidden items-center gap-2 rounded-[7px] bg-[#121418]/68 px-2.5 py-1 text-[12px] text-white/85 backdrop-blur-sm md:flex">
          <span>
            {hr.headroomStatus === 'HEADROOM_BLOCKED'
              ? '桌底 42 cm < 58 cm 门禁：四足自动拒入并退守台前'
              : '拖拽旋转机位 · 点击机器人机身触发拍背急停'}
          </span>
        </div>
      )}

      {/* Virtual Smartphone Gimbal Monitor Overlay (1:1 synced with Pass 2 Scissor Rect) */}
      <div
        className={`absolute z-10 overflow-hidden border-[#121418] ${
          isMobileStacked
            ? 'inset-x-0 bottom-0 border-t-2'
            : 'rounded-[9px] border-[1.5px] shadow-[0_10px_28px_rgba(0,0,0,0.28)]'
        }`}
        style={
          isMobileStacked
            ? { height: `${pipRect.height}px` }
            : {
                right: `${pipRect.margin}px`,
                bottom: `${pipRect.margin}px`,
                width: `${pipRect.width}px`,
                height: `${pipRect.height}px`,
              }
        }
      >
        {/* Rule-of-Thirds Grid + Live Electronic Horizon Roll Bar */}
        <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 320 180" preserveAspectRatio="none" aria-hidden="true">
          <line x1="106.7" y1="0" x2="106.7" y2="180" stroke="rgba(255,255,255,0.24)" strokeWidth="0.7" />
          <line x1="213.3" y1="0" x2="213.3" y2="180" stroke="rgba(255,255,255,0.24)" strokeWidth="0.7" />
          <line x1="0" y1="60" x2="320" y2="60" stroke="rgba(255,255,255,0.24)" strokeWidth="0.7" />
          <line x1="0" y1="120" x2="320" y2="120" stroke="rgba(255,255,255,0.24)" strokeWidth="0.7" />
          {/* Electronic horizon level bar reacting to 2-DOF / raw chassis roll */}
          <g transform={`rotate(${liveBadge.rollDeg} 160 90)`}>
            <line x1="122" y1="90" x2="148" y2="90" stroke={horizonColor} strokeWidth="1.4" strokeOpacity="0.88" />
            <line x1="172" y1="90" x2="198" y2="90" stroke={horizonColor} strokeWidth="1.4" strokeOpacity="0.88" />
            <circle cx="160" cy="90" r="2.2" fill="none" stroke={horizonColor} strokeWidth="1.2" />
          </g>
          {/* Safe frame corner brackets */}
          <path d="M12 24 L12 12 L24 12" fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth="1.2" />
          <path d="M296 12 L308 12 L308 24" fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth="1.2" />
          <path d="M12 156 L12 168 L24 168" fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth="1.2" />
          <path d="M296 168 L308 168 L308 156" fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth="1.2" />
        </svg>

        {/* Top Monitor Strip: REC / E-STOP Tally + Horizon Roll + Size Toggle */}
        <div className="absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-[#121418]/78 to-transparent px-2.5 py-1.5 text-[12px] text-white">
          <div className="flex items-center gap-1.5 font-num font-semibold tracking-wide">
            <span
              className={`h-2 w-2 rounded-full ${
                liveBadge.tally === 'fault'
                  ? 'bg-[#EF4444] animate-estop'
                  : liveBadge.tally === 'recording'
                    ? 'bg-[#D92D20] animate-tally'
                    : liveBadge.tally === 'countdown'
                      ? 'bg-[#F59E0B]'
                      : 'bg-[#10B981]'
              }`}
            />
            <span>
              {liveBadge.tally === 'fault'
                ? 'E-STOP · XT30 OFF'
                : liveBadge.tally === 'recording'
                  ? 'REC'
                  : liveBadge.tally === 'countdown'
                    ? 'CUE'
                    : 'STBY'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-num text-[11px] text-white/85">
              ROLL {liveBadge.rollDeg >= 0 ? '+' : ''}
              {liveBadge.rollDeg.toFixed(1)}°
            </span>
            <span className="font-num text-white/90">{formatTC(liveBadge.t)}</span>
          </div>
        </div>

        {/* Bottom Monitor Strip */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-[#121418]/84 to-transparent px-2.5 py-1.5 text-[11.5px] text-white">
          <span className="truncate font-medium">
            {gimbalEnabled ? '虚拟手机取景 · 2-DOF 模型示意' : '虚拟手机取景 · 无云台抖动对照'}
          </span>
          <span className="font-num whitespace-nowrap text-white/92">
            {liveBadge.focalMm}mm · H {liveBadge.heightCm}cm
          </span>
        </div>
      </div>
    </div>
  );
}
