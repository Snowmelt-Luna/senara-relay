# 运维与排障

---

## 排障手册

| 症状 | 常见原因 | 处理 |
|---|---|---|
| `/healthz` 返回 `"online": false` | 上游渠道未通过健康检查 / CAS 登录失败 | 检查 `.env` 的 `GZHU_USER` / `GZHU_PASS`；`journalctl -u senara-relay -f` 看日志；等待下一轮 5 分钟巡检或重启服务 |
| 客户端返回 401 | 令牌错误、已禁用/过期，或上游会话失效 | 在门户确认令牌状态；上游会话失效可在管理台开启自动重登或重新登录 |
| 对话一次性蹦出全文 | Nginx/Caddy 缓冲了 SSE | Nginx：`proxy_buffering off;`；Caddy：`flush_interval -1` |
| 502 / 连接被拒绝 | Node 未启动或监听地址不是 `127.0.0.1` | `systemctl status senara-relay`；核对 `HOST`/`PORT`，`ss -ltnp \| grep 9000` |
| 首次启动报 `no such column: user_id` | 使用旧版源码在全新数据库启动（本仓库已修复） | 升级到最新代码，或删除空库后重启 |
| 费用估算不准 | `model_prices` 未配置或单价不对 | 在管理台配置模型单价后按 Token 估算 |
| 修改 `.env` 不生效 | 进程未重启 | 改完 `.env` 执行 `systemctl restart senara-relay` |
| 管理台打不开 / 密码错误 | `ADMIN_PASSWORD` 为空或含多余引号 | 检查 `.env`，修改后重启 |

---

## 日志

```bash
# systemd 部署
journalctl -u senara-relay -f
journalctl -u senara-relay --since "1 hour ago"

# 前台运行
node --disable-warning=ExperimentalWarning server.mjs
```

- 启动日志：`[senara] listening on http://<HOST>:<PORT>`
- 5xx 会打印 `[error] <method> <url> <stack>`；巡检/告警异常打印 `[health]` / `[alerts]`
- 请求明细写入数据库 `logs` 表（管理台「日志」可查），默认保留 30 天

### 日志保留

- 默认保留 **30 天**（设置项 `log_retention_days`，`<= 0` 关闭清理）
- 服务启动后及定期执行清理

---

## 监控指标

```bash
curl -s http://127.0.0.1:9000/metrics
```

| 指标 | 用途 |
|---|---|
| `senara_up` / `senara_uptime_seconds` | 存活与运行时长 |
| `senara_requests_today` / `senara_requests_success_today` | 今日请求量与成功率 |
| `senara_tokens_today` / `senara_cost_today` | 今日 Token 与估算费用 |
| `senara_active_students_today` | 今日活跃学生数 |
| `senara_errors_5m` | 近 5 分钟 5xx 错误数（可做告警） |
| `senara_response_cache_entries` | 响应缓存条目数 |
| `senara_channel_state{channel,type,state}` | 渠道状态（online / offline / unknown / cooldown） |
| `senara_channel_latency_ms{channel}` | 渠道延迟 |
| `senara_channel_fail_streak{channel}` | 渠道连续失败次数 |

可直接接入 Prometheus + Grafana。

---

## 备份与恢复

`data/relay.db`（WAL 模式）即全部状态。

### 备份

```bash
sudo sqlite3 /opt/senara-relay/data/relay.db "PRAGMA wal_checkpoint(TRUNCATE);"
sudo mkdir -p /var/backups/senara
sudo cp /opt/senara-relay/data/relay.db /var/backups/senara/relay-$(date +%F).db
```

或者停服后连同 `relay.db-wal` / `relay.db-shm` 一起复制。

### 恢复

```bash
sudo systemctl stop senara-relay
sudo cp /var/backups/senara/relay-YYYY-MM-DD.db /opt/senara-relay/data/relay.db
sudo rm -f /opt/senara-relay/data/relay.db-wal /opt/senara-relay/data/relay.db-shm
sudo chown root:root /opt/senara-relay/data/relay.db
sudo systemctl start senara-relay
curl -s http://127.0.0.1:9000/healthz
```

---

## 升级与回滚

```bash
cd /opt/senara-relay
sudo git pull          # 或解压新 Release 覆盖代码，保留 .env 与 data/
sudo systemctl restart senara-relay
curl -s http://127.0.0.1:9000/healthz
```

- 数据库结构通过 `ensureColumn` 增量迁移，不删旧数据
- 回滚：切回旧版本代码/Release 后重启；若迁移新增过列不影响旧代码读取

---

## 常用维护命令

```bash
systemctl status senara-relay
systemctl restart senara-relay
systemctl stop senara-relay
ss -ltnp | grep 9000
ls -lh /opt/senara-relay/data/
sudo -u root sqlite3 /opt/senara-relay/data/relay.db "SELECT COUNT(*) FROM logs;"
```

---

## 健康巡检节奏

- 启动后约 8 秒首次巡检
- 之后每 5 分钟执行一次渠道测试与告警检查
- 渠道失败累计会触发冷却（`cooldown_until`），调度自动跳过；恢复后重新纳入调度
