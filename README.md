<div align="center">

<img src="public/assets/icon-512.png" alt="Senara Relay" width="88" />

# Senara Relay

**把问题，交给更深的思考。**

把广州大学校园里的 DeepSeek-R1，变成你自己的 OpenAI 兼容 API。<br/>
零第三方依赖 · 一个命令启动 · 门户 / 令牌 / 额度 / 监控一站配齐。

[![Website](https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E4%BD%93%E9%AA%8C-api.senara--lura.duckdns.org-0ea5e9?style=flat-square)](https://api.senara-lura.duckdns.org/)
[![Release](https://img.shields.io/github/v/release/Snowmelt-Luna/senara-relay?style=flat-square&color=0ea5e9&label=release)](https://github.com/Snowmelt-Luna/senara-relay/releases)
[![CI](https://github.com/Snowmelt-Luna/senara-relay/actions/workflows/ci.yml/badge.svg?style=flat-square)](https://github.com/Snowmelt-Luna/senara-relay/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen?style=flat-square)](package.json)
[![OpenAI Compatible](https://img.shields.io/badge/API-OpenAI%20Compatible-412991?style=flat-square&logo=openai&logoColor=white)](docs/API.md)
[![License](https://img.shields.io/badge/license-MIT-2f6b4f?style=flat-square)](LICENSE)

[⚡ 快速体验](#-快速体验) · [📸 界面实拍](#-界面实拍) · [✨ 为什么选它](#-为什么选择-senara-relay) · [🗺️ 系统架构](#-系统架构) · [📚 文档导航](#-文档导航) · [🚀 开始部署](#-开始部署)

</div>

---

## ⚡ 快速体验

> 不想配环境？在线实例已经跑起来了，打开浏览器就能用。

**① 打开体验入口** → <https://api.senara-lura.duckdns.org/>

用**广州大学统一身份认证**（学号 + 密码）登录。

**② 拿一个 API 令牌** → 进入学生门户 `/portal`，创建令牌并复制。

**③ 接入任意 OpenAI 兼容客户端**

| 配置项 | 填写内容 |
|---|---|
| Base URL | `https://api.senara-lura.duckdns.org/v1` |
| API Key | 第 ② 步复制的令牌 |
| 模型 | `deepseek-r1` |

```bash
curl https://api.senara-lura.duckdns.org/v1/chat/completions \
  -H "Authorization: Bearer <你的令牌>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-r1",
    "messages": [{"role": "user", "content": "用三句话介绍 Senara Relay"}],
    "stream": true
  }'
```

> 在线实例由本项目自建维护，仅面向广州大学师生，请合理使用、勿分享账号与令牌。<br/>
> 想本地跑一份或给课题组部署？见 [快速开始](docs/QUICKSTART.md) 与 [部署指南](docs/DEPLOY.md)。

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
<td align="center"><sub>学生统一身份认证登录（CAS）</sub></td>
<td align="center"><sub>管理控制台 · 概览（用量 / 近 7 日请求 / 渠道状态 / 接入信息）</sub></td>
</tr>
</table>

> 截图取自本仓库代码本机实际运行（空数据库演示环境，非线上数据）。

---

## ✨ 为什么选择 Senara Relay

| 你是 | 它能给你什么 |
|---|---|
| **学生 / 老师** | 告别每次开网页手动提问。拿到令牌后，Cherry Studio、LobeChat、NextChat、沉浸式翻译、Zotero 插件……所有支持 OpenAI 的客户端改个地址就能用 |
| **想分享给同学 / 课题组的人** | 一个管理台发令牌、限额度、查用量，不用把学号密码发给每个人；学生也能用学号自助登录门户 |
| **开发者** | 零第三方依赖的 Node.js 服务，内置 OpenAI / Responses / Claude 协议转换、工具调用解析、Prometheus 指标、审计日志，方便接入监控与自动化 |
| **校园网部署者** | 单文件 SQLite、systemd 托管、反向代理 HTTPS，一台 2C/1G 小主机就能带起几十人；GitHub Actions 三端验证，tag 推送自动发布 |

**核心亮点**

- 🪄 **标准 OpenAI 接口**：SSE 流式输出、function calling、多协议入口统一转换
- 👥 **门户与令牌**：学生 CAS 登录、独立令牌、额度 / RPM / 并发 / 可用模型 / IP 白名单 / 到期时间、上游会话过期自动重登
- 🛰️ **渠道调度**：每 5 分钟健康巡检、失败冷却、自动切换、精确响应缓存
- 📊 **可观测与治理**：Prometheus `/metrics`、请求日志默认保留 30 天、用量计费、操作审计、告警
- 🧱 **极简运维**：`data/relay.db` 即全部状态，备份 = 复制一个文件

---

## 🗺️ 系统架构

```mermaid
flowchart LR
    subgraph Clients["客户端"]
        direction TB
        W["网页门户 / 学生"]
        A["管理台 /app"]
        T["第三方 OpenAI 客户端"]
    end

    N["Nginx / Caddy<br/>TLS · SSE 不缓冲"]

    subgraph Relay["Senara Relay · 127.0.0.1:9000"]
        direction TB
        H["HTTP 路由<br/>server.mjs"]
        S["会话 · 限流 · 审计"]
        K["精确响应缓存"]
        P["协议转换 · 工具调用"]
        U["渠道调度<br/>巡检 · 冷却 · 切换"]
    end

    CAS["GZHU 统一认证"]
    UP["chat.gzhu.edu.cn<br/>DeepSeek-R1"]
    DB[("SQLite<br/>data/relay.db")]

    W --> N
    A --> N
    T -->|"Bearer 令牌"| N
    N --> H
    H --> S
    H --> K
    H --> P
    P --> U
    U -->|"CAS 登录 / 自动重登"| CAS
    U -->|"对话 · SSE"| UP
    H --> DB
    S --> DB
    P --> DB

    classDef edge fill:#eef6ff,stroke:#60a5fa,color:#1e3a8a;
    classDef core fill:#fff7ed,stroke:#f59e0b,color:#7c2d12;
    classDef ext fill:#f0fdf4,stroke:#22c55e,color:#14532d;
    class N edge;
    class H,S,K,P,U core;
    class CAS,UP ext;
```

请求时序、渠道状态机与模块/数据表设计见 [架构设计](docs/ARCHITECTURE.md)。

---

## 📚 文档导航

| 文档 | 内容 |
|---|---|
| [快速开始](docs/QUICKSTART.md) | 在线体验细则、本地 60 秒体验、首次配置向导、curl / Python / Node 示例 |
| [部署指南](docs/DEPLOY.md) | 本机、Linux + systemd、Nginx / Caddy HTTPS 反代、升级与回滚 |
| [配置参考](docs/CONFIGURATION.md) | `.env` 全量变量、密钥生成、渠道配置、自动重登、计费设置 |
| [架构设计](docs/ARCHITECTURE.md) | 系统架构图、请求时序图、渠道状态机、模块职责、SQLite 表结构 |
| [API 参考](docs/API.md) | `/v1/models`、`/v1/chat/completions`、`/healthz`、`/metrics`、错误格式 |
| [运维与排障](docs/OPERATIONS.md) | 排障手册、日志与指标、备份恢复、升级回滚 |
| [安全与合规](docs/SECURITY.md) | 密钥管理、暴露面控制、数据隐私、校园使用说明 |
| [常见问题](docs/FAQ.md) | 零依赖、首次巡检、模型、会话过期、流式缓冲等高频问答 |
| [开发与发布](docs/DEVELOPMENT.md) | 项目结构、本地调试、CI 三端测试、Release 打包流程 |

---

## 🚀 开始部署

**本地跑起来只需三行：**

```bash
git clone https://github.com/Snowmelt-Luna/senara-relay.git && cd senara-relay
cp .env.example .env      # 填 ADMIN_PASSWORD / GZHU_USER / GZHU_PASS / TOKEN_ENC_SECRET
node --disable-warning=ExperimentalWarning server.mjs
```

打开 <http://127.0.0.1:9000/>，用 `.env` 中的 `ADMIN_PASSWORD` 登录管理台即可。

- 多人 / 公网部署 → [部署指南](docs/DEPLOY.md)
- 环境变量说明 → [配置参考](docs/CONFIGURATION.md)
- 遇到问题 → [运维与排障](docs/OPERATIONS.md) · [FAQ](docs/FAQ.md)

---

<div align="center">

**Senara Relay** · 让校园 AI 能力触手可及

[在线体验](https://api.senara-lura.duckdns.org/) · [Releases](https://github.com/Snowmelt-Luna/senara-relay/releases) · [Issues](https://github.com/Snowmelt-Luna/senara-relay/issues) · [Star](https://github.com/Snowmelt-Luna/senara-relay)

<sub>MIT License © 2026 Snowmelt-Luna · 详见 <a href="LICENSE">LICENSE</a></sub>

</div>
