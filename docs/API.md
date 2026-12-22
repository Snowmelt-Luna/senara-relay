# API 参考

Senara Relay 对外提供 OpenAI 兼容接口、健康检查与 Prometheus 指标；门户与管理台使用 `/api/*`。

**Base URL**：`http(s)://<你的地址>/v1`

**认证方式**（`/v1/*`）：

```http
Authorization: Bearer <你的 API 令牌>
```

---

## 端点总览

| 方法与路径 | 认证 | 说明 |
|---|---|---|
| `GET /v1/models` | Bearer | 列出当前可用模型 |
| `POST /v1/chat/completions` | Bearer | OpenAI 兼容对话，支持 SSE 流式与工具调用 |
| `GET /healthz` | 无 | 健康检查：`ok`、`online`、`uptime_s`、`ts` |
| `GET /metrics` | 无 | Prometheus 文本格式指标 |
| `/api/*` | Cookie / 管理 Bearer Token | 门户与管理台内部接口 |

> `/healthz` 与 `/metrics` 默认无鉴权，请通过反向代理或防火墙限制来源。

---

## GET /v1/models

```bash
curl http://127.0.0.1:9000/v1/models \
  -H "Authorization: Bearer <令牌>"
```

返回 OpenAI `list` 结构，模型来自已启用的上游渠道（默认渠道为 `deepseek-r1`）。

---

## POST /v1/chat/completions

请求体遵循 OpenAI Chat Completions 格式：

| 字段 | 类型 | 说明 |
|---|---|---|
| `model` | string | 模型名（见 `/v1/models`）；令牌若配置了可用模型列表则必须在其中 |
| `messages` | array | 对话消息 `{role, content}` |
| `stream` | boolean | `true` 时以 SSE 逐块返回 `data: {...}` |
| `tools` / `tool_choice` | — | 支持 function calling，工具调用增量在流式响应中解析 |

### 非流式

```bash
curl http://127.0.0.1:9000/v1/chat/completions \
  -H "Authorization: Bearer <令牌>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-r1",
    "messages": [{"role": "user", "content": "你好"}]
  }'
```

### 流式（SSE）

```bash
curl -N http://127.0.0.1:9000/v1/chat/completions \
  -H "Authorization: Bearer <令牌>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-r1",
    "messages": [{"role": "user", "content": "你好"}],
    "stream": true
  }'
```

响应为 `text/event-stream`，每行 `data: <chunk JSON>`，以 `data: [DONE]` 结束。

### 协议兼容

除标准 OpenAI Chat Completions 外，`src/protocols.mjs` 还负责 **Responses** 与 **Claude 风格** 请求的转换，使不同客户端可以共用同一个入口。

### 工具调用

`src/toolcalls.mjs` 负责流式返回中 `tool_calls` 的增量拼接与解析，返回标准 OpenAI 格式。

---

## 客户端接入

| 客户端 | Base URL | API Key | 模型 |
|---|---|---|---|
| Cherry Studio / LobeChat / NextChat / 其他 OpenAI 兼容工具 | `http://<地址>:9000/v1` 或 `https://<域名>/v1` | 门户/管理台发放的令牌 | `deepseek-r1` |

---

## 健康检查

```bash
curl -s http://127.0.0.1:9000/healthz
```

```json
{"ok":true,"online":true,"uptime_s":120,"ts":1797943900}
```

- `online` 表示是否存在 `enabled=1 AND health='online'` 的渠道
- 服务启动约 8 秒后才开始首次巡检，此后每 5 分钟一次

---

## Prometheus 指标

`GET /metrics`，主要指标：

| 指标 | 类型 | 说明 |
|---|---|---|
| `senara_up` | gauge | 服务存活（恒为 1） |
| `senara_uptime_seconds` | gauge | 进程运行秒数 |
| `senara_requests_total` | counter | 已记录请求总数 |
| `senara_tokens_total` | counter | 已记录 Token 总数 |
| `senara_requests_today` | gauge | 今日请求数（本地零点起） |
| `senara_requests_success_today` | gauge | 今日成功请求数 |
| `senara_tokens_today` | gauge | 今日 Token 数 |
| `senara_cost_today` | gauge | 今日估算费用 |
| `senara_active_students_today` | gauge | 今日活跃学生数 |
| `senara_errors_5m` | gauge | 近 5 分钟 5xx 数 |
| `senara_response_cache_entries` | gauge | 响应缓存条目数 |
| `senara_channel_state{channel,type,state}` | gauge | 渠道状态：`online` / `offline` / `unknown` / `cooldown` |
| `senara_channel_latency_ms{channel}` | gauge | 渠道最近延迟 |
| `senara_channel_fail_streak{channel}` | gauge | 渠道连续失败次数 |

---

## 错误响应

`/v1/*` 返回 OpenAI 风格错误对象（`src/http-util.mjs` 的 `openAiError`）：

```json
{"error":{"message":"...","type":"invalid_request_error","code":null}}
```

| HTTP 状态 | 常见含义 |
|---|---|
| 400 | 请求格式错误、模型不允许等 |
| 401 | 令牌无效/禁用/过期，或上游会话失效 |
| 413 | 请求体过大 |
| 429 | 触发 RPM/并发/额度限制，或上游限流 |
| 502 / 5xx | 上游连接失败、CAS 登录失败等 |
