#!/bin/sh
# GTA6Coop 中繼伺服器啟動包裝（由 systemd 呼叫）
#
# 參數來源：/etc/gta6coop/gta6coop.env，由 systemd 的 EnvironmentFile= 以 root 讀取後
# 注入成環境變數（本腳本不去讀那個檔案 —— 服務使用者沒有讀權限，那是刻意的）。
# 改完設定： sudo systemctl restart gta6coop
set -e

NODE="${NODE_BIN:-/usr/bin/node}"
APP="${GTA6COOP_APP:-/opt/gta6coop/server/index.js}"

# 如果 node 不在預設位置，嘗試從 PATH 找
if [ ! -x "$NODE" ]; then
    NODE="$(command -v node || true)"
fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
    echo "找不到 node，請先安裝 Node.js 18+（見 deploy/README.md）" >&2
    exit 1
fi

set -- "$NODE" "$APP" \
    --bind "${BIND:-0.0.0.0}" \
    --port "${PORT:-24888}" \
    --max-players "${MAX_PLAYERS:-8}" \
    --hz "${HZ:-20}"

# 可視化面板（可選）：DASHBOARD_PORT=0 或不設 = 關閉
if [ -n "${DASHBOARD_PORT:-}" ] && [ "${DASHBOARD_PORT}" != "0" ]; then
    set -- "$@" --dashboard "${DASHBOARD_PORT}" \
        --dashboard-bind "${DASHBOARD_BIND:-127.0.0.1}"
    if [ -n "${DASHBOARD_TOKEN:-}" ]; then
        set -- "$@" --dashboard-token "${DASHBOARD_TOKEN}"
    fi
fi

# 伺服器顯示名稱（玩家在遊戲內 F7 列表看到）
if [ -n "${SERVER_NAME:-}" ]; then
    set -- "$@" --name "${SERVER_NAME}"
fi

# 可選參數（例如 --password 你的密碼）：刻意不加引號以做單字切分
if [ -n "${EXTRA_ARGS:-}" ]; then
    # shellcheck disable=SC2086
    set -- "$@" ${EXTRA_ARGS}
fi

exec "$@"
