#!/usr/bin/env bash
# ============================================================================
# GTA6Coop 中繼伺服器 — Linux (Ubuntu/Debian/Fedora) 一鍵安裝
#
#   sudo bash deploy/install-linux.sh --password 你的密碼
#
# 它會做：
#   1. 檢查/安裝 Node.js 18+（沒有才裝，不會亂升級你現有的）
#   2. 建立系統使用者 gta6coop
#   3. 把 server/ 複製到 /opt/gta6coop/server
#   4. 產生 /etc/gta6coop/gta6coop.env（連接埠、人數、密碼）
#   5. 安裝 systemd 服務並立刻啟動（開機自動啟動、掛掉自動重啟）
#   6. 如果 ufw 有開，順手放行 UDP 連接埠
#
# 常用參數：
#   --src <dir>            server 目錄（預設：本腳本上一層的 server/）
#   --port <n>             UDP 連接埠（預設 24888）
#   --max-players <n>      人數上限（預設 8）
#   --hz <n>               快照頻率（預設 20）
#   --password <str>       加入密碼（不要含空白；不給就無密碼）
#   --no-ufw               不要動 ufw
#   --uninstall            移除服務與 /opt/gta6coop（保留設定檔）
# ============================================================================
set -euo pipefail

SERVICE_NAME="gta6coop"
APP_DIR="/opt/gta6coop"
ETC_DIR="/etc/gta6coop"
ENV_FILE="$ETC_DIR/gta6coop.env"
UNIT_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
SVC_USER="gta6coop"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)/server"
PORT="24888"
MAX_PLAYERS="8"
HZ="20"
PASSWORD=""
DO_UFW="1"
UNINSTALL="0"

c_ok()   { printf '\033[32m[OK]\033[0m %s\n' "$*"; }
c_info() { printf '\033[36m[i]\033[0m  %s\n' "$*"; }
c_warn() { printf '\033[33m[!]\033[0m  %s\n' "$*"; }
c_err()  { printf '\033[31m[X]\033[0m  %s\n' "$*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --src)           SRC_DIR="$2"; shift 2 ;;
        --port)          PORT="$2"; shift 2 ;;
        --max-players)   MAX_PLAYERS="$2"; shift 2 ;;
        --hz)            HZ="$2"; shift 2 ;;
        --password)      PASSWORD="$2"; shift 2 ;;
        --no-ufw)        DO_UFW="0"; shift ;;
        --uninstall)     UNINSTALL="1"; shift ;;
        -h|--help)       sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) c_err "未知參數：$1（用 --help 看說明）"; exit 2 ;;
    esac
done

if [ "$(id -u)" -ne 0 ]; then
    c_err "請用 root 執行：sudo bash $0 $*"
    exit 1
fi

# ---------------------------------------------------------------- 移除模式
if [ "$UNINSTALL" = "1" ]; then
    c_info "移除 $SERVICE_NAME 服務…"
    systemctl disable --now "$SERVICE_NAME" 2>/dev/null || true
    rm -f "$UNIT_FILE"
    systemctl daemon-reload
    rm -rf "$APP_DIR"
    c_ok "已移除服務與 $APP_DIR（設定檔 $ENV_FILE 保留）"
    exit 0
fi

# ---------------------------------------------------------------- 找原始碼
if [ ! -f "$SRC_DIR/index.js" ]; then
    c_err "找不到伺服器程式：$SRC_DIR/index.js"
    c_info "請確認你在 GTA6Coop 專案目錄裡執行，或用 --src 指定 server 資料夾"
    exit 1
fi
c_ok "伺服器程式：$SRC_DIR"

# ---------------------------------------------------------------- Node.js
node_major() {
    if command -v node >/dev/null 2>&1; then
        node -e 'process.stdout.write(String(process.versions.node.split(".")[0]))' 2>/dev/null || echo 0
    else
        echo 0
    fi
}

MAJOR="$(node_major)"
if [ "$MAJOR" -ge 18 ] 2>/dev/null; then
    c_ok "Node.js 已安裝：$(node --version)"
else
    c_warn "沒有可用的 Node.js 18+（目前：$(command -v node >/dev/null 2>&1 && node --version || echo 未安裝)），開始安裝…"
    if command -v apt-get >/dev/null 2>&1; then
        apt-get update -y
        apt-get install -y ca-certificates curl
        # 先試發行版套件（Ubuntu 24.04 是 18+，22.04 是 12）
        apt-get install -y nodejs || true
        if [ "$(node_major)" -lt 18 ] 2>/dev/null; then
            c_info "發行版 Node 太舊，改用 NodeSource 20.x"
            curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
            apt-get install -y nodejs
        fi
    elif command -v dnf >/dev/null 2>&1; then
        dnf install -y nodejs
    elif command -v yum >/dev/null 2>&1; then
        yum install -y nodejs
    else
        c_err "找不到套件管理器，請手動安裝 Node.js 18+ 後重跑"
        exit 1
    fi
    if [ "$(node_major)" -lt 18 ] 2>/dev/null; then
        c_err "Node.js 安裝後版本仍 < 18，請手動處理"
        exit 1
    fi
    c_ok "Node.js 安裝完成：$(node --version)"
