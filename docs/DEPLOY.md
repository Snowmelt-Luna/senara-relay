# 部署指南

Senara Relay 是单进程 Node.js 服务，三端（Windows / Linux / macOS）均可运行。按使用规模选择一种方式。

---

## 方式一：个人电脑（Windows / macOS / Linux）

适合自己使用或小范围试用。

1. 安装 Node.js ≥ 22.5（推荐 Node 24）
2. 按[快速开始](QUICKSTART.md)执行 `node --disable-warning=ExperimentalWarning server.mjs`
3. 关闭终端即停止服务

需要后台常驻时：

| 系统 | 推荐方式 |
|---|---|
| Linux | systemd（见方式二） |
| macOS | `pm2 start server.mjs --name senara-relay` 或 launchd |
| Windows | `nssm install SenaraRelay <node路径> "--disable-warning=ExperimentalWarning server.mjs"` 或任务计划程序 |

> `.env` 与 `data/` 目录均相对**启动时工作目录**解析，请始终在项目根目录启动。

---

## 方式二：Linux 服务器 + systemd（推荐，多人共用）

以 Ubuntu 24.04、部署目录 `/opt/senara-relay`、运行用户 root 为例。

### 1. 放置代码

```bash
sudo mkdir -p /opt/senara-relay
# 将仓库文件复制到 /opt/senara-relay（或 git clone）
cd /opt/senara-relay
cp .env.example .env
sudo nano .env   # 填写 ADMIN_PASSWORD / GZHU_USER / GZHU_PASS / TOKEN_ENC_SECRET
```

确认服务器安装 Node.js ≥ 22.5：

```bash
node -v
```

### 2. 写入 systemd 服务

```ini
# /etc/systemd/system/senara-relay.service
[Unit]
Description=Senara Relay
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/senara-relay
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning /opt/senara-relay/server.mjs
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=TZ=Asia/Shanghai
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now senara-relay
systemctl status senara-relay
```

### 3. 验证

```bash
curl -s http://127.0.0.1:9000/healthz
curl -s http://127.0.0.1:9000/metrics | head
```

首次启动 8 秒后开始首次渠道巡检，`online` 变为 `true` 即就绪。

> `ProtectSystem=full` 下 `/opt/senara-relay` 仍可写；若你修改了 `WorkingDirectory` 或数据目录位置，请同步调整该 unit。

---

## 方式三：反向代理 + HTTPS（对外提供服务）

Node 默认只监听 `127.0.0.1:9000`，由 Nginx / Caddy 终止 TLS。

### Nginx

```nginx
server {
    listen 80;
    server_name api.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    http2 on;
    server_name api.example.com;

    ssl_certificate     /etc/letsencrypt/live/api.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/api.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:9000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;       # SSE 流式必须关闭缓冲
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

### Caddy

```caddyfile
api.example.com {
    reverse_proxy 127.0.0.1:9000 {
        flush_interval -1
    }
}
```

> ⚠️ 常见坑：不关闭响应缓冲，客户端会看到「一次性蹦出整段回答」。Nginx 需要 `proxy_buffering off;`，Caddy 需要 `flush_interval -1`。

### 证书与续期

可用 acme.sh / certbot 签发与自动续期；HTTP-01 不可用时可改 DNS-01 或 ALPN 验证。续期若需停 Nginx，会短暂中断同机 443 上的其他站点。

---

## 防火墙与端口

- 只需要对外开放 **80/443**（反向代理）
- 不要直接把 `9000` 暴露到公网；管理台 `/app` 建议加 IP 白名单或放在内网
- 云服务器安全组同步只放行 80/443

---

## 升级与回滚

```bash
cd /opt/senara-relay
sudo git pull                     # 或解压新版本覆盖代码文件，保留 .env 与 data/
sudo systemctl restart senara-relay
curl -s http://127.0.0.1:9000/healthz
```

- 升级前先备份 `data/relay.db`（见[运维与排障](OPERATIONS.md#备份与恢复)）
- 回滚：切回上一个代码版本/Release 源码包后重启即可；数据库结构通过 `ensureColumn` 自动增量迁移，不删旧数据

---

## 目录与权限

```text
/opt/senara-relay/
├── .env                  配置文件（chmod 600，不要提交）
├── data/relay.db         SQLite 数据（首次启动自动创建，建议 chmod 700 目录）
├── server.mjs
├── src/
├── upstream/
└── public/
```

```bash
sudo chmod 600 /opt/senara-relay/.env
sudo chmod 700 /opt/senara-relay/data
```

---

## 从 Release 源码包部署

无需克隆仓库也可以直接使用发布包：

1. 到 [Releases](https://github.com/Snowmelt-Luna/senara-relay/releases) 下载对应平台 `senara-relay-vX.Y.Z-{linux,windows,macos}.zip`（三端内容一致，均为源码包）
2. 校验 `SHA256SUMS.txt`
3. 解压后按本页任一步骤运行
