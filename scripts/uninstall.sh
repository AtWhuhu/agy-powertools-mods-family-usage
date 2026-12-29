#!/usr/bin/env bash
set -euo pipefail

PLUGIN_ID="agy-powertools-mods-family-usage"
PURGE_DATA=0

for arg in "$@"; do
  case "$arg" in
    --purge-data) PURGE_DATA=1 ;;
    agy-powertools)
      echo "Refusing to remove agy-powertools." >&2
      exit 1
      ;;
    *) PLUGIN_ID="$arg" ;;
  esac
done

TARGET_DIR="${HOME}/.gemini/config/plugins/${PLUGIN_ID}"
if [[ -d "$TARGET_DIR" ]]; then
  rm -rf "$TARGET_DIR"
  echo "[OK] Removed plugin directory: ${TARGET_DIR}"
else
  echo "[INFO] Plugin directory not found: ${TARGET_DIR}"
fi

if [[ "$PURGE_DATA" -eq 1 ]]; then
  DATA_DIR="${HOME}/.gemini/antigravity/plugin_data/${PLUGIN_ID}"
  if [[ -d "$DATA_DIR" ]]; then
    rm -rf "$DATA_DIR"
    echo "[OK] Purged plugin data directory: ${DATA_DIR}"
  else
    echo "[INFO] Plugin data directory not found: ${DATA_DIR}"
  fi
else
  echo "Tip: pass --purge-data to also delete saved config in ~/.gemini/antigravity/plugin_data/${PLUGIN_ID}"
fi
