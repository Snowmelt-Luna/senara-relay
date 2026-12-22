import crypto from 'node:crypto';
import { db } from './db.mjs';

const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
// 学生门户：滑动过期 —— 闲置 15 分钟即失效，期内任意请求自动续期
const USER_IDLE_TTL_MS = 15 * 60 * 1000;

function cleanMeta(meta) {
  const ip = meta && meta.ip ? String(meta.ip).slice(0, 64) : '';
  const ua = meta && meta.ua ? String(meta.ua).slice(0, 300) : '';
  return { ip, ua };
}

function sidOf(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 16);
}

const touched = new Map();
function touch(table, token) {
  const now = Date.now();
  if (now - (touched.get(table + token) || 0) < 60000) return;
  touched.set(table + token, now);
  try { db.prepare(`UPDATE ${table} SET last_seen_at = ? WHERE token = ?`).run(now, token); } catch {}
}

// ============ 管理员会话（SQLite 持久化 + 内存缓冲） ============
const adminCache = new Map(); // token -> exp

export function createAdminSession(meta = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const exp = now + SESSION_TTL_MS;
  const { ip, ua } = cleanMeta(meta);
  db.prepare('INSERT INTO sessions (token, exp, created_at, last_seen_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?)').run(token, exp, now, now, ip, ua);
  adminCache.set(token, exp);
  try { db.prepare('DELETE FROM sessions WHERE exp < ?').run(now); } catch {}
  return token;
}

export function validateAdminSession(token) {
  if (!token) return false;
  const c = adminCache.get(token);
  if (c && c > Date.now()) { touch('sessions', token); return true; }
  const row = db.prepare('SELECT exp FROM sessions WHERE token = ?').get(token);
  if (!row) return false;
  if (Number(row.exp) < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return false;
  }
  adminCache.set(token, Number(row.exp));
  touch('sessions', token);
  return true;
}

export function destroyAdminSession(token) {
  if (!token) return;
  adminCache.delete(token);
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

export function destroyOtherAdminSessions(currentToken) {
  const rows = db.prepare('SELECT token FROM sessions').all();
  for (const r of rows) {
    if (r.token === currentToken) continue;
    adminCache.delete(r.token);
    db.prepare('DELETE FROM sessions WHERE token = ?').run(r.token);
  }
}

export function listAdminSessions(currentToken = '') {
  const now = Date.now();
  const rows = db.prepare('SELECT token, exp, created_at, last_seen_at, ip, ua FROM sessions ORDER BY COALESCE(last_seen_at, created_at, 0) DESC').all();
  return rows.filter((r) => Number(r.exp) >= now).map((r) => ({
    sid: sidOf(r.token),
    current: r.token === currentToken,
    created_at: r.created_at ? Math.floor(r.created_at / 1000) : null,
    last_seen_at: r.last_seen_at ? Math.floor(r.last_seen_at / 1000) : null,
    expires_at: Math.floor(Number(r.exp) / 1000),
    ip: r.ip || '', ua: r.ua || '',
  }));
}

export function revokeAdminSessionBySid(sid) {
  const rows = db.prepare('SELECT token FROM sessions').all();
  for (const r of rows) {
    if (sidOf(r.token) === String(sid)) {
      adminCache.delete(r.token);
      db.prepare('DELETE FROM sessions WHERE token = ?').run(r.token);
      return true;
    }
  }
  return false;
}

// ============ 学生会话（SQLite，15 分钟滑动过期） ============
export function createUserSession(userId, meta = {}) {
  const token = 'u_' + crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const { ip, ua } = cleanMeta(meta);
  db.prepare('INSERT INTO user_sessions (token, user_id, exp, created_at, ip, ua, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(token, userId, now + USER_IDLE_TTL_MS, now, ip, ua, now);
  try { db.prepare('DELETE FROM user_sessions WHERE exp < ?').run(now); } catch {}
  return { token, exp: now + USER_IDLE_TTL_MS };
}

export function validateUserSession(token) {
  if (!token) return null;
  const row = db.prepare('SELECT user_id, exp FROM user_sessions WHERE token = ?').get(token);
  if (!row) return null;
  const now = Date.now();
  if (Number(row.exp) < now) {
    db.prepare('DELETE FROM user_sessions WHERE token = ?').run(token);
    return null;
  }
  // 滑动续期：有效期推到 now + 15min；仅当延长超过 1s 才写库，避免高频请求写放大
  const newExp = now + USER_IDLE_TTL_MS;
  if (newExp - Number(row.exp) > 1000) {
    try { db.prepare('UPDATE user_sessions SET exp = ?, last_seen_at = ? WHERE token = ?').run(newExp, now, token); } catch {}
  }
  return { userId: Number(row.user_id), exp: newExp };
}

export function destroyUserSession(token) {
  if (token) db.prepare('DELETE FROM user_sessions WHERE token = ?').run(token);
}

export function destroyUserSessionsByUser(userId) {
  db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
}

export function listUserSessions() {
  const now = Date.now();
  const rows = db.prepare(
    `SELECT s.token, s.user_id, s.exp, s.created_at, s.last_seen_at, s.ip, s.ua, u.student_id
     FROM user_sessions s LEFT JOIN users u ON u.id = s.user_id
     ORDER BY COALESCE(s.last_seen_at, s.created_at, 0) DESC`
  ).all();
  return rows.filter((r) => Number(r.exp) >= now).map((r) => ({
    sid: sidOf(r.token),
    user_id: r.user_id,
    student_id: r.student_id || '(已删除)',
    created_at: r.created_at ? Math.floor(r.created_at / 1000) : null,
    last_seen_at: r.last_seen_at ? Math.floor(r.last_seen_at / 1000) : null,
    expires_at: Math.floor(Number(r.exp) / 1000),
    ip: r.ip || '', ua: r.ua || '',
  }));
}

export function revokeUserSessionBySid(sid) {
  const rows = db.prepare('SELECT token FROM user_sessions').all();
  for (const r of rows) {
    if (sidOf(r.token) === String(sid)) {
      db.prepare('DELETE FROM user_sessions WHERE token = ?').run(r.token);
      return true;
    }
  }
  return false;
}

// ============ 登录限速（内存，按 key） ============
const attempts = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILS = 8;

export function loginAllowed(key) {
  const rec = attempts.get(key);
  if (!rec) return true;
  if (Date.now() > rec.resetAt) {
    attempts.delete(key);
    return true;
  }
  return rec.fails < MAX_FAILS;
}

export function recordLoginFail(key) {
  const rec = attempts.get(key);
  if (!rec || Date.now() > rec.resetAt) {
    attempts.set(key, { fails: 1, resetAt: Date.now() + WINDOW_MS });
  } else {
    rec.fails++;
  }
}

export function clearLoginFails(key) {
  attempts.delete(key);
}

// 兼容旧接口名（管理员）
export const createSession = createAdminSession;
export const validateSession = validateAdminSession;
export const destroySession = destroyAdminSession;
