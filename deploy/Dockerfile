# GTA6Coop 中繼伺服器 — Docker 映像
#
# 建置： docker build -t gta6coop-server .
# 執行： docker run -d --name gta6coop -p 24888:24888/udp --restart unless-stopped \
#          gta6coop-server --password 你的密碼
#
# 只用 Node 內建模組，沒有 npm install、沒有相依套件。
FROM node:20-alpine

WORKDIR /app
COPY server/ /app/

# UDP 埠（EXPOSE 只是說明，實際仍要 -p 對應）
EXPOSE 24888/udp

# 用非 root 使用者跑
USER node

# 預設參數；可在 docker run 後面覆寫
ENTRYPOINT ["node", "/app/index.js"]
CMD ["--bind", "0.0.0.0", "--port", "24888", "--max-players", "8", "--hz", "20"]
