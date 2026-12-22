# 配置参考

所有配置来自项目根目录 `.env`；同名环境变量优先级更高（`env = { ...readEnvFile(), ...process.env }`）。

从模板开始：

```bash
cp .env.example .env
```

---

## 环境变量

| 变量 | 默认值 | 必填 | 说明 |
|---|---|:---:|---|
| `PORT` | `9000` | | 监听端口 |
| `HOST` | `127.0.0.1` | | 监听地址；对外服务请保持 `127.0.0.1` 并交给反向代理 |
| `ADMIN_PASSWORD` | *(空)* | ✅ | 管理台 `/app` 登录密码；留空时管理台无法登录 |
| `GZHU_BASE` | `https://chat.gzhu.edu.cn` | | 上游对话站点地址 |
| `GZHU_CAS` | `https://newcas.gzhu.edu.cn` | | 上游 CAS 统一认证地址 |
| `GZHU_USER` | *(空)* | ✅ | 上游账号（学号）；首次建库时用于创建默认渠道 |
| `GZHU_PASS` | *(空)* | ✅ | 上游密码；与学号一起加密后存入数据库 |
| `BRAND_NAME` | `senara` | | 门户与页面标题显示的品牌名（自定义名称时可用） |
| `TOKEN_ENC_SECRET` | 内置回退值 | ✅ | 数据库内上游密码的加密密钥；**生产环境必须设置** |

> `.env` 支持 `#` 注释、空行；值可用单引号或双引号包裹（读取时会去掉外层引号）。

### 生成 `TOKEN_ENC_SECRET`

```bash
openssl rand -hex 32
```

- 未设置时 `src/token-crypto.mjs` 会回退到内置默认密钥 `'senara-local-token-key'`，**不适合生产环境**
- 更换该密钥会导致已加密存储的上游密码无法解密，需要在管理台重新配置/重新登录

---

## 最小可用配置示例

```dotenv
PORT=9000
HOST=127.0.0.1
ADMIN_PASSWORD=change-this-admin-password
GZHU_USER=你的学号
GZHU_PASS=你的统一认证密码
TOKEN_ENC_SECRET=用openssl生成的64位十六进制串
```

其余键省略时使用默认值（`GZHU_BASE`、`GZHU_CAS`、`BRAND_NAME=senara`）。

---

## 管理员入口

- 页面：`http://<host>:<port>/login` 底部「管理员入口 →」，或直接访问 `http://<host>:<port>/app`
- 密码：`ADMIN_PASSWORD`
- 会话：登录后下发 `HttpOnly` Cookie，有效期 7 天
- 管理台还可创建 **管理 API Token**（`admin_tokens` 表），通过 `Authorization: Bearer <admin token>` 调用 `/api/*`

---

## 渠道配置

首次启动时，若数据库中没有渠道且设置了 `GZHU_USER` / `GZHU_PASS`，会自动创建一个默认渠道：

| 字段 | 默认渠道取值 |
|---|---|
| 名称 | `广大 DeepSeek-R1` |
| 类型 | `gzhu-dify` |
| 模型 | `deepseek-r1` |
| 优先级 / 权重 | `10 / 1` |
| 配置 | `base_url`、`cas_base`、`app=deepseek`、`username`、`password` |

后续可在管理台「渠道」页增删改：启用/禁用、优先级、权重、模型列表、`base_url` / `cas_base`、上游账号密码、健康状态。

> 仅当 `channels` 表为空时才会自动种子化默认渠道；如果已经有渠道，修改 `.env` 不会覆盖数据库里的渠道配置。

---

## 学生登录与自动重登

- 学生通过 `/login` 使用学号 + 统一认证密码登录（`POST /api/student/login`）
- 登录成功后保存上游会话 Cookie；同时把密码加密存入 `users.cas_pass_enc`
- `users.auto_relogin` 默认开启（`1`）：上游会话过期时自动用存库密码重新登录
- 在门户可关闭自动续期并清除已存密文

---

## 计费与统计

- `model_prices` 表按模型配置每百万 Token 输入/输出单价与币种（默认 `CNY`）
- 每次请求结束把 `prompt_tokens` / `completion_tokens` / 估算费用写入 `logs`，并聚合到 `stats_daily`
- 日志默认保留 30 天，可由设置项 `log_retention_days` 调整（设为 0 关闭清理）

---

## 可调系统设置（`settings` 表）

| 键 | 默认 | 说明 |
|---|---|---|
| `log_retention_days` | `30` | 请求日志保留天数，`<= 0` 不清理 |

---

## 常见配置问题

| 现象 | 检查项 |
|---|---|
| 管理台登录提示密码不正确 | `.env` 的 `ADMIN_PASSWORD` 是否为空或含多余引号；修改后需重启服务 |
| 启动后 `online` 一直为 `false` | `GZHU_USER` / `GZHU_PASS` 是否正确；服务器能否访问 `chat.gzhu.edu.cn` 与 `newcas.gzhu.edu.cn` |
| 端口被占用 | 修改 `PORT` 或先停止占用进程（`ss -ltnp | grep 9000`） |
| 浏览器能打开但局域网设备打不开 | `HOST=127.0.0.1` 只允许本机访问，请配置反向代理对外或改为监听局域网地址 |
