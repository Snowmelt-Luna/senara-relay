<div align="center">

# Senara Relay

**把校园里的 DeepSeek-R1，变成你自己的 OpenAI API。**

一个零依赖、开箱即用的自托管 AI 中转站 —— 门户、令牌、额度、渠道调度、监控，一站配齐。

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)
[![OpenAI Compatible](https://img.shields.io/badge/API-OpenAI%20Compatible-412991?logo=openai&logoColor=white)](#api-速览)
[![Zero Config](https://img.shields.io/badge/deploy-single%20file-0ea5e9)](#快速开始)
[![Pure ESM](https://img.shields.io/badge/module-ESM-f7df1e?logo=javascript&logoColor=black)](#目录结构)

[快速开始](#快速开始) · [核心亮点](#核心亮点) · [API 速览](#api-速览) · [部署建议](#部署建议) · [安全说明](#安全说明)

</div>

---

## 这是什么？

Senara Relay 是一个跑在单台小主机上的 **OpenAI 兼容 API 中转站**。它站在你的用户与上游对话站之间，把登录、令牌、额度、并发、故障切换这些琐事全部收进一个进程里。

- 对 **普通用户**：打开网页 → 登录 → 复制令牌 → 填进任何支持 OpenAI 的客户端（Cherry Studio、LobeChat、NextChat、沉浸式翻译…），开始对话。
- 对 **技术人员**：一个 `node server.mjs` 就能跑，无 `npm install`、无数据库服务、无容器编排；内置 Prometheus 指标，方便接入现有监控。

> 上游适配面向广州大学（GZHU）统一认证（CAS）与 `chat.gzhu.edu.cn` 的 `DeepSeek-R1` 对话站点，相关实现见 `upstream/cas_des.js`、`src/cas.mjs` 及默认 `GZHU_BASE` / `GZHU_CAS`；通过环境变量即可替换为其他兼容上游。

---

## 核心亮点

### 对使用者

- **一个令牌，处处可用** —— 完整兼容 OpenAI 接口，改个 Base URL 和 Key，现有工具全部照常工作
- **网页门户** —— 首页、登录、个人门户、管理台，一套 PWA，可安装到桌面
- **按令牌管额度** —— 每个令牌独立限流、独立统计，谁用了多少一目了然
- **掉线自愈** —— 上游会话过期后自动重新登录，无需人工盯着

### 对开发者

- **零第三方依赖** —— `package.json` 只有 `name`、`version`、`start`，持久化直接用 Node.js 内置 `node:sqlite`
- **多协议入口** —— OpenAI Chat Completions、Responses、Claude 风格请求统一转换（`src/protocols.mjs`）
- **流式优先** —— SSE 逐字输出，工具调用（function calling）完整解析
- **渠道调度** —— 多渠道健康检查、失败冷却、自动切换、失败重试
- **精确响应缓存** —— 相同请求直接命中缓存，省额度也省等待
- **可观测** —— `/metrics` 暴露请求量、Token 数、估算费用、渠道延迟与熔断状态
- **可审计** —— 请求日志、令牌操作、管理动作全部落库（`src/audit.mjs`）

---

## 架构一览

```mermaid
flowchart LR
    U[用户 / 客户端] -->|Bearer 令牌| R[Senara Relay :9000]
    A[管理台 /app] --> R
    R --> S[会话与限流<br/>sessions · ratelimit]
    R --> C[响应缓存<br/>cache]
    R --> T[协议转换<br/>protocols · toolcalls]
    T --> U2[渠道调度<br/>upstream · cas]
    U2 -->|CAS 登录 + 对话| P[上游 DeepSeek-R1 站点]
    R --> D[(SQLite<br/>data/relay.db)]
    R --> M[Prometheus 指标<br/>/metrics]
```

---

## 快速开始

**环境要求**：Node.js ≥ 22.5（需要内置 `node:sqlite`，推荐 Node 24）

```bash
# 1. 获取代码
git clone <你的仓库地址> senara-relay
cd senara-relay

# 2. 配置环境变量
cp .env.example .env
# 至少填写：ADMIN_PASSWORD、GZHU_USER、GZHU_PASS、TOKEN_ENC_SECRET

# 3. 启动（无需 npm install）
node --disable-warning=ExperimentalWarning server.mjs
# 或
npm start
```

启动后：

| 入口 | 地址 |
|---|---|
| 门户 / 管理台 | `http://127.0.0.1:9000/`（管理台 `/app`，密码为 `ADMIN_PASSWORD`） |
| OpenAI 兼容接口 | `http://127.0.0.1:9000/v1` |
| 健康检查 | `http://127.0.0.1:9000/healthz` |
| 监控指标 | `http://127.0.0.1:9000/metrics` |

首次启动会自动在 `./data/relay.db` 建库建表，并用 `.env` 中的 `GZHU_*` 初始化默认上游渠道。

---

## API 速览

支持标准的 OpenAI 调用方式，把任意客户端的 Base URL 指向 `http://<你的地址>:9000/v1` 即可。

```bash
# 查看可用模型
curl http://127.0.0.1:9000/v1/models \
  -H "Authorization: Bearer <你的令牌>"

# 对话（支持 stream: true）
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
| `POST /v1/chat/completions` | OpenAI 兼容对话接口，支持 SSE 流式与工具调用 |
| `GET /healthz` | 健康检查（返回是否存在可用上游渠道） |
| `GET /metrics` | Prometheus 指标 |

---

## 配置项

所有配置通过项目根目录 `.env` 读取（也可用同名环境变量覆盖）。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `9000` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `ADMIN_PASSWORD` | *(空)* | 管理台登录密码，未设置将无法登录 |
| `GZHU_BASE` | `https://chat.gzhu.edu.cn` | 上游对话站点地址 |
| `GZHU_CAS` | `https://newcas.gzhu.edu.cn` | 上游 CAS 认证地址 |
| `GZHU_USER` | *(空)* | 上游账号（学号），用于初始化默认渠道 |
| `GZHU_PASS` | *(空)* | 上游密码，加密后存入数据库 |
| `BRAND_NAME` | `senara` | 门户与标题显示的品牌名 |
| `TOKEN_ENC_SECRET` | 内置回退值 | 数据库内密码的加密密钥，**生产环境必须设置** |

> 生成强随机密钥：`openssl rand -hex 32`

---

## 部署建议

- **反向代理 + HTTPS**：用 Nginx / Caddy 终止 TLS 后转发到 `127.0.0.1:9000`，不要直接暴露 Node 进程
- **systemd 托管**：`Restart=always` + `RestartSec=5`，进程挂掉自动拉起
- **管理台保护**：给 `/app` 加 IP 白名单或额外认证，避免管理密码暴露在公网
- **定期备份**：`data/relay.db` 即全部状态，**备份它等于备份一切**（记得包含 `-wal` / `-shm` 或先做 checkpoint）
- **放在监控里**：`/metrics` 可直接接入 Prometheus + Grafana

---

## 目录结构

```text
.
├── server.mjs              入口：HTTP 路由、静态资源、OpenAI 接口、/metrics
├── src/
│   ├── relay.mjs           转发与协议处理核心
│   ├── protocols.mjs       OpenAI / Responses / Claude 协议转换
│   ├── upstream.mjs        上游渠道调度、CAS 登录与自动重登
│   ├── cas.mjs             CAS 认证客户端
│   ├── admin.mjs           门户与管理台后端 API
│   ├── db.mjs              node:sqlite 建表与初始化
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
├── data/                   运行时数据（已 gitignore，不提交）
├── .env.example            环境变量模板
└── package.json
```

---

## 安全说明

- **不要提交** `.env` 与 `data/` —— `relay.db` 含账号、会话、请求记录与加密后的上游密码
- **必须设置** 随机 `TOKEN_ENC_SECRET` —— 未设置时会回退到内置默认密钥（见 `src/token-crypto.mjs`）
- **上游适配代码** `upstream/cas_des.js` 与默认 `GZHU_*` 地址针对特定学校登录协议，公开使用前请自行确认是否符合目标站点使用条款
- **最小暴露面** —— 默认监听 `127.0.0.1`，只让反向代理对外

---

## 常见问题

**Q：需要 `npm install` 吗？**
A：不需要，项目零第三方依赖，只要有 Node.js ≥ 22.5。

**Q：模型名从哪来？**
A：来自已启用的上游渠道，先用 `GET /v1/models` 查询。

**Q：上游会话过期了怎么办？**
A：在管理台为该账号开启自动重登录，或由调度器在请求失败时自动重新登录。

**Q：数据存在哪？**
A：单个 SQLite 文件 `data/relay.db`，备份与迁移都只需复制它。

---

## License

未附带许可证文件。如需公开分发，请先补充 LICENSE。
