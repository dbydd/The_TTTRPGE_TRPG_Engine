#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL_DIR="${TTTRPGE_INSTALL_DIR:-$HOME/.local/share/tttrpge}"
BIN_DIR="${TTTRPGE_BIN_DIR:-$HOME/.local/bin}"

cd "$REPO_ROOT"

echo "[1/3] Building frontend bundle (apps/web/dist)..."
bun --cwd apps/web build

echo "[2/3] Compiling native tttrpge binary..."
mkdir -p "$REPO_ROOT/dist"
bun build --compile "$REPO_ROOT/apps/server/src/index.ts" --outfile "$REPO_ROOT/dist/tttrpge"
rm -f "$REPO_ROOT"/.*.bun-build

echo "[3/3] Installing self-contained CLI bundle to $INSTALL_DIR and linking into $BIN_DIR/tttrpge..."
mkdir -p "$INSTALL_DIR" "$BIN_DIR"
rm -rf "$INSTALL_DIR/web" "$INSTALL_DIR/stickers"
cp "$REPO_ROOT/dist/tttrpge" "$INSTALL_DIR/tttrpge"
chmod +x "$INSTALL_DIR/tttrpge"
cp -R "$REPO_ROOT/apps/web/dist" "$INSTALL_DIR/web"
cp -R "$REPO_ROOT/apps/server/data/assets/stickers" "$INSTALL_DIR/stickers"
ln -sfn "$INSTALL_DIR/tttrpge" "$BIN_DIR/tttrpge"

echo ""
echo "Installed successfully:"
echo "  Binary  : $BIN_DIR/tttrpge -> $INSTALL_DIR/tttrpge"
echo "  Web UI  : $INSTALL_DIR/web"
echo "  Stickers: $INSTALL_DIR/stickers"
echo ""
echo "Usage:"
echo "  tttrpge init ./my-campaign --title \"我的跑团\" --location \"起始地点\""
echo "  tttrpge --project-dir ./my-campaign"
