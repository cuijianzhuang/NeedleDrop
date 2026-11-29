# QR 中继（在自己的 VPS 上出码）

网易云会风控来自 Cloudflare 机房 IP 的扫码会话（手机确认时报「设备环境异常」）。
这个零依赖小服务跑在你自己的 VPS 上，用桌面客户端会话出码（与 OpenMusic-Meting-API 同款流程），
Worker 只把出码/轮询两个调用转给它；搜索、播放、歌词仍走 Worker。

## 部署（Ubuntu/Debian + Docker，以搬瓦工香港为例）

```bash
git clone https://github.com/cuijianzhuang/NeedleDrop.git
cd NeedleDrop/relay
SECRET=$(openssl rand -hex 32)
echo "RELAY_SECRET=$SECRET"   # 记下来，第 3 步要用同一个值
docker build -t nd-qr-relay .
docker run -d --name nd-qr-relay --restart unless-stopped \
  -e RELAY_SECRET=$SECRET -p 127.0.0.1:3900:3900 nd-qr-relay
curl http://127.0.0.1:3900/health   # {"ok":true}
```

## 对外（nginx + 证书）

DNS 加一条：`qr.cuijianzhuang.com` A 记录指向 VPS IP（DNS only）。
nginx 站点反代到 127.0.0.1:3900，再用 certbot 签证书（与现有站点相同方式）：

```nginx
server {
    listen 443 ssl;
    server_name qr.cuijianzhuang.com;
    ssl_certificate     /etc/letsencrypt/live/qr.cuijianzhuang.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/qr.cuijianzhuang.com/privkey.pem;
    location / { proxy_pass http://127.0.0.1:3900; }
}
```

## Worker 配置（仓库根目录执行）

```bash
npx wrangler secret put QR_RELAY_URL     # 填 https://qr.cuijianzhuang.com
npx wrangler secret put QR_RELAY_SECRET  # 填第 1 步的同一个 SECRET
```

配好后后台点「扫码登录」即走 VPS 出码；中继不可用时自动回退内置流程。