fi

# ---------------------------------------------------------------- 使用者/目錄
if ! id -u "$SVC_USER" >/dev/null 2>&1; then
    useradd --system --no-create-home --shell /usr/sbin/nologin "$SVC_USER"
    c_ok "已建立系統使用者 $SVC_USER"
else
    c_info "使用者 $SVC_USER 已存在"
fi

mkdir -p "$APP_DIR" "$ETC_DIR"
rm -rf "$APP_DIR/server"
cp -r "$SRC_DIR" "$APP_DIR/server"
cp "$SCRIPT_DIR/run-server.sh" "$APP_DIR/run-server.sh"
chmod 755 "$APP_DIR/run-server.sh"
chmod -R a+rX "$APP_DIR"
chown -R root:root "$APP_DIR"
c_ok "程式已部署到 $APP_DIR/server"

# ---------------------------------------------------------------- 設定檔
if [ -f "$ENV_FILE" ]; then
    c_info "設定檔已存在，保留不動：$ENV_FILE"
    c_warn "要改連接埠/密碼請編輯該檔，再 systemctl restart $SERVICE_NAME"
else
    cat > "$ENV_FILE" <<EOF
# GTA6Coop 中繼伺服器設定（改完：systemctl restart $SERVICE_NAME）
BIND=0.0.0.0
PORT=$PORT
MAX_PLAYERS=$MAX_PLAYERS
HZ=$HZ

# 可視化面板（0 = 關閉）。想看面板請見 deploy/README.md §9：
#   建議 DASHBOARD_PORT=8080 + DASHBOARD_BIND=127.0.0.1，再用 SSH 通道連。
DASHBOARD_PORT=0
DASHBOARD_BIND=127.0.0.1
DASHBOARD_TOKEN=
EOF
    if [ -n "$PASSWORD" ]; then
        echo "EXTRA_ARGS=--password $PASSWORD" >> "$ENV_FILE"
    else
        echo "EXTRA_ARGS=" >> "$ENV_FILE"
        c_warn "沒有設密碼。對外開放建議加 --password，或改用 WireGuard/VPN。"
    fi
    chmod 600 "$ENV_FILE"
    chown root:root "$ENV_FILE"
    c_ok "已產生設定檔：$ENV_FILE"
fi

# ---------------------------------------------------------------- systemd
cp "$SCRIPT_DIR/gta6coop.service" "$UNIT_FILE"
systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null
systemctl restart "$SERVICE_NAME"
sleep 2

if systemctl is-active --quiet "$SERVICE_NAME"; then
    c_ok "服務已啟動（開機自動啟動）"
else
    c_err "服務啟動失敗，請看日誌："
    journalctl -u "$SERVICE_NAME" -n 30 --no-pager || true
    exit 1
fi

# ---------------------------------------------------------------- 防火牆
if [ "$DO_UFW" = "1" ] && command -v ufw >/dev/null 2>&1; then
    if ufw status 2>/dev/null | grep -q "Status: active"; then
        ufw allow "$PORT"/udp >/dev/null && c_ok "ufw 已放行 UDP $PORT"
    else
        c_info "ufw 沒開，略過"
    fi
fi

# ---------------------------------------------------------------- 完成訊息
PUBLIC_IP="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"
[ -z "$PUBLIC_IP" ] && PUBLIC_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"

echo
c_ok "================ 部署完成 ================"
echo "  服務名稱        : $SERVICE_NAME"
echo "  監聽            : UDP 0.0.0.0:${PORT}"
echo "  對外 IP（推測） : ${PUBLIC_IP:-請自行查詢}"
echo "  設定檔          : $ENV_FILE"
echo
echo "  看日誌   : sudo journalctl -u $SERVICE_NAME -f"
echo "  重啟     : sudo systemctl restart $SERVICE_NAME"
echo "  停止     : sudo systemctl stop $SERVICE_NAME"
echo "  移除     : sudo bash $0 --uninstall"
echo
c_warn "別忘了在雲廠商的「安全組 / 防火牆」也放行 UDP ${PORT}，否則外面連不進來。"
echo
echo "  朋友端設定：把 GTA6Coop.ini 的 host 改成 ${PUBLIC_IP:-你的公網IP}、port 改成 ${PORT}"
echo "  朋友端可先跑  tools\\check-server.ps1 -Host ${PUBLIC_IP:-你的IP} -Port ${PORT}  確認能通。"
