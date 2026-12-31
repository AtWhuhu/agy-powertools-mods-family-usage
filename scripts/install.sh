#!/usr/bin/env bash
set -euo pipefail

PLUGIN_ID="${1:-agy-powertools-mods-family-usage}"
if [[ "$PLUGIN_ID" == "agy-powertools" ]]; then
  echo "Refusing to overwrite agy-powertools directory." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/${PLUGIN_ID}"

mkdir -p "$TARGET_DIR"

TARGET_SIDECAR_JSON="${TARGET_DIR}/sidecars/family-usage/sidecar.json"
if [[ -f "$TARGET_SIDECAR_JSON" ]]; then
  rm -f "$TARGET_SIDECAR_JSON"
  sleep 1.5
fi

for f in plugin.json package.json LICENSE README.md; do
  if [[ -f "${REPO_ROOT}/${f}" ]]; then
    cp "${REPO_ROOT}/${f}" "${TARGET_DIR}/${f}"
  fi
done

for d in assets lib sidecars skills; do
  if [[ -d "${REPO_ROOT}/${d}" ]]; then
    mkdir -p "${TARGET_DIR}/${d}"
    cp -R "${REPO_ROOT}/${d}/." "${TARGET_DIR}/${d}/"
  fi
done

mkdir -p "${TARGET_DIR}/scripts"
for f in cli.mjs apply-update.mjs; do
  if [[ -f "${REPO_ROOT}/scripts/${f}" ]]; then
    cp "${REPO_ROOT}/scripts/${f}" "${TARGET_DIR}/scripts/${f}"
  fi
done

VERSION="$(node -e "console.log(JSON.parse(require('fs').readFileSync('${TARGET_DIR}/plugin.json','utf8')).version)")"
echo "[OK] Installed ${PLUGIN_ID} v${VERSION} to: ${TARGET_DIR}"
echo "Restart or refresh Antigravity, then open Family Usage -> 同步设置 to configure your Hub URL and FAMILY_TOKEN."
