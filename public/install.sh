#!/bin/bash

# Lux Installer Script
# Works on Linux (macOS is currently not supported)
# Run with: curl -sSL https://lux.pluginhub.de/install.sh | bash

set -e

REPO="Lux-Client/Lux-Client"
BASE_URL="https://github.com/$REPO/releases/latest/download"

OS="$(uname -s)"
ARCH="$(uname -m)"

echo "--- Lux Installer ---"
echo "Detected OS: $OS ($ARCH)"

case "$OS" in
    Linux)
        FILENAME="Lux-setup.AppImage"
        DOWNLOAD_URL="$BASE_URL/$FILENAME"
        TARGET_DIR="$HOME/.local/bin"
        mkdir -p "$TARGET_DIR"
        TARGET_PATH="$TARGET_DIR/lux"
        
        echo "Downloading $FILENAME..."
        curl -L "$DOWNLOAD_URL" -o "$TARGET_PATH"
        chmod +x "$TARGET_PATH"
        
        echo ""
        echo "Successfully installed Lux to $TARGET_PATH"
        echo "You can now run 'lux' if $TARGET_DIR is in your PATH."
        ;;
    Darwin)
        echo "macOS is currently not supported by Lux. Please use Windows or Linux."
        exit 1
        ;;
    *)
        echo "Unsupported OS: $OS"
        exit 1
        ;;
esac

echo "----------------------"
