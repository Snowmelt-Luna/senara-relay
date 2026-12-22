# 快速开始

两种方式任选：**在线体验**（零安装）或 **本地运行**（60 秒）。

---

## 方式一：在线体验（推荐先试）

> 在线实例已部署运行，浏览器打开即用。

1. 打开 <https://api.senara-lura.duckdns.org/>
2. 使用**广州大学统一身份认证**（学号 + 密码）登录
3. 进入学生门户 `/portal`，创建一个 API 令牌并复制
4. 把下面三项填进任意 OpenAI 兼容客户端即可开始对话

| 配置项 | 填写内容 |
|---|---|
| Base URL | `https://api.senara-lura.duckdns.org/v1` |
| API Key | 你刚刚复制的令牌 |
| 模型 | `deepseek-r1` |

用 `curl` 快速验证：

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

> 说明：在线实例由项目作者自建维护，仅面向广州大学师生，请合理使用，勿分享账号与令牌。需要给课题组/班级独立使用，请按下方方式自行部署。

---

## 方式二：本地 60 秒体验

**环境要求**：Node.js **≥ 22.5**（需要内置 `node:sqlite`，推荐 Node 24）。零第三方依赖，无需 `npm install`。

```bash
git clone https://github.com/Snowmelt-Luna/senara-relay.git
cd senara-relay

cp .env.example .env
# 编辑 .env，至少填写：
#   ADMIN_PASSWORD      管理台登录密码
#   GZHU_USER           你的学号（用于初始化默认上游渠道）
#   GZHU_PASS           统一身份认证密码
#   TOKEN_ENC_SECRET    强随机串：openssl rand -hex 32

node --disable-warning=ExperimentalWarning server.mjs
# 或 npm start
```

启动成功：

```text
[senara] listening on http://127.0.0.1:9000
```

首次启动会在 `./data/relay.db` 自动建库建表，并用 `.env` 里的 `GZHU_USER` / `GZHU_PASS` 创建默认渠道「广大 DeepSeek-R1」。

---

## 首次配置向导

### 1. 登录管理台

打开 <http://127.0.0.1:9000/login>，点击底部「管理员入口 →」，输入 `.env` 中的 `ADMIN_PASSWORD`。管理台地址为 `/app`。

### 2. 确认渠道在线

- 服务启动后约 **8 秒** 进行首次渠道健康巡检，之后每 **5 分钟** 一次
- 访问 `http://127.0.0.1:9000/healthz`，看到 `"online": true` 即上游可用：

```json
{"ok":true,"online":true,"uptime_s":30,"ts":1797943900}
```

- 若长时间为 `false`，检查 `GZHU_USER` / `GZHU_PASS`、服务器能否访问 `chat.gzhu.edu.cn` / `newcas.gzhu.edu.cn`

### 3. 发放令牌

在管理台「令牌」页创建令牌：

- 可设置 **Token 额度**、**RPM 限流**、**最大并发**、**可用模型**、**IP 白名单**、**到期时间**
- 创建后的明文密钥只显示一次，请立即复制保存

### 4. 接入客户端

以 Cherry Studio / LobeChat / NextChat 等为例：

| 配置项 | 本地运行填写 |
|---|---|
| API 地址 / Base URL | `http://127.0.0.1:9000/v1` |
| API Key | 第 3 步创建的令牌 |
| 模型 | 用 `GET /v1/models` 返回的模型名（默认 `deepseek-r1`） |

---

## 调用示例

### curl

```bash
# 查看模型
curl http://127.0.0.1:9000/v1/models \
  -H "Authorization: Bearer <你的令牌>"

# 流式对话
curl http://127.0.0.1:9000/v1/chat/completions \
  -H "Authorization: Bearer <你的令牌>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-r1",
    "messages": [{"role": "user", "content": "你好"}],
    "stream": true
  }'
```

### Python（openai SDK）

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:9000/v1",
    api_key="<你的令牌>",
)

resp = client.chat.completions.create(
    model="deepseek-r1",
    messages=[{"role": "user", "content": "用三句话解释什么是 API 中转站"}],
)
print(resp.choices[0].message.content)
```

### Node.js（openai SDK）

```js
import OpenAI from 'openai';

const client = new OpenAI({
  baseURL: 'http://127.0.0.1:9000/v1',
  apiKey: '<你的令牌>',
});

const resp = await client.chat.completions.create({
  model: 'deepseek-r1',
  messages: [{ role: 'user', content: '用三句话解释什么是 API 中转站' }],
});
console.log(resp.choices[0].message.content);
```

---

## 下一步

- 部署到服务器给多人使用 → [部署指南](DEPLOY.md)
- 调整环境变量与渠道 → [配置参考](CONFIGURATION.md)
- 全部接口与错误码 → [API 参考](API.md)
- 启动报错 / 401 / 流式异常 → [运维与排障](OPERATIONS.md)
