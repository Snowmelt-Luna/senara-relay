# 开发与发布

面向想改代码、提 PR 或维护 Release 的开发者。

---

## 项目结构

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
├── docs/                   项目文档（本目录）
├── docs/screenshots/       README 运行截图
├── data/                   运行时数据（已 gitignore）
├── .github/workflows/      CI 与 Release 工作流
├── .env.example            环境变量模板
└── package.json
```

模块职责与数据模型详见[架构设计](ARCHITECTURE.md)。

---

## 开发环境

- Node.js ≥ 22.5（推荐 Node 24；本仓库在 Node 26 上亦通过语法与启动测试）
- 无第三方依赖，无需构建步骤
- 代码风格：原生 ESM（`.mjs`），前后端均无打包器

```bash
node --check server.mjs
node --check src/relay.mjs   # 逐个检查，或见下方 CI 同样的循环
node --disable-warning=ExperimentalWarning server.mjs
```

### 本地调试小技巧

- 改前端（`public/`）无需重启：刷新浏览器即可
- 改后端（`server.mjs` / `src/`）需重启进程
- 数据库默认在 `./data/relay.db`；想从干净状态开始，停止服务后删除 `data/` 目录即可
- 不想污染工作目录，可复制 `server.mjs src upstream public package.json` 到临时目录再启动

---

## 持续集成（CI）

文件：`.github/workflows/ci.yml`

触发：push 到 `main`、任意 Pull Request；同一 ref 新推送会取消旧运行（`concurrency`）。

矩阵：`ubuntu-latest`、`windows-latest`、`macos-15-intel`

每个平台执行：

1. `actions/checkout@v7` + `actions/setup-node@v7`（Node 22）
2. 语法检查：`node --check` 覆盖 `server.mjs`、`src/*.mjs`、`upstream/*.js`、`public/sw.js`
3. 启动冒烟：在临时目录复制源码 → 用测试环境变量启动 `server.mjs` → 轮询 `GET /healthz` 直到 200 且 `"ok":true`

> macOS 作业固定使用 `macos-15-intel`：GitHub 托管 arm64 macOS runner 在容量紧张时容易长时间排队甚至因未被 runner 领取而取消；本项目的 macOS 作业只做语法检查与源码打包，Intel runner 足够且稳定。

---

## 发布流程（Release）

文件：`.github/workflows/release.yml`

触发：推送 `v*` 格式 tag。

流程：

1. 三个平台作业（linux / windows / macos）各自做语法检查
2. 分别打包源码 zip（包含 `server.mjs`、`src/`、`upstream/`、`public/`、`package.json`、`README.md`、`.env.example`；不包含 `.env`、`data/`）
   - Linux / macOS：`zip -qr`
   - Windows：`Compress-Archive`
3. `Publish GitHub Release` 作业汇总三个 zip，生成 `SHA256SUMS.txt`，通过 `softprops/action-gh-release@v3` 创建 Release 并自动生成 release notes

产物命名：

```text
senara-relay-vX.Y.Z-linux.zip
senara-relay-vX.Y.Z-windows.zip
senara-relay-vX.Y.Z-macos.zip
SHA256SUMS.txt
```

### 发一个版本

```bash
# 确保工作区干净、在 main 最新提交上
git tag -a v5.0.1 -m "Senara Relay v5.0.1"
git push origin v5.0.1
```

> 若需要移动已推送的 tag（例如修复工作流后重发），使用 `git tag -f -a <tag> -m ...` 后 `git push -f origin <tag>`；已发布仓库请谨慎操作。

### Action 版本说明

工作流使用最新主版本以兼容 GitHub 的 SHA-256 仓库格式：

| Action | 版本 |
|---|---|
| `actions/checkout` | `v7` |
| `actions/setup-node` | `v7` |
| `actions/upload-artifact` | `v7` |
| `actions/download-artifact` | `v8` |
| `softprops/action-gh-release` | `v3` |

---

## 仓库说明

- 本仓库为 **SHA-256 对象格式**（`git rev-parse --show-toplevel` 后可用 `git rev-parse --show-object-format` 确认），本地 Git 需 ≥ 2.34 才能 `git init --object-format=sha256`
- 换行符由 `.gitattributes` 统一为 LF
- 提交前请确认没有把 `.env`、`data/`、真实学号/令牌/密码带入提交：

```bash
git status --short
git ls-files | grep -E '(^|/)\.env$|(^|/)data/|\.db$' && echo "发现敏感文件！"
```
