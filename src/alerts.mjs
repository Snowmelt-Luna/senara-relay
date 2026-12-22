import { db, getSetting, getSettingInt, setSetting } from './db.mjs';
import { nowSec } from './env.mjs';

export async function sendAlert(event, message) {
  const url = getSetting('alert_webhook_url', '');
  if (!url) return { ok: false, skipped: true };
  const payload = {
    msgtype: 'text',
    text: { content: `[senara] ${message}` },
    source: 'senara',
    event,
    message,
    ts: nowSec(),
  };
  const ac = new AbortController();
  const tm = setTimeout(() => ac.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ac.signal,
    });
    await res.text().catch(() => {});
    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  } finally {
    clearTimeout(tm);
  }
}

// 每 5 分钟由健康检查触发：错误率超阈值 / 渠道状态变化
export async function checkAlerts() {
  if (!getSetting('alert_webhook_url', '')) return;
  const now = nowSec();
  const threshold = getSettingInt('alert_error_rate', 0);
  const since = now - 600;
  const row = db.prepare(
    "SELECT COUNT(*) AS c, COALESCE(SUM(CASE WHEN status = 200 THEN 1 ELSE 0 END), 0) AS ok FROM logs WHERE ts >= ?"
  ).get(since);
  const total = row ? Number(row.c) : 0;
  const ok = row ? Number(row.ok) : 0;
  const errRate = total >= 5 ? Math.round((1 - ok / total) * 100) : 0;
  if (threshold > 0 && total >= 5 && errRate >= threshold) {
    const last = getSettingInt('alert_last_err', 0);
    if (now - last > 1800) {
      setSetting('alert_last_err', now);
      await sendAlert('error_rate', `近 10 分钟错误率 ${errRate}%（阈值 ${threshold}%），共 ${total} 次请求`);
    }
  }
  const chs = db.prepare('SELECT id, name, health, cooldown_until, fail_streak FROM channels WHERE enabled = 1').all();
  for (const ch of chs) {
    const key = 'alert_ch_state:' + ch.id;
    const prev = getSetting(key, '');
    const state = Number(ch.cooldown_until || 0) > now ? 'cooldown' : ch.health;
    if (state !== prev) {
      setSetting(key, state);
      if ((state === 'cooldown' || state === 'offline') && prev !== '') {
        await sendAlert('channel_' + state, `渠道「${ch.name}」状态变为${state === 'cooldown' ? '冷却' : '离线'}（连续失败 ${ch.fail_streak} 次）`);
      }
    }
  }
}
