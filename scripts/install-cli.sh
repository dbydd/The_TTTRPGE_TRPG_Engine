#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL_DIR="${TTTRPGE_INSTALL_DIR:-$HOME/.local/share/tttrpge}"
BIN_DIR="${TTTRPGE_BIN_DIR:-$HOME/.local/bin}"

cd "$REPO_ROOT"

echo "[1/3] Building frontend bundle (apps/web/dist)..."
bun --cwd apps/web build

echo "[2/3] Compiling native tttrpge binary (with embedded QuickJS WASI & codemode worker)..."
bun "$REPO_ROOT/scripts/build-cli.ts"

echo "[3/3] Installing self-contained CLI bundle to $INSTALL_DIR and linking into $BIN_DIR/tttrpge..."
mkdir -p "$INSTALL_DIR" "$BIN_DIR"
rm -rf "$INSTALL_DIR/web" "$INSTALL_DIR/stickers"
# Atomic replace with fresh inode so macOS arm64 code-signing cache never SIGKILLs an in-place overwritten binary
cp "$REPO_ROOT/dist/tttrpge" "$INSTALL_DIR/tttrpge.tmp.$$"
chmod +x "$INSTALL_DIR/tttrpge.tmp.$$"
if command -v codesign >/dev/null 2>&1; then
  codesign --force --sign - "$INSTALL_DIR/tttrpge.tmp.$$" >/dev/null 2>&1 || true
fi
mv -f "$INSTALL_DIR/tttrpge.tmp.$$" "$INSTALL_DIR/tttrpge"
cp -R "$REPO_ROOT/apps/web/dist" "$INSTALL_DIR/web"
cp -R "$REPO_ROOT/apps/server/data/assets/stickers" "$INSTALL_DIR/stickers"

# Also place companion WASM binaries next to the executable (photon image resize + quickjs fallback)
PHOTON_WASM="$(find "$REPO_ROOT/node_modules" -name 'photon_rs_bg.wasm' 2>/dev/null | head -n 1 || true)"
if [[ -n "$PHOTON_WASM" && -f "$PHOTON_WASM" ]]; then
  cp "$PHOTON_WASM" "$INSTALL_DIR/photon_rs_bg.wasm"
fi
QUICKJS_WASM="$(find "$REPO_ROOT/node_modules" -path '*quickjs-wasi*/quickjs.wasm' 2>/dev/null | head -n 1 || true)"
if [[ -n "$QUICKJS_WASM" && -f "$QUICKJS_WASM" ]]; then
  cp "$QUICKJS_WASM" "$INSTALL_DIR/quickjs.wasm"
fi

ln -sfn "$INSTALL_DIR/tttrpge" "$BIN_DIR/tttrpge"

echo "[verify] Running codemode + QuickJS WASI self-test inside installed binary..."
(cd /tmp && "$BIN_DIR/tttrpge" --self-test-codemode)

echo ""
echo "Installed successfully:"
echo "  Binary  : $BIN_DIR/tttrpge -> $INSTALL_DIR/tttrpge"
echo "  Web UI  : $INSTALL_DIR/web"
echo "  Stickers: $INSTALL_DIR/stickers"
echo ""
echo "Usage:"
echo "  tttrpge init ./my-campaign --title \"我的跑团\" --location \"起始地点\""
echo "  tttrpge --project-dir ./my-campaign"
