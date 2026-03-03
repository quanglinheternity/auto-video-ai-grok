#!/bin/bash
# Chạy Grok Fashion Tool v3
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_PYTHON="$SCRIPT_DIR/venv/bin/python"

if [ ! -f "$VENV_PYTHON" ]; then
    echo "❌ Chưa cài đặt! Chạy: bash setup.sh"
    exit 1
fi

echo "🚀 Khởi động Grok Fashion Tool..."
"$VENV_PYTHON" "$SCRIPT_DIR/tool/main.py"
