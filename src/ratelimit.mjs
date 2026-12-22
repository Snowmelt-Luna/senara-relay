// ============================================================
// 令牌限额与并发控制（内存滑动窗口 + SQLite 周期额度）
// - 每个令牌可设置：rpm_limit（每分钟请求数，0 不限）、quota_tokens（Token 额度，0 不限）
//   quota_period：total（累计，默认）/ daily（每日 0 点重置）/ monthly（每月 1 日重置）
//   expires_at（过期时间戳，NULL 不过期）
//   allowed_models / allowed_ips（在 relay.mjs 入站处校验）
//   max_concurrency（单令牌同时进行的请求上限，0 用账号默认值）
// - 每个学生同时在飞的对话请求上限 2（门户/API 共用），管理员默认 6
// ============================================================
import { db } from './db.mjs';

const rpmHits = new Map(); // tokenId -> number[] (ms timestamps)
const inflightByUser = new Map(); // userId -> count
const inflightByToken = new Map(); // tokenId -> count
const MAX_INFLIGHT_PER_USER = 2;
const MAX_INFLIGHT_ADMIN = 6;
const inflightAdmin = { count: 0 };

function pruneHits(id, now) {
  const arr = rpmHits.get(id);
  if (!arr) return [];
  const cutoff = now - 60000;
  while (arr.length && arr[0] < cutoff) arr.shift();
  return arr;
}

// 当前周期起点（秒）；total 返回 0
export function periodStart(period, nowMs = Date.now()) {
  const d = new Date(nowMs);
  if (period === 'daily') return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000);
  if (period === 'monthly') return Math.floor(new Date(d.getFullYear(), d.getMonth(), 1).getTime() / 1000);
  return 0;
}

// 该令牌当前额度周期已用 token 数
export function periodUsage(token) {
  if (!token) return 0;
  const period = token.quota_period || 'total';
  if (period === 'total') return Number(token.total_tokens || 0);
  const start = periodStart(period);
  try {
    const r = db.prepare('SELECT COALESCE(SUM(total_tokens), 0) AS s FROM logs WHERE token_id = ? AND ts >= ?').get(token.id, start);
    return Number(r && r.s ? r.s : 0);
  } catch {
    return Number(token.total_tokens || 0);
  }
}

const PERIOD_LABEL = { total: '累计', daily: '每日', monthly: '每月' };

export function checkTokenLimits(token) {
  if (!token) return { ok: true };
  const now = Date.now();
  if (token.expires_at && Number(token.expires_at) * 1000 < now) {
    return { ok: false, status: 401, code: 'token_expired', message: 'API key 已过期' };
  }
  const quota = Number(token.quota_tokens || 0);
  if (quota > 0) {
    const used = periodUsage(token);
    if (used >= quota) {
      const period = token.quota_period || 'total';
      const suffix = period === 'total' ? '' : `（${PERIOD_LABEL[period] || period}额度）`;
      return { ok: false, status: 429, code: 'quota_exceeded', message: `该令牌的 token 额度已用尽${suffix}` };
    }
  }
  const rpm = Number(token.rpm_limit || 0);
  if (rpm > 0) {
    const arr = pruneHits(token.id, now);
    if (arr.length >= rpm) {
      return { ok: false, status: 429, code: 'rate_limit_exceeded', message: `请求过于频繁（上限 ${rpm} 次/分钟）` };
    }
  }
  return { ok: true };
}

export function recordTokenHit(tokenId) {
  if (!tokenId) return;
  const now = Date.now();
  const arr = pruneHits(tokenId, now);
  arr.push(now);
  rpmHits.set(tokenId, arr);
}

// 返回 { ok: true } 或 { ok: false, code, message }
export function acquireInflight(actor, token) {
  if (token) {
    const maxToken = Number(token.max_concurrency || 0);
    if (maxToken > 0) {
      const curT = inflightByToken.get(token.id) || 0;
      if (curT >= maxToken) return { ok: false, code: 'too_many_concurrent_requests', message: `该令牌同时进行的请求已达上限（${maxToken}）` };
      inflightByToken.set(token.id, curT + 1);
    } else {
      inflightByToken.set(token.id, (inflightByToken.get(token.id) || 0) + 1);
    }
  }
  if (actor && actor.student_id) {
    const cur = inflightByUser.get(actor.id) || 0;
    if (cur >= MAX_INFLIGHT_PER_USER) {
      if (token) releaseTokenInflight(token.id);
      return { ok: false, code: 'too_many_concurrent_requests', message: '该账号同时进行的请求过多，请稍后再试' };
    }
    inflightByUser.set(actor.id, cur + 1);
    return { ok: true };
  }
  if (inflightAdmin.count >= MAX_INFLIGHT_ADMIN) {
    if (token) releaseTokenInflight(token.id);
    return { ok: false, code: 'too_many_concurrent_requests', message: '同时进行的请求过多，请稍后再试' };
  }
  inflightAdmin.count++;
  return { ok: true };
}

function releaseTokenInflight(tokenId) {
  if (!tokenId) return;
  const cur = inflightByToken.get(tokenId) || 0;
  if (cur <= 1) inflightByToken.delete(tokenId);
  else inflightByToken.set(tokenId, cur - 1);
}

export function releaseInflight(actor, token) {
  if (token) releaseTokenInflight(token.id);
  if (actor && actor.student_id) {
    const cur = inflightByUser.get(actor.id) || 0;
    if (cur <= 1) inflightByUser.delete(actor.id);
    else inflightByUser.set(actor.id, cur - 1);
  } else if (inflightAdmin.count > 0) {
    inflightAdmin.count--;
  }
}

export function inflightStats() {
  return { admin: inflightAdmin.count, users: Object.fromEntries(inflightByUser), tokens: Object.fromEntries(inflightByToken) };
}
