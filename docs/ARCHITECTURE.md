# 架构设计

Senara Relay 是一个单进程 Node.js 服务：HTTP 入口、协议转换、渠道调度、门户与管理台、持久化全部在一个 ESM 工程内，无第三方运行时依赖。

---

## 系统架构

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

---

## 一次对话请求的生命周期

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

---

## 渠道健康与冷却状态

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

- 服务启动约 **8 秒** 后执行首次 `healthTick`，之后每 **5 分钟** 一次（`testChannelById`）
- `/metrics` 中 `senara_channel_state` 的取值由 `cooldown_until > now` 优先判为 `cooldown`，否则按 `health` 字段取 `online` / `offline` / `unknown`
- 失败累计使渠道进入冷却（`cooldown_until`），调度时跳过；冷却结束并由巡检确认后恢复

---

## 模块地图

| 模块 | 职责 |
|---|---|
| `server.mjs` | HTTP 服务入口：安全响应头、`/healthz`、`/metrics`、`/v1/*`、`/api/*`、静态资源、后台巡检/清理定时器 |
| `src/relay.mjs` | 转发与对话处理核心：令牌校验、额度/限流/并发、缓存、调用上游、SSE 回写、日志与计费 |
| `src/protocols.mjs` | OpenAI Chat Completions / Responses / Claude 风格请求与响应的协议转换 |
| `src/toolcalls.mjs` | 工具调用（function calling）增量解析与重组 |
| `src/upstream.mjs` | 渠道选择、CAS 登录、上游请求、错误分类与自动重登 |
| `src/cas.mjs` | 广州大学统一认证客户端（配合 `upstream/cas_des.js` 完成登录表单加密） |
| `src/admin.mjs` | 管理台与门户后端 API：登录、令牌、渠道、用户、日志、设置、Playground、审计等 |
| `src/db.mjs` | `node:sqlite` 打开数据库、建表、自动迁移（`ensureColumn`）、默认渠道与人设种子数据 |
| `src/sessions.mjs` | 管理员会话、学生会话、令牌生成与校验（SHA-256 哈希存储） |
| `src/token-crypto.mjs` | 上游密码与令牌密文的加解密，密钥来自 `TOKEN_ENC_SECRET` |
| `src/ratelimit.mjs` | 令牌 RPM 限流、并发限制、登录失败限制 |
| `src/cache.mjs` | 精确匹配响应缓存及命中统计 |
| `src/billing.mjs` | 按 `model_prices` 估算单次请求费用 |
| `src/alerts.mjs` | 渠道异常告警 |
| `src/audit.mjs` | 管理操作审计日志 |
| `src/persona.mjs` | 内置人设 / 提示词 |
| `src/http-util.mjs` | JSON 响应、OpenAI 错误格式、Cookie 解析、请求体读取等工具 |
| `src/env.mjs` | 读取项目根目录 `.env` 并与 `process.env` 合并 |
| `upstream/cas_des.js` | 上游 CAS 登录表单的 DES 加密实现 |

---

## 数据存储

SQLite 数据库位于 `data/relay.db`（WAL 模式，首次启动自动创建，目录权限 700）。主要表：

| 表 | 说明 |
|---|---|
| `tokens` | API 令牌：哈希、前缀、后四位、额度、RPM、并发、可用模型、IP 白名单、到期时间、累计用量 |
| `channels` | 上游渠道：类型、模型、优先级、权重、配置 JSON、健康状态、延迟、失败计数、冷却截止时间 |
| `users` | 学生账号：学号、启用状态、上游 Cookies、在线状态、加密的上游密码、`auto_relogin`、累计用量 |
| `user_sessions` / `sessions` | 学生会话 / 管理员会话（令牌哈希、过期时间、IP、UA） |
| `admin_tokens` | 管理 API Token |
| `logs` | 请求日志：令牌、渠道、模型、流式、状态码、Token 数、延迟、TTFT、客户端 IP、错误、来源、估算费用、缓存命中、工具调用 |
| `conversations` | 门户对话记录（用户、标题、模型、人设、消息、置顶） |
| `personas` | 人设与提示词（含内置种子人设） |
| `stats_daily` | 按天聚合的请求、成功率、Token、延迟统计 |
| `model_prices` | 模型单价（每百万输入/输出 Token） |
| `announcements` | 站点公告 |
| `audit_logs` | 管理与系统操作审计 |
| `settings` | 键值设置（如 `log_retention_days`） |

---

## 关键机制

- **令牌安全**：明文令牌只在创建时返回一次；数据库仅存 SHA-256 哈希与前缀/后四位用于展示
- **上游密码**：使用 `TOKEN_ENC_SECRET` 派生密钥加密后存入 `users.cas_pass_enc` / 渠道配置
- **流式输出**：SSE 逐块回写；反向代理必须关闭响应缓冲
- **响应缓存**：对相同请求做精确匹配缓存，命中直接返回并记录 `cache_hit=1`
- **统计与清理**：请求结束后更新 `logs`、`stats_daily`；启动时与运行期间按保留天数清理过期日志
- **健康巡检**：每分钟级调度由后台定时器完成（首次 8s，之后 5min）
