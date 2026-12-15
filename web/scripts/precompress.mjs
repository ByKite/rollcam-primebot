import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const DIST_DIR = path.resolve(process.cwd(), 'dist');
const TARGET_EXTS = new Set(['.js', '.css', '.html', '.svg', '.json', '.glb', '.wasm']);
const MIN_SIZE = 1024;

function walk(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walk(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

const files = walk(DIST_DIR).filter((file) => {
  const ext = path.extname(file).toLowerCase();
  if (!TARGET_EXTS.has(ext)) return false;
  return fs.statSync(file).size >= MIN_SIZE;
});

let hasZstd = true;
try {
  execFileSync('zstd', ['--version'], { stdio: 'ignore' });
} catch {
  hasZstd = false;
}

let count = 0;
for (const file of files) {
  const raw = fs.readFileSync(file);

  const br = zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_MODE]:
        path.extname(file) === '.glb' ? zlib.constants.BROTLI_MODE_GENERIC : zlib.constants.BROTLI_MODE_TEXT,
    },
  });
  fs.writeFileSync(`${file}.br`, br);

  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.writeFileSync(`${file}.gz`, gz);

  if (hasZstd) {
    execFileSync('zstd', ['-q', '-f', '-19', file, '-o', `${file}.zst`]);
  }
  count += 1;
}

console.log(`[precompress] Generated .br/.gz${hasZstd ? '/.zst' : ''} for ${count} assets in dist/`);
