#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
INSTALL_DIR=${AI_USAGE_INSTALL_DIR:-"$HOME/.local/bin"}
TARGET="$INSTALL_DIR/ai-usage"

mkdir -p "$INSTALL_DIR"
chmod +x "$ROOT/bin/ai-usage.mjs"
ln -sf "$ROOT/bin/ai-usage.mjs" "$TARGET"

case ":${PATH:-}:" in
  *:"$INSTALL_DIR":*)
    echo "Installed: $TARGET"
    ;;
  *)
    SHELL_NAME=$(basename "${SHELL:-sh}")
    RC=${AI_USAGE_SHELL_RC:-}
    if [ -z "$RC" ]; then
      case "$SHELL_NAME" in
        zsh) RC="$HOME/.zshrc" ;;
        bash) RC="$HOME/.bashrc" ;;
        *) RC="$HOME/.profile" ;;
      esac
    fi

    MARKER="# ai-usage"
    if [ ! -f "$RC" ] || ! grep -Fq "$MARKER" "$RC" 2>/dev/null; then
      printf '\n%s\nexport PATH="%s:$PATH"\n' "$MARKER" "$INSTALL_DIR" >> "$RC"
      echo "Installed: $TARGET"
      echo "Added $INSTALL_DIR to $RC"
    else
      echo "Installed: $TARGET"
      echo "Add $INSTALL_DIR to PATH in $RC if ai-usage is not found."
    fi
    echo "Run this now: export PATH=\"$INSTALL_DIR:\$PATH\""
    ;;
esac
