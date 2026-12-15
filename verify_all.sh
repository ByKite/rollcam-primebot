#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
export PYTHONDONTWRITEBYTECODE=1 PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
if [[ " ${*} " == *' --offline '* ]]; then
  export npm_config_offline=true COREPACK_ENABLE_NETWORK=0
fi
exec ros2_mcp/.venv/bin/python -B verify/run_suite.py "$@"
