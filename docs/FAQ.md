# 常见问题（FAQ）

<details open>
<summary><b>需要 <code>npm install</code> 吗？需要数据库服务吗？</b></summary>

都不需要。项目零第三方依赖，持久化使用 Node.js 内置 `node:sqlite`，只需要 Node.js ≥ 22.5。
</details>

<details>
<summary><b>为什么第一次启动后 <code>/healthz</code> 的 online 是 false？</b></summary>

服务启动约 8 秒后才开始首次渠道健康巡检，之后每 5 分钟一次；首次巡检完成前 `online` 为 `false` 属正常现象。长时间为 `false` 请检查 `.env` 的 `GZHU_USER` / `GZHU_PASS` 与网络。
</details>

<details>
<summary><b>模型名从哪来？为什么我看不到模型？</b></summary>

模型来自已启用的上游渠道。默认渠道由 `.env` 的 `GZHU_USER` / `GZHU_PASS` 在首次建库时创建，模型为 `deepseek-r1`。用 `GET /v1/models` 查询当前可用模型；没有模型通常说明渠道被禁用或没有在线渠道。
</details>

<details>
<summary><b>上游会话过期了怎么办？</b></summary>

- 学生：门户默认开启自动重登录（`auto_relogin`），上游会话失效时由调度器自动重新登录；也可在门户重新登录上游
- 渠道：管理台可配置上游账号，出错时会自动重登
</details>

<details>
<summary><b>数据存在哪？怎么迁移？</b></summary>

单个 SQLite 文件 `data/relay.db`（WAL 模式）。迁移时连同同目录 `-wal` / `-shm` 一起复制，或先执行 `PRAGMA wal_checkpoint(TRUNCATE)` 再复制。详见[运维与排障](OPERATIONS.md#备份与恢复)。
</details>

<details>
<summary><b>支持哪些系统？</b></summary>

任何能运行 Node.js ≥ 22.5 的 Windows / Linux / macOS 系统均可。GitHub Actions 会在三端执行语法检查与启动冒烟测试；推送 `v*` tag 时自动发布三端源码包。
</details>

<details>
<summary><b>为什么流式回答会一次性蹦出来？</b></summary>

反向代理缓冲了 SSE。Nginx 设置 `proxy_buffering off;`，Caddy 设置 `flush_interval -1`。见[部署指南](DEPLOY.md#方式三反向代理--https对外提供服务)。
</details>

<details>
<summary><b>费用是怎么算的？</b></summary>

按 `model_prices` 表中对应模型的每百万输入/输出 Token 单价估算，记录在请求日志并聚合到每日统计。未配置单价时费用为 0。
</details>

<details>
<summary><b>可以给课题组 / 班级多人用吗？</b></summary>

可以。用管理台创建多个令牌，分别设置额度、RPM、并发上限、可用模型与到期时间即可。部署建议用 Linux + systemd + Nginx HTTPS（见[部署指南](DEPLOY.md)）。
</details>

<details>
<summary><b>在线体验实例是谁维护的？可以长期用吗？</b></summary>

<https://api.senara-lura.duckdns.org/> 由项目作者自建维护，仅面向广州大学师生，请合理使用。若需要稳定长期使用或给多人用，建议自行部署一套。
</details>

<details>
<summary><b>为什么仓库是 SHA-256 对象格式？</b></summary>

本仓库创建时使用了 GitHub 的 SHA-256 仓库格式（提交哈希为 64 位）。`git clone / push` 与 `actions/checkout` 均正常；若第三方工具调用 GitHub contents API 报 `malformed blob SHA`，属该工具未适配 SHA-256，与仓库内容无关。
</details>

<details>
<summary><b>项目使用什么许可证？</b></summary>

本项目基于 [MIT License](../LICENSE) 开源，可自由使用、修改与分发；上游适配代码（`upstream/cas_des.js` 等）的使用请同时遵守[安全与合规](SECURITY.md)中的校园使用说明。
</details>

<details>
<summary><b>还有问题？</b></summary>

- 先看[运维与排障](OPERATIONS.md)
- 再查[配置参考](CONFIGURATION.md)与 [API 参考](API.md)
- 仍未解决可在 [Issues](https://github.com/Snowmelt-Luna/senara-relay/issues) 提问
</details>
