<div align="center">

<img src="public/assets/icon-512.png" alt="Senara Relay" width="96" />

# Senara Relay

**把问题，交给更深的思考。**

面向广州大学师生与开发者的自托管 AI 中转站 —— 把校园里的 DeepSeek-R1 变成标准 OpenAI API，一个命令启动，零第三方依赖。

[![Release](https://img.shields.io/github/v/release/Snowmelt-Luna/senara-relay?color=0ea5e9&label=release)](https://github.com/Snowmelt-Luna/senara-relay/releases)
[![CI](https://github.com/Snowmelt-Luna/senara-relay/actions/workflows/ci.yml/badge.svg)](https://github.com/Snowmelt-Luna/senara-relay/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)
[![OpenAI Compatible](https://img.shields.io/badge/API-OpenAI%20Compatible-412991?logo=openai&logoColor=white)](#-api-速览)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey)](#-部署指南)

[界面实拍](#-界面实拍) · [它是什么](#-它是什么) · [核心能力](#-核心能力) · [60 秒本地体验](#-60-秒本地体验) · [部署指南](#-部署指南) · [API 速览](#-api-速览) · [排障手册](#-运维与排障)

</div>

---

## 📸 界面实拍

<p align="center">
  <img src="docs/screenshots/home.png" alt="Senara Relay 首页" width="100%" />
</p>
<p align="center"><sub>首页 —— 「把问题，交给更深的思考。」</sub></p>

<table>
<tr>
<td width="50%"><img src="docs/screenshots/login.png" alt="学生统一身份认证登录" /></td>
<td width="50%"><img src="docs/screenshots/admin.png" alt="管理控制台概览" /></td>
</tr>
<tr>
<td align="center"><sub>学生统一身份认证登录（CAS，学号 + 密码）</sub></td>
<td align="center"><sub>管理控制台 · 概览（今日用量 / 近 7 日请求 / 渠道状态 / 接入信息）</sub></td>
</tr>
</table>

> 以上截图取自本仓库代码在本机实际运行（`node server.mjs`，空数据库演示环境，非线上数据）。

---

## 🎯 它是什么？

> 上游适配面向广州大学统一认证（CAS）与 `chat.gzhu.edu.cn` 的 DeepSeek-R1 对话站点；通过环境变量即可替换为其他兼容上游。

**一个跑在单台机器上的 OpenAI 兼容 API 中转站。** 它把校园对话站点包装成标准 OpenAI 接口，同时把登录态、令牌、额度、限流、渠道故障切换这些麻烦事全部收进一个 Node.js 进程里。

### 为什么需要 Senara Relay？

| 你的身份 | 它帮你解决什么 |
|---|---|
| **学生 / 老师** | 不想每次开网页手动提问？拿到令牌后，Cherry Studio、LobeChat、NextChat、沉浸式翻译、Zotero 插件……所有支持 OpenAI 的客户端改个地址就能用 |
| **想给同学 / 课题组分享的人** | 一个管理台就能发令牌、限额度、查用量，不用把学号密码发给每个人 |
| **开发者** | 零依赖 Node 服务，内置 Prometheus `/metrics`、审计日志、function calling 解析，方便接入既有监控与自动化 |
| **校园网部署者** | 单文件 SQLite 存储、systemd 托管、支持反向代理 HTTPS，一台 2C/1G 小主机就能带起几十人 |

---

## ✨ 核心能力

<table>
<tr>
<td width="50%" valign="top">

**🪄 开箱即用**
- 完整兼容 OpenAI `Chat Completions`，支持 SSE 流式
- 协议转换：OpenAI / Responses / Claude 风格请求统一入口（`src/protocols.mjs`）
- 工具调用（function calling）解析（`src/toolcalls.mjs`）

**👥 门户与令牌**
- 学生 CAS 登录、独立 API 令牌
- 令牌级额度、RPM 限流、并发上限、可用模型、IP 白名单、到期时间
- 上游会话过期自动重登（`auto_relogin`）

**🧩 管理台**
- 概览 / 资源（令牌、渠道）/ 运营（用户、日志）/ 工具（Playground）/ 系统（公告、审计、会话、设置）

</td>
<td width="50%" valign="top">

**🛰️ 渠道调度**
- 多渠道健康检查（每 5 分钟巡检）、失败冷却、故障切换
- 精确响应缓存，重复请求零延迟
- 启动 8 秒后首次巡检，`/healthz` 直接告诉你有没有在线渠道

**📊 可观测与治理**
- Prometheus `/metrics`：请求量、Token、估算费用、渠道状态与延迟
- 请求日志默认保留 30 天后自动清理
- 管理操作审计、用量计费、告警（`src/audit.mjs`、`src/billing.mjs`、`src/alerts.mjs`）

**🧱 极简运维**
- 单个 `data/relay.db` 即全部状态，备份=复制文件
- GitHub Actions 三端语法+启动冒烟；tag 推送自动发布 Windows / Linux / macOS 源码包

</td>
</tr>
</table>

---

## 🗺️ 高级图解

### 系统架构

```mermaid
flowchart LR
    subgraph Clients["客户端"]
        direction TB
        W["网页门户 / 学生"]
        A["管理台 /app"]
        T["第三方客户端<br/>Cherry Studio · LobeChat · NextChat"]
    end

    subgraph Edge["接入层"]
        N["Nginx / Caddy<br/>TLS 终止 · SSE 不缓冲"]
    end

    subgraph Relay["Senara Relay · 127.0.0.1:9000"]
        direction TB
        H["HTTP 路由<br/>server.mjs"]
        S["会话 · 限流 · 审计"]
        K["精确响应缓存"]
        P["协议转换 · 工具调用"]
        U["渠道调度<br/>健康巡检 · 冷却 · 切换"]
    end

    CAS["GZHU 统一认证<br/>newcas.gzhu.edu.cn"]
    UP["校园对话站<br/>chat.gzhu.edu.cn · DeepSeek-R1"]
    DB[("SQLite<br/>data/relay.db")]
    PM["Prometheus<br/>/metrics"]

    W --> N
    A --> N
    T -->|"Bearer 令牌"| N
    N --> H
    H --> S
    H --> K
    H --> P
    P --> U
    U -->|"CAS 登录 / 自动重登"| CAS
    U -->|"对话请求 · SSE"| UP
    H --> DB
    S --> DB
    P --> DB
    PM -.->|"抓取"| H

    classDef edge fill:#eef6ff,stroke:#60a5fa,color:#1e3a8a;
    classDef core fill:#fff7ed,stroke:#f59e0b,color:#7c2d12;
    classDef ext fill:#f0fdf4,stroke:#22c55e,color:#14532d;
    class N edge;
    class H,S,K,P,U core;
    class CAS,UP ext;
```

### 一次对话请求的生命周期

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户端
    participant R as Senara Relay
    participant G as 会话 / 限流 / 审计
    participant K as 响应缓存
    participant P as 协议转换 / 工具调用
    participant U as 渠道调度
    participant S as 上游 CAS / 对话站

    C->>R: POST /v1/chat/completions (Bearer 令牌)
    R->>G: 校验令牌、模型权限、额度、RPM、并发
    G-->>R: 通过
    R->>K: 查询精确匹配缓存
    alt 命中缓存
        K-->>R: 缓存响应
        R-->>C: 立即返回
    else 未命中
        R->>P: 转换协议（OpenAI / Responses / Claude）
        P->>U: 选择在线渠道（优先级 / 权重 / 冷却状态）
        alt 上游会话失效
            U->>S: CAS 重新登录
            S-->>U: 新 Cookie
        end
        U->>S: 发起上游对话
        loop SSE 流式
            S-->>U: 增量内容
            U-->>P: 解析与工具调用处理
            P-->>R: 标准 OpenAI chunk
            R-->>C: data: {...}
        end
        R->>G: 写入请求日志 / Token 统计 / 估算费用
    end
```

### 渠道健康与冷却状态

```mermaid
stateDiagram-v2
    [*] --> unknown: 初始化 / 首次启动
    unknown --> online: 巡检通过
    unknown --> offline: 巡检失败
    online --> offline: 请求失败或巡检失败
    offline --> cooldown: 失败累计触发冷却
    cooldown --> online: 冷却到期且巡检恢复
    online --> online: 每 5 分钟巡检通过
    offline --> online: 巡检恢复
    note right of cooldown
        冷却期内调度器跳过该渠道
        /metrics 中 state = cooldown
    end note
```

> 状态含义与 `/metrics` 输出一致：`cooldown_until > now` 为 `cooldown`，否则按 `health` 取 `online` / `offline` / `unknown`。

### 该选哪种部署方式？

```mermaid
flowchart TD
    Start(["我要部署 Senara Relay"]) --> Q1{"只给自己用？"}
    Q1 -->|"是"| A["方式一：本机 Node 直接运行<br/>config / 本地客户端"]
    Q1 -->|"否"| Q2{"需要 7×24 在线<br/>给多人共用？"}
    Q2 -->|"是"| B["方式二：Linux + systemd<br/>/opt/senara-relay"]
    Q2 -->|"否"| A
    B --> Q3{"需要公网访问<br/>或 HTTPS？"}
    Q3 -->|"是"| C["方式三：Nginx 反代 + 证书<br/>proxy_buffering off"]
    Q3 -->|"否"| B
    C --> Done(["curl /healthz 验证"])
    B --> Done
    A --> Done
```

---

## 🧭 界面导览

Senara Relay 自带一套可安装的 PWA 前端（`public/`）：

| 页面 | 路径 | 用途 |
|---|---|---|
| 首页 | `/` | 产品介绍与入口 |
| 学生登录 | `/login` | 广州大学统一身份认证（学号 + 密码），支持自动续期 |
| 学生门户 | `/portal` | 查看与创建令牌、对话、用量统计、重新登录上游 |
| 管理台 | `/app` | 概览、令牌、渠道、用户、日志、Playground、公告、审计、会话、设置 |
| 指标 | `/metrics` | Prometheus 抓取端点 |
| 健康检查 | `/healthz` | 返回 `{"ok":true,"online":true|false,...}` |

> 学生首次登录时，统一认证密码会加密存入数据库用于上游过期自动重登；可在门户关闭自动续期并清除密文。

---

## ⚡ 60 秒本地体验

**环境要求**：Node.js **≥ 22.5**（需要内置 `node:sqlite`；推荐 Node 24）

```bash
git clone https://github.com/Snowmelt-Luna/senara-relay.git
cd senara-relay

cp .env.example .env
# 编辑 .env：至少填写 ADMIN_PASSWORD、GZHU_USER、GZHU_PASS、TOKEN_ENC_SECRET

node --disable-warning=ExperimentalWarning server.mjs
# 或 npm start
```

成功启动后终端会看到：

```text
$ node --disable-warning=ExperimentalWarning server.mjs
[senara] listening on http://127.0.0.1:9000
```

然后打开 <http://127.0.0.1:9000/>：

1. 进入 `/login` 底部「管理员入口 →」，用 `.env` 里的 `ADMIN_PASSWORD` 登录管理台 `/app`
2. 确认渠道已自动创建（来自 `GZHU_USER` / `GZHU_PASS`），等待首次健康巡检变绿
3. 在管理台发放 API 令牌，把 `http://127.0.0.1:9000/v1` 与令牌填进任意 OpenAI 兼容客户端
4. 开始对话 🎉

> **没有 `npm install`。** `package.json` 零第三方依赖，持久化直接用 Node.js 内置 `node:sqlite`，首次启动自动在 `./data/relay.db` 建库建表。

---

## 🚀 部署指南

### 方式一：个人电脑（Windows / macOS / Linux）

适合自己用或小范围试用。装好 Node ≥ 22.5 后按上面的「60 秒本地体验」直接跑；关闭终端服务即停。需要后台常驻可用 `pm2`、`nssm`（Windows）或 systemd（Linux）。

### 方式二：Linux 服务器 + systemd（推荐给多人共用）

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
curl -s http://127.0.0.1:9000/healthz
```

### 方式三：反向代理 + HTTPS（对外提供服务）

让 Node 只监听 `127.0.0.1:9000`，由 Nginx 终止 TLS：

```nginx
server {
    listen 443 ssl;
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
        proxy_buffering off;      # SSE 流式必须关闭缓冲
        proxy_read_timeout 300s;
    }
}
```

> ⚠️ 流式输出（SSE）必须设置 `proxy_buffering off`，否则客户端会看到“一次性蹦出整段回答”。

---

## ⚙️ 配置项

所有配置写在项目根目录 `.env`，也可用同名环境变量覆盖。

| 变量 | 默认值 | 必填 | 说明 |
|---|---|:---:|---|
| `PORT` | `9000` | | 监听端口 |
| `HOST` | `127.0.0.1` | | 监听地址；对外请交给反向代理 |
| `ADMIN_PASSWORD` | *(空)* | ✅ | 管理台登录密码，留空无法登录 |
| `GZHU_BASE` | `https://chat.gzhu.edu.cn` | | 上游对话站点地址 |
| `GZHU_CAS` | `https://newcas.gzhu.edu.cn` | | 上游 CAS 认证地址 |
| `GZHU_USER` | *(空)* | ✅ | 上游账号（学号），用于初始化默认渠道 |
| `GZHU_PASS` | *(空)* | ✅ | 上游密码，加密后存入数据库 |
| `BRAND_NAME` | `senara` | | 门户与标题显示的品牌名 |
| `TOKEN_ENC_SECRET` | 内置回退值 | ✅ | 数据库内密码加密密钥，生产环境必须设为随机值 |

生成强随机密钥：

```bash
openssl rand -hex 32
```

---

## 🔌 API 速览

把任意支持 OpenAI 的客户端的 Base URL 指向 `http(s)://<你的地址>/v1`，填入令牌即可。

```bash
# 1. 查看可用模型
curl http://127.0.0.1:9000/v1/models \
  -H "Authorization: Bearer <你的令牌>"

# 2. 对话（流式）
curl http://127.0.0.1:9000/v1/chat/completions \
  -H "Authorization: Bearer <你的令牌>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-r1",
    "messages": [{"role": "user", "content": "用三句话解释什么是 API 中转站"}],
    "stream": true
  }'
```

| 路由 | 说明 |
|---|---|
| `GET /v1/models` | 列出当前可用模型 |
| `POST /v1/chat/completions` | OpenAI 兼容对话，支持 SSE 流式与工具调用 |
| `GET /healthz` | 健康检查：`ok`、`online`、`uptime_s` |
| `GET /metrics` | Prometheus 指标（请求、Token、费用、渠道延迟 / 状态） |

**客户端接入示例（Cherry Studio / LobeChat / NextChat 等）**

| 配置项 | 填写内容 |
|---|---|
| API 地址 / Base URL | `http://<你的地址>:9000/v1`（或反代后的 `https://api.example.com/v1`） |
| API Key | 管理台 / 门户发放的令牌 |
| 模型 | 用 `/v1/models` 返回的模型名（默认渠道为 `deepseek-r1`） |

---

## 🛠️ 运维与排障

### 排障手册

| 症状 | 常见原因 | 处理 |
|---|---|---|
| `/healthz` 返回 `"online": false` | 上游渠道未通过健康检查 / CAS 登录失败 | 检查 `.env` 的 `GZHU_USER` / `GZHU_PASS`；看 `journalctl -u senara-relay -f`；等待下一轮 5 分钟巡检或重启服务 |
| 客户端返回 401 | 令牌错误、已禁用 / 过期，或上游会话失效 | 在门户确认令牌状态；上游会话失效可在管理台开启自动重登或重新登录 |
| 对话一次性蹦出全文 | Nginx 缓冲了 SSE | 设置 `proxy_buffering off;` |
| 502 / 连接被拒绝 | Node 未启动或监听地址不是 `127.0.0.1` | `systemctl status senara-relay`；核对 `HOST` / `PORT`，`ss -ltnp \| grep 9000` |
| 首次启动报 `no such column: user_id` | 使用旧版本源码在全新数据库启动（已在本仓库修复） | 升级到本仓库最新代码，或删除空库后重启 |
| 费用估算不准 | `model_prices` 未配置 | 在管理台配置模型单价后按 Token 估算 |

### 备份与升级

```bash
# 备份（SQLite 状态全在这一个文件里；建议先合并 WAL）
sudo sqlite3 /opt/senara-relay/data/relay.db "PRAGMA wal_checkpoint(TRUNCATE);"
sudo mkdir -p /var/backups/senara
sudo cp /opt/senara-relay/data/relay.db /var/backups/senara/relay-$(date +%F).db

# 升级
cd /opt/senara-relay && sudo git pull
sudo systemctl restart senara-relay
curl -s http://127.0.0.1:9000/healthz
```

### 日志与指标

```bash
journalctl -u senara-relay -f          # 服务日志
curl -s http://127.0.0.1:9000/metrics  # Prometheus 指标
```

关键指标：`senara_up`、`senara_requests_today`、`senara_tokens_today`、`senara_cost_today`、`senara_channel_state`、`senara_channel_latency_ms`、`senara_errors_5m`、`senara_response_cache_entries`。

---

## 🔐 安全与合规

- **不要提交** `.env` 与 `data/` —— `relay.db` 含学号、会话、请求日志与加密后的上游密码
- **必须设置**随机 `TOKEN_ENC_SECRET`；未设置时 `src/token-crypto.mjs` 会回退到内置默认密钥
- **保护管理台 `/app`**：建议限制来源 IP，或放在内网 / 零信任网关后
- **TLS 终止在反向代理**：Node 默认只监听 `127.0.0.1`
- **上游适配说明**：`upstream/cas_des.js`、`src/cas.mjs` 与默认 `GZHU_*` 地址针对广州大学统一认证与对话站点，仅用于个人 / 校内合法用途；公开或分发前请自行确认符合学校相关管理规定，勿公开传播他人账号与令牌

---

## ❓ FAQ

<details>
<summary><b>需要 <code>npm install</code> 吗？</b></summary>

不需要。项目零第三方依赖，只要 Node.js ≥ 22.5。
</details>

<details>
<summary><b>为什么第一次启动后等一会儿才有输出？</b></summary>

服务启动 8 秒后开始首次渠道健康巡检，之后每 5 分钟一次；首次巡检完成前 `/healthz` 的 `online` 可能为 `false`。
</details>

<details>
<summary><b>模型名从哪来？</b></summary>

来自已启用的上游渠道，用 `GET /v1/models` 查询。默认渠道由 `.env` 的 `GZHU_USER` / `GZHU_PASS` 初始化，模型为 `deepseek-r1`。
</details>

<details>
<summary><b>上游会话过期了怎么办？</b></summary>

管理台为对应账号开启自动重登录（`auto_relogin`），或由调度器在请求失败时自动重登。学生账号的统一认证密码只加密存库用于此用途。
</details>

<details>
<summary><b>数据存在哪？怎么迁移？</b></summary>

单个 SQLite 文件 `data/relay.db`（WAL 模式），连同同目录 `-wal` / `-shm` 一起复制，或先执行 checkpoint 再复制。
</details>

<details>
<summary><b>支持哪些系统？</b></summary>

任何能运行 Node.js ≥ 22.5 的 Windows / Linux / macOS 系统均可；GitHub Actions 对三端做语法与启动冒烟验证，tag 推送时自动发布三端源码包。
</details>

---

## 📁 项目结构

<details>
<summary>展开查看 17 个后端模块与前端资源</summary>

```text
.
├── server.mjs              入口：HTTP 路由、静态资源、OpenAI 接口、/metrics
├── src/
│   ├── relay.mjs           转发与协议处理核心
│   ├── protocols.mjs       OpenAI / Responses / Claude 协议转换
│   ├── upstream.mjs        渠道调度、CAS 登录与自动重登
│   ├── cas.mjs             CAS 认证客户端
│   ├── admin.mjs           门户与管理台后端 API
│   ├── db.mjs              node:sqlite 建表、迁移与初始化
│   ├── sessions.mjs        管理员 / 用户会话与令牌
│   ├── token-crypto.mjs    令牌与密码加解密
│   ├── toolcalls.mjs       工具调用解析
│   ├── http-util.mjs       HTTP 工具函数
│   ├── ratelimit.mjs       限流
│   ├── cache.mjs           精确响应缓存
│   ├── billing.mjs         用量计费
│   ├── alerts.mjs          告警
│   ├── persona.mjs         人设与提示词
│   ├── audit.mjs           审计日志
│   └── env.mjs             .env 读取
├── upstream/
│   └── cas_des.js          上游 CAS 登录表单加密（DES）实现
├── public/                 前端 PWA（index / portal / app / login + assets）
├── docs/screenshots/       README 运行截图
├── data/                   运行时数据（已 gitignore）
├── .github/workflows/      CI（三端语法+冒烟）与 Release（三端源码包）
├── .env.example            环境变量模板
└── package.json
```

</details>

---

<div align="center">

**Senara Relay** · 让校园 AI 能力触手可及

[提交 Issue](https://github.com/Snowmelt-Luna/senara-relay/issues) · [查看 Releases](https://github.com/Snowmelt-Luna/senara-relay/releases) · [Star 支持](https://github.com/Snowmelt-Luna/senara-relay)

<sub>未附带许可证文件；如需公开分发请先补充 LICENSE。</sub>

</div>
