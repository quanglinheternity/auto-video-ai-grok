#!/bin/bash
# ============================================
# Setup: Grok Fashion Tool v3
# Tạo venv riêng trong grok_tool/venv/
# ============================================

# Đường dẫn tuyệt đối từ vị trí script
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="$SCRIPT_DIR/venv"
TOOL_DIR="$SCRIPT_DIR/tool"

echo "============================================"
echo " Grok Fashion Tool v3 — Setup"
echo "============================================"
echo "📂 Root    : $SCRIPT_DIR"
echo "📂 Venv    : $VENV_DIR"
echo "📂 Profile : $SCRIPT_DIR/profile  (sẽ tự tạo khi chạy)"
echo ""

# Kiểm tra Python3
if ! command -v python3 &>/dev/null; then
    echo "❌ Cần cài Python 3.8+"
    exit 1
fi
echo "✅ Python: $(python3 --version)"

# Tạo venv
echo ""
echo "📦 Tạo virtualenv trong venv/..."
python3 -m venv "$VENV_DIR"

# Kích hoạt và cài packages
source "$VENV_DIR/bin/activate"

echo "📦 Cài playwright và requests..."
pip install --quiet --upgrade pip
pip install --quiet playwright requests

echo "🌐 Cài Chromium cho Playwright..."
python -m playwright install chromium

echo ""
echo "============================================"
echo "✅ CÀI ĐẶT XONG!"
echo "============================================"
echo ""
echo "▶ Cách chạy:"
echo "   bash run.sh"
echo ""
echo "Hoặc thủ công:"
echo "   source venv/bin/activate"
echo "   python tool/main.py"
echo ""
echo "ℹ️  Lần đầu chạy:"
echo "   - Chrome sẽ mở, bạn đăng nhập ChatGPT + Grok"
echo "   - Session lưu trong profile/ → lần sau không cần đăng nhập lại"
echo ""
