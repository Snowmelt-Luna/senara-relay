import crypto from 'node:crypto';
import { db, splitModels, getSetting, getSettingInt, setSetting } from './db.mjs';
import { env, nowSec } from './env.mjs';
import { sendJson, readBody, parseCookies, clientIp, isHttps, sha256Hex, timingSafeEqualStr, hashPassword, verifyPassword, normalizeIpList } from './http-util.mjs';
import {
  createAdminSession, validateAdminSession, destroyAdminSession,
  createUserSession, validateUserSession, destroyUserSession, destroyUserSessionsByUser,
  loginAllowed, recordLoginFail, clearLoginFails,
  listAdminSessions, revokeAdminSessionBySid, destroyOtherAdminSessions,
  listUserSessions, revokeUserSessionBySid,
} from './sessions.mjs';
import { handleChat, testChannelById, getChannelRaw, modelCatalog } from './relay.mjs';
import { casLoginForUser, gzhuProbe } from './upstream.mjs';
import { parseChannelConfig } from './db.mjs';
import { encryptTokenKey, decryptTokenKey, encryptSecret } from './token-crypto.mjs';
import { periodUsage } from './ratelimit.mjs';
import { audit, auditPublic } from './audit.mjs';
import { listPrices, setPrice, deletePrice, getPrice, calcCost } from './billing.mjs';
import { sendAlert } from './alerts.mjs';

const STARTED_AT = Date.now();
const MAX_TOKENS_PER_USER = 10;
const MAX_PERSONAS_PER_USER = 12;

function badRequest(msg) {
  const e = new Error(msg);
  e.status = 400;
  e.expose = true;
  return e;
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function sendCsv(res, filename, rows) {
  const cols = ['id', 'ts', 'request_id', 'token_name', 'channel_name', 'model', 'stream', 'status', 'prompt_tokens', 'completion_tokens', 'total_tokens', 'latency_ms', 'ttft_ms', 'client_ip', 'error', 'source', 'persona', 'tool_calls', 'cost_est', 'cache_hit', 'user_id'];
  const lines = [cols.join(',')];
  for (const r of rows) {
    const o = logPublic(r);
    lines.push(cols.map((c) => csvCell(c === 'ts' ? new Date(o.ts * 1000).toISOString() : (typeof o[c] === 'boolean' ? (o[c] ? 1 : 0) : o[c]))).join(','));
  }
  const body = '\ufeff' + lines.join('\r\n');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function uptimeSec() {
  return Math.floor((Date.now() - STARTED_AT) / 1000);
}

// ---------- 管理员密码（可改，存在 settings；初始值来自 .env） ----------
function adminHashKey() { return 'admin:password_hash'; }
function adminPasswordOk(pw) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(adminHashKey());
    if (row && row.value) return verifyPassword(pw, row.value);
  } catch {}
  const expected = env.ADMIN_PASSWORD || '';
  if (!expected) return false;
  return timingSafeEqualStr(String(pw), expected);
}

function adminCookie(req, sid, clear = false) {
  return `senara_sid=${clear ? '' : sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : 7 * 86400}${isHttps(req) ? '; Secure' : ''}`;
}
function userCookie(req, sid, clear = false) {
  return `senara_user=${clear ? '' : sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : 7 * 86400}${isHttps(req) ? '; Secure' : ''}`;
}

export function logPublic(r) {
  return {
    id: r.id, ts: r.ts, request_id: r.request_id || null, token_id: r.token_id, token_name: r.token_name,
    user_id: r.user_id || null,
    channel_id: r.channel_id, channel_name: r.channel_name, model: r.model,
    stream: !!r.stream, status: r.status,
    prompt_tokens: r.prompt_tokens, completion_tokens: r.completion_tokens, total_tokens: r.total_tokens,
    latency_ms: r.latency_ms, ttft_ms: r.ttft_ms, client_ip: r.client_ip, error: r.error, source: r.source,
    persona: r.persona || null, tool_calls: r.tool_calls || 0,
    cost_est: Number(r.cost_est || 0), cache_hit: !!r.cache_hit,
  };
}

export function channelPublic(r) {
  let cfg = {};
  try { cfg = JSON.parse(r.config || '{}'); } catch {}
  let successRate = null;
  let recentRequests = 0;
  try {
    const s = db.prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(CASE WHEN status = 200 THEN 1 ELSE 0 END), 0) AS ok
       FROM (SELECT status FROM logs WHERE channel_id = ? ORDER BY id DESC LIMIT 50)`
    ).get(r.id);
    if (s && s.c) { recentRequests = s.c; successRate = Math.round((Number(s.ok || 0) / s.c) * 100); }
  } catch {}
  const now = nowSec();
  const cdUntil = Number(r.cooldown_until || 0);
  return {
    id: r.id, name: r.name, type: r.type,
    models: splitModels(r.models), priority: r.priority, weight: r.weight,
    enabled: !!r.enabled, health: r.health, latency_ms: r.last_latency_ms,
    checked_at: r.last_checked_at, last_error: r.last_error, created_at: r.created_at,
    fail_streak: Number(r.fail_streak || 0),
    cooldown_until: cdUntil || 0,
    cooldown_active: cdUntil > now,
    cooldown_sec_left: cdUntil > now ? cdUntil - now : 0,
    success_rate: successRate,
    recent_requests: recentRequests,
    config: {
      base_url: cfg.base_url || '', cas_base: cfg.cas_base || '', app: cfg.app || '',
      username: cfg.username || '', model_map: cfg.model_map || {},
      param_overrides: cfg.param_overrides || {},
      context_length: Number(cfg.context_length) > 0 ? Math.floor(Number(cfg.context_length)) : 65536,
      has_password: !!cfg.password, has_api_key: !!cfg.api_key,
      api_key_hint: cfg.api_key ? '••••' + String(cfg.api_key).slice(-4) : '',
      account_count: Array.isArray(cfg.accounts) ? cfg.accounts.length : 0,
    },
  };
}

function adminTokenPublic(r) {
  return {
    id: r.id, name: r.name, prefix: r.key_prefix, last4: r.key_last4,
    enabled: !!r.enabled, created_at: r.created_at, last_used_at: r.last_used_at,
    total_requests: r.total_requests || 0, copyable: !!r.key_enc,
  };
}

function annPublic(r) {
  return {
    id: r.id, title: r.title, content: r.content || '', level: r.level || 'info',
    active: !!r.active, expires_at: r.expires_at || null,
    expired: !!(r.expires_at && Number(r.expires_at) * 1000 < Date.now()),
    created_at: r.created_at, updated_at: r.updated_at,
  };
}

export function tokenPublic(r) {
  let owner = null;
  if (r.user_id) {
    const u = db.prepare('SELECT student_id FROM users WHERE id = ?').get(r.user_id);
    owner = u ? u.student_id : null;
  }
  const quota = Number(r.quota_tokens || 0);
  const quotaUsed = quota > 0 ? periodUsage(r) : Number(r.total_tokens || 0);
  const period = r.quota_period || 'total';
  return {
    id: r.id, name: r.name, prefix: r.key_prefix, last4: r.key_last4,
    enabled: !!r.enabled, created_at: r.created_at, last_used_at: r.last_used_at,
    last_ip: r.last_ip, total_requests: r.total_requests, total_tokens: r.total_tokens,
    quota_tokens: quota, rpm_limit: r.rpm_limit || 0,
    quota_period: period,
    quota_used: quotaUsed,
    quota_used_pct: quota ? Math.min(100, Math.round((quotaUsed / quota) * 100)) : null,
    max_concurrency: Number(r.max_concurrency || 0),
    allowed_models: splitModels(r.allowed_models || ''),
    allowed_ips: String(r.allowed_ips || ''),
    expires_at: r.expires_at || null,
    expired: !!(r.expires_at && Number(r.expires_at) * 1000 < Date.now()),
    user_id: r.user_id || null, owner,
    copyable: !!r.key_enc,
  };
}

function parseTokenLimits(body) {
  const out = {};
  if (body.quota_tokens !== undefined) out.quota_tokens = clampInt(body.quota_tokens, 0, 0, 1000000000);
  if (body.rpm_limit !== undefined) out.rpm_limit = clampInt(body.rpm_limit, 0, 0, 10000);
  if (body.max_concurrency !== undefined) out.max_concurrency = clampInt(body.max_concurrency, 0, 0, 50);
  if (body.quota_period !== undefined) {
    const v = String(body.quota_period || 'total');
    out.quota_period = ['total', 'daily', 'monthly'].includes(v) ? v : 'total';
  }
  if (body.allowed_models !== undefined) out.allowed_models = normalizeModelsInput(body.allowed_models);
  if (body.allowed_ips !== undefined) out.allowed_ips = normalizeIpList(body.allowed_ips);
  if (body.expires_at !== undefined) {
    const v = body.expires_at;
    if (v === null || v === '' || v === 0) out.expires_at = null;
    else {
      const n = Number(v);
      out.expires_at = Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
    }
  }
  return out;
}

function userPublic(r) {
  return {
    id: r.id, student_id: r.student_id, enabled: !!r.enabled,
    cas_online: !!r.cas_online, cas_updated_at: r.cas_updated_at,
    created_at: r.created_at, last_login_at: r.last_login_at,
    total_requests: r.total_requests, total_tokens: r.total_tokens,
    token_count: db.prepare('SELECT COUNT(*) AS c FROM tokens WHERE user_id = ?').get(r.id).c,
  };
}

// ---------- 学生会话（对话历史） ----------
const MAX_CONVERSATIONS_PER_USER = 60;

function convSummary(r) {
  let msgs = [];
  try { msgs = JSON.parse(r.messages || '[]'); } catch {}
  const last = msgs.length ? msgs[msgs.length - 1] : null;
  return {
    id: r.id, title: r.title, model: r.model || '', persona_id: r.persona_id || null,
    message_count: msgs.length, created_at: r.created_at, updated_at: r.updated_at,
    pinned: Number(r.pinned || 0) ? 1 : 0,
    preview: last ? String(last.content || '').replace(/\s+/g, ' ').slice(0, 70) : '',
  };
}

function convFull(r) {
  let msgs = [];
  try { msgs = JSON.parse(r.messages || '[]'); } catch {}
  return {
    id: r.id, title: r.title, model: r.model || '', persona_id: r.persona_id || null,
    messages: Array.isArray(msgs) ? msgs : [], pinned: Number(r.pinned || 0) ? 1 : 0,
    created_at: r.created_at, updated_at: r.updated_at,
  };
}

function autoTitle(messages) {
  const first = (messages || []).find((m) => m && m.role === 'user' && m.content);
  if (!first) return '新对话';
  return String(first.content).replace(/\s+/g, ' ').trim().slice(0, 28) || '新对话';
}

function prefKey(userId) { return 'pref:' + userId; }
function getUserPrefs(userId) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(prefKey(userId));
    if (!row) return {};
    const j = JSON.parse(row.value || '{}');
    return j && typeof j === 'object' ? j : {};
  } catch { return {}; }
}
function setUserPrefs(userId, patch) {
  const cur = getUserPrefs(userId);
  const next = Object.assign({}, cur);
  for (const k of ['model', 'persona_id', 'temperature', 'max_tokens', 'system']) {
    if (patch && patch[k] !== undefined) next[k] = patch[k];
  }
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(prefKey(userId), JSON.stringify(next));
  return next;
}

// ---------- 个人提示词预设 ----------
const MAX_PRESETS_PER_USER = 20;
function presetsKey(userId) { return 'presets:' + userId; }
function getUserPresets(userId) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(presetsKey(userId));
    const arr = row ? JSON.parse(row.value || '[]') : [];
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function saveUserPresets(userId, arr) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(presetsKey(userId), JSON.stringify(arr));
}
function addUserPreset(userId, body) {
  const name = String(body.name || '').trim().slice(0, 40);
  const content = String(body.content || '').trim().slice(0, 4000);
  if (!name || !content) throw badRequest('请填写预设名称与内容');
  const arr = getUserPresets(userId);
  if (arr.length >= MAX_PRESETS_PER_USER) throw badRequest(`最多保存 ${MAX_PRESETS_PER_USER} 个预设`);
  const item = { id: Date.now(), name, content, created_at: nowSec() };
  arr.unshift(item);
  saveUserPresets(userId, arr);
  return item;
}
function delUserPreset(userId, id) {
  const arr = getUserPresets(userId);
  const next = arr.filter((x) => Number(x.id) !== Number(id));
  if (next.length === arr.length) return false;
  saveUserPresets(userId, next);
  return true;
}

function personaPublic(r) {
  return { id: r.id, user_id: r.user_id, name: r.name, tagline: r.tagline || '', prompt: r.prompt || '', created_at: r.created_at, preset: r.user_id === 0 };
}

function normalizeModelsInput(input) {
  if (Array.isArray(input)) return input.map((s) => String(s).trim()).filter(Boolean).join(',');
  return String(input || '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean).join(',');
}

function clampInt(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function sanitizeModelMap(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(input)) {
    if (n >= 50) break;
    const key = String(k || '').trim().slice(0, 100);
    const val = String(v == null ? '' : v).trim().slice(0, 100);
    if (!key || !val) continue;
    out[key] = val;
    n++;
  }
  return out;
}

function sanitizeParamOverrides(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out = {};
  if (input.max_tokens_cap !== undefined && input.max_tokens_cap !== '' && input.max_tokens_cap !== null) {
    const v = clampInt(input.max_tokens_cap, 0, 0, 200000);
    if (v > 0) out.max_tokens_cap = v;
  }
  if (input.temperature !== undefined && input.temperature !== '' && input.temperature !== null) {
    const v = Number(input.temperature);
    if (Number.isFinite(v)) out.temperature = Math.min(2, Math.max(0, Math.round(v * 100) / 100));
  }
  if (input.system_append !== undefined) {
    const s = String(input.system_append || '').trim().slice(0, 2000);
    if (s) out.system_append = s;
  }
  return out;
}

function sanitizeAccounts(input) {
  let raw = input;
  if (typeof raw === 'string') {
    raw = raw.split(/\r?\n/).map((line) => {
      const t = line.trim();
      if (!t) return null;
      const [key, w] = t.split('|');
      return { key: key.trim(), weight: Number(w) || 1 };
    }).filter(Boolean);
  }
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const a of raw) {
    if (out.length >= 20) break;
    if (!a) continue;
    if (typeof a === 'string') {
      const k = a.trim();
      if (k) out.push({ key: k.slice(0, 300), weight: 1, enabled: true });
      continue;
    }
    const key = String(a.key || '').trim().slice(0, 300);
    if (!key) continue;
    out.push({ key, weight: clampInt(a.weight, 1, 1, 100), enabled: a.enabled !== false });
  }
  return out;
}

function buildChannelConfig(type, input, prev) {
  const cfg = Object.assign({}, prev || {});
  if (input.model_map !== undefined) {
    const mm = sanitizeModelMap(input.model_map);
    if (Object.keys(mm).length) cfg.model_map = mm;
    else delete cfg.model_map;
  }
  if (input.param_overrides !== undefined) {
    const po = sanitizeParamOverrides(input.param_overrides);
    if (Object.keys(po).length) cfg.param_overrides = po;
    else delete cfg.param_overrides;
  }
  if (input.accounts !== undefined) {
    const accs = sanitizeAccounts(input.accounts);
    if (accs.length) cfg.accounts = accs;
    else delete cfg.accounts;
  }
  if (type === 'gzhu-dify') {
    if (input.base_url !== undefined) cfg.base_url = String(input.base_url || '').trim().replace(/\/+$/, '') || 'https://chat.gzhu.edu.cn';
    if (input.cas_base !== undefined) cfg.cas_base = String(input.cas_base || '').trim().replace(/\/+$/, '') || 'https://newcas.gzhu.edu.cn';
    if (input.app !== undefined) cfg.app = String(input.app || '').trim() || 'deepseek';
    if (input.username !== undefined) cfg.username = String(input.username || '').trim();
    if (typeof input.password === 'string' && input.password !== '') cfg.password = input.password;
    delete cfg.api_key; delete cfg.accounts;
  } else if (type === 'openai-compat') {
    if (input.base_url !== undefined) cfg.base_url = String(input.base_url || '').trim().replace(/\/+$/, '');
    if (typeof input.api_key === 'string' && input.api_key !== '') cfg.api_key = input.api_key;
    delete cfg.cas_base; delete cfg.username; delete cfg.password; delete cfg.app;
  } else {
    throw badRequest('不支持的渠道类型');
  }
  return cfg;
}

function validateChannelPayload(out) {
  if (!out.name) throw badRequest('渠道名称不能为空');
  if (!out.models) throw badRequest('至少填一个模型名');
  if (!['gzhu-dify', 'openai-compat'].includes(out.type)) throw badRequest('不支持的渠道类型');
  if (!out.cfg.base_url) throw badRequest('base_url 不能为空');
  if (out.type === 'gzhu-dify' && (!out.cfg.username || !out.cfg.password)) throw badRequest('gzhu-dify 渠道需要学号与密码');
}

export function createChannel(input) {
  const type = String(input.type || 'gzhu-dify');
  const cfg = buildChannelConfig(type, input, {});
  const out = {
    name: String(input.name || '').trim(), type,
    models: normalizeModelsInput(input.models),
    priority: clampInt(input.priority, 0, -1000, 1000),
    weight: clampInt(input.weight, 1, 1, 1000),
    enabled: input.enabled === false ? 0 : 1, cfg,
  };
  validateChannelPayload(out);
  const r = db.prepare(
    `INSERT INTO channels (name, type, models, priority, weight, enabled, config, health, created_at) VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(out.name, out.type, out.models, out.priority, out.weight, out.enabled, JSON.stringify(out.cfg), 'unknown', nowSec());
  return channelPublic(db.prepare('SELECT * FROM channels WHERE id = ?').get(Number(r.lastInsertRowid)));
}

export function updateChannel(id, input) {
  const row = getChannelRaw(id);
  if (!row) return null;
  let prevCfg = {};
  try { prevCfg = JSON.parse(row.config || '{}'); } catch {}
  const type = input.type !== undefined ? String(input.type) : row.type;
  if (type !== row.type) prevCfg = {};
  const cfg = buildChannelConfig(type, input, prevCfg);
  const out = {
    name: input.name !== undefined ? String(input.name).trim() : row.name,
    type,
    models: input.models !== undefined ? normalizeModelsInput(input.models) : row.models,
    priority: input.priority !== undefined ? clampInt(input.priority, row.priority, -1000, 1000) : row.priority,
    weight: input.weight !== undefined ? clampInt(input.weight, row.weight, 1, 1000) : row.weight,
    enabled: input.enabled !== undefined ? (input.enabled ? 1 : 0) : row.enabled,
    cfg,
  };
  validateChannelPayload(out);
  db.prepare(`UPDATE channels SET name=?, type=?, models=?, priority=?, weight=?, enabled=?, config=? WHERE id=?`).run(
    out.name, out.type, out.models, out.priority, out.weight, out.enabled, JSON.stringify(out.cfg), id
  );
  return channelPublic(db.prepare('SELECT * FROM channels WHERE id = ?').get(id));
}

// ============================================================
// 管理员概览
// ============================================================
function overview(daysN = 7) {
  const range = daysN === 30 ? 30 : 7;
  const now = new Date();
  const todayStart = Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
  const st = db.prepare(
    `SELECT COUNT(*) AS c, COALESCE(SUM(total_tokens),0) AS tk, COALESCE(SUM(prompt_tokens),0) AS pt, COALESCE(SUM(completion_tokens),0) AS ct,
            COALESCE(AVG(latency_ms),0) AS lat, COALESCE(AVG(ttft_ms),0) AS ttft,
            COALESCE(SUM(CASE WHEN status = 200 THEN 1 ELSE 0 END),0) AS ok,
            COALESCE(SUM(cost_est),0) AS cost,
            COALESCE(SUM(cache_hit),0) AS cache_hits,
            COALESCE(SUM(CASE WHEN user_id IS NOT NULL THEN 1 ELSE 0 END),0) AS stu
     FROM logs WHERE ts >= ?`
  ).get(todayStart);
  // 历史趋势走按天聚合表 stats_daily（7 / 30 天可切换）
  const dayRows = db.prepare('SELECT * FROM stats_daily').all();
  const byDay = new Map();
  for (const r of dayRows) byDay.set(r.day, r);
  const p2 = (n) => String(n).padStart(2, '0');
  const days = [];
  for (let i = range - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
    const r = byDay.get(key);
    days.push({
      date: `${d.getMonth() + 1}/${d.getDate()}`,
      requests: r ? r.requests : 0,
      tokens: r ? r.total_tokens : 0,
      success: r ? r.success : 0,
      fail: r ? r.fail : 0,
    });
  }
  const recent = db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 6').all().map(logPublic);
  const channels = db.prepare('SELECT * FROM channels ORDER BY priority DESC, id ASC').all().map(channelPublic);
  const activeStudents = db.prepare(
    'SELECT COUNT(DISTINCT user_id) AS c FROM logs WHERE ts >= ? AND user_id IS NOT NULL'
  ).get(todayStart).c;
  const totalStudents = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  return {
    today: {
      requests: st.c, tokens: st.tk, prompt_tokens: st.pt, completion_tokens: st.ct,
      avg_latency_ms: Math.round(st.lat || 0), avg_ttft_ms: Math.round(st.ttft || 0),
      success: st.ok, success_rate: st.c ? Math.round((st.ok / st.c) * 100) : 100,
      student_requests: st.stu, admin_requests: st.c - st.stu,
      cost: Math.round(Number(st.cost || 0) * 1e6) / 1e6,
      cache_hits: Number(st.cache_hits || 0),
    },
    currency: getSetting('price_currency', 'CNY'),
    range, days,
    active_students: activeStudents, total_students: totalStudents,
    recent, channels,
    settings: {
      log_retention_days: getSettingInt('log_retention_days', 30),
      channel_cooldown_sec: getSettingInt('channel_cooldown_sec', 60),
    },
    uptime_s: uptimeSec(), server_time: Math.floor(Date.now() / 1000),
  };
}

// ============================================================
// 学生侧辅助
// ============================================================
function requireStudent(req, res) {
  const token = parseCookies(req)['senara_user'];
  const s = validateUserSession(token);
  if (!s) { sendJson(res, 401, { ok: false, error: '未登录或会话已过期' }); return null; }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(s.userId);
  if (!user || !user.enabled) { sendJson(res, 403, { ok: false, error: '账号已被停用' }); return null; }
  return { user, token };
}

function primaryChannelCfg() {
  const rows = db.prepare('SELECT * FROM channels WHERE enabled = 1 ORDER BY priority DESC, id ASC').all();
  const ch = rows.find((r) => r.type === 'gzhu-dify') || rows[0];
  if (!ch) return null;
  return { ch, cfg: parseChannelConfig(ch) };
}

function studentOverview(user, daysN = 7) {
  const range = daysN === 30 ? 30 : 7;
  const now = new Date();
  const todayStart = Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
  const st = db.prepare(
    `SELECT COUNT(*) AS c, COALESCE(SUM(total_tokens),0) AS tk, COALESCE(SUM(prompt_tokens),0) AS pt, COALESCE(SUM(completion_tokens),0) AS ct,
            COALESCE(AVG(latency_ms),0) AS lat, COALESCE(AVG(ttft_ms),0) AS ttft,
            COALESCE(SUM(CASE WHEN status = 200 THEN 1 ELSE 0 END),0) AS ok,
            COALESCE(SUM(cost_est),0) AS cost,
            COALESCE(SUM(cache_hit),0) AS cache_hits
     FROM logs WHERE user_id = ? AND ts >= ?`
  ).get(user.id, todayStart);
  const daysStmt = db.prepare(
    `SELECT COUNT(*) AS c, COALESCE(SUM(total_tokens),0) AS tk FROM logs WHERE user_id = ? AND ts >= ? AND ts < ?`
  );
  const days = [];
  for (let i = range - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const s = Math.floor(d.getTime() / 1000);
    const r = daysStmt.get(user.id, s, s + 86400);
    days.push({ date: `${d.getMonth() + 1}/${d.getDate()}`, requests: r.c, tokens: r.tk });
  }
  const sinceRange = todayStart - (range - 1) * 86400;
  const byModel = db.prepare(
    `SELECT model, COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens, COALESCE(SUM(cost_est), 0) AS cost
     FROM logs WHERE user_id = ? AND ts >= ? GROUP BY model ORDER BY requests DESC LIMIT 12`
  ).all(user.id, sinceRange).map((r) => ({ model: r.model || '—', requests: r.requests, tokens: r.tokens, cost: Math.round(Number(r.cost || 0) * 1e6) / 1e6 }));
  return {
    today: {
      requests: st.c, tokens: st.tk, prompt_tokens: st.pt, completion_tokens: st.ct,
      avg_latency_ms: Math.round(st.lat || 0), avg_ttft_ms: Math.round(st.ttft || 0),
      success: st.ok, success_rate: st.c ? Math.round((st.ok / st.c) * 100) : 100,
      cost: Math.round(Number(st.cost || 0) * 1e6) / 1e6,
      cache_hits: Number(st.cache_hits || 0),
    },
    range,
    days,
    by_model: byModel,
    currency: getSetting('price_currency', 'CNY'),
    student: { student_id: user.student_id, cas_online: !!user.cas_online, created_at: user.created_at, last_login_at: user.last_login_at },
    total_requests: user.total_requests, total_tokens: user.total_tokens,
  };
}

// ============================================================
// /api 入口
// ============================================================
export async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  const ip = clientIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);

  // ---------- 公开 ----------
  if (p === '/api/public/status' && method === 'GET') {
    const models = modelCatalog();
    return sendJson(res, 200, {
      name: env.BRAND_NAME || 'senara', online: models.some((m) => m.online),
      models, uptime_s: uptimeSec(), server_time: Math.floor(Date.now() / 1000),
    });
  }
  if (p === '/api/public/announcements' && method === 'GET') {
    const now = nowSec();
    const rows = db.prepare(
      'SELECT * FROM announcements WHERE active = 1 AND (expires_at IS NULL OR expires_at > ?) ORDER BY id DESC LIMIT 5'
    ).all(now).map(annPublic);
    return sendJson(res, 200, { ok: true, items: rows });
  }

  // ---------- 管理员登录 ----------
  if (p === '/api/auth/login' && method === 'POST') {
    if (!loginAllowed('admin:' + ip)) return sendJson(res, 429, { ok: false, error: '尝试次数过多，请稍后再试' });
    const body = await readBody(req).catch(() => ({}));
    if (!adminPasswordOk(body.password || '')) {
      recordLoginFail('admin:' + ip);
      audit(req, 'auth.login_failed', 'admin', '管理员密码错误');
      return sendJson(res, 401, { ok: false, error: '密码不正确' });
    }
    clearLoginFails('admin:' + ip);
    const sid = createAdminSession({ ip, ua });
    res.setHeader('Set-Cookie', adminCookie(req, sid));
    audit(req, 'auth.login', 'admin', '管理员密码登录');
    return sendJson(res, 200, { ok: true, role: 'admin' });
  }

  // ---------- 学生登录（统一身份认证） ----------
  if (p === '/api/student/login' && method === 'POST') {
    if (!loginAllowed('stu:' + ip)) return sendJson(res, 429, { ok: false, error: '尝试次数过多，请稍后再试' });
    const body = await readBody(req).catch(() => ({}));
    const studentId = String(body.student_id || '').trim().slice(0, 40);
    const password = String(body.password || '');
    if (!studentId || !password) return sendJson(res, 400, { ok: false, error: '请输入学号与密码' });
    if (!loginAllowed('stu:' + studentId)) return sendJson(res, 429, { ok: false, error: '该学号尝试次数过多，请稍后再试' });

    const existing = db.prepare('SELECT * FROM users WHERE student_id = ?').get(studentId);
    if (existing && !existing.enabled) return sendJson(res, 403, { ok: false, error: '该账号已被停用' });

    const pc = primaryChannelCfg();
    const cfg = pc ? pc.cfg : {};
    let cookies;
    try {
      cookies = await casLoginForUser(studentId, password, cfg);
    } catch (e) {
      recordLoginFail('stu:' + ip);
      recordLoginFail('stu:' + studentId);
      const msg = String(e.message || e);
      if (/CAS 登录页解析失败|ECONN|ENOTFOUND|ETIMEDOUT|fetch failed/i.test(msg)) {
        return sendJson(res, 502, { ok: false, error: '统一身份认证服务暂时不可用，请稍后再试' });
      }
      return sendJson(res, 401, { ok: false, error: '学号或密码不正确' });
    }
    clearLoginFails('stu:' + ip);
    clearLoginFails('stu:' + studentId);

    let user;
    if (existing) {
      const keepAuto = existing.auto_relogin !== 0;
      const passEnc = keepAuto ? encryptSecret(password) : null;
      db.prepare('UPDATE users SET cas_cookies = ?, cas_online = 1, cas_updated_at = ?, last_login_at = ?, cas_pass_enc = ? WHERE id = ?')
        .run(cookies, nowSec(), nowSec(), passEnc, existing.id);
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id);
    } else {
      const r = db.prepare('INSERT INTO users (student_id, enabled, cas_cookies, cas_online, cas_updated_at, created_at, last_login_at, cas_pass_enc, auto_relogin) VALUES (?,1,?,1,?,?,?,?,1)')
        .run(studentId, cookies, nowSec(), nowSec(), nowSec(), encryptSecret(password));
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
    }
    const { token: sid } = createUserSession(user.id, { ip, ua });
    res.setHeader('Set-Cookie', userCookie(req, sid));
    return sendJson(res, 200, { ok: true, role: 'student', student_id: user.student_id });
  }

  if (p === '/api/student/logout' && method === 'POST') {
    const t = parseCookies(req)['senara_user'];
    destroyUserSession(t);
    res.setHeader('Set-Cookie', userCookie(req, '', true));
    return sendJson(res, 200, { ok: true });
  }

  // ---------- 管理员会话检查（Cookie 会话 或 管理 API Token） ----------
  const adminSid = parseCookies(req)['senara_sid'];
  let isAdmin = validateAdminSession(adminSid);
  if (!isAdmin) {
    const ah = req.headers['authorization'] || '';
    const am = /^Bearer\s+(.+)$/i.exec(String(ah));
    if (am) {
      const key = am[1].trim();
      const row = db.prepare('SELECT * FROM admin_tokens WHERE key_hash = ?').get(sha256Hex(key));
      if (row && row.enabled) {
        isAdmin = true;
        req.__auditActor = 'api_token:' + row.name;
        try { db.prepare('UPDATE admin_tokens SET last_used_at = ?, total_requests = total_requests + 1 WHERE id = ?').run(nowSec(), row.id); } catch {}
      }
    }
  }

  if (p === '/api/auth/me' && method === 'GET') {
    if (!isAdmin) return sendJson(res, 401, { ok: false, error: '未登录或会话已过期' });
    return sendJson(res, 200, { ok: true, role: 'admin', via: req.__auditActor ? 'token' : 'cookie' });
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    destroyAdminSession(adminSid);
    res.setHeader('Set-Cookie', adminCookie(req, '', true));
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/auth/password' && method === 'POST') {
    if (!isAdmin) return sendJson(res, 401, { ok: false, error: '未登录或会话已过期' });
    const body = await readBody(req).catch(() => ({}));
    const cur = String(body.current_password || '');
    const next = String(body.new_password || '');
    if (!adminPasswordOk(cur)) return sendJson(res, 400, { ok: false, error: '当前密码不正确' });
    if (next.length < 6) return sendJson(res, 400, { ok: false, error: '新密码至少 6 位' });
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(adminHashKey(), hashPassword(next));
    if (adminSid) destroyOtherAdminSessions(adminSid);
    audit(req, 'auth.password', 'admin', '修改管理员密码（其他会话已失效）');
    return sendJson(res, 200, { ok: true });
  }

  // ---------- 学生门户接口（走 senara_user cookie） ----------
  if (p.startsWith('/api/student/') || p.startsWith('/api/portal/')) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const origin = req.headers['origin'];
      if (origin) {
        let oh = '';
        try { oh = new URL(origin).host; } catch {}
        if (oh && oh !== req.headers['host']) return sendJson(res, 403, { ok: false, error: '跨站请求被拒绝' });
      }
    }
    const auth = requireStudent(req, res);
    if (!auth) return;
    const user = auth.user;

    if (p === '/api/student/me' && method === 'GET') {
      const tokenCount = db.prepare('SELECT COUNT(*) AS c FROM tokens WHERE user_id = ?').get(user.id).c;
      const convCount = db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE user_id = ?').get(user.id).c;
      return sendJson(res, 200, {
        ok: true, student_id: user.student_id, cas_online: !!user.cas_online,
        created_at: user.created_at, last_login_at: user.last_login_at,
        cas_updated_at: user.cas_updated_at || null,
        total_requests: user.total_requests, total_tokens: user.total_tokens,
        auto_relogin: !!user.auto_relogin, has_stored_password: !!user.cas_pass_enc,
        token_count: tokenCount, conversation_count: convCount,
        idle_timeout_sec: 900,
        prefs: getUserPrefs(user.id),
      });
    }
    if (p === '/api/student/auto-relogin' && method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const enabled = body.enabled !== false;
      if (enabled) {
        db.prepare('UPDATE users SET auto_relogin = 1 WHERE id = ?').run(user.id);
      } else {
        db.prepare('UPDATE users SET auto_relogin = 0, cas_pass_enc = NULL WHERE id = ?').run(user.id);
      }
      const fresh = db.prepare('SELECT auto_relogin, cas_pass_enc FROM users WHERE id = ?').get(user.id) || {};
      return sendJson(res, 200, { ok: true, auto_relogin: !!fresh.auto_relogin, has_stored_password: !!fresh.cas_pass_enc });
    }
    if (p === '/api/student/overview' && method === 'GET') {
      const daysN = parseInt(url.searchParams.get('days') || '7', 10) === 30 ? 30 : 7;
      return sendJson(res, 200, Object.assign({ ok: true }, studentOverview(user, daysN)));
    }
    if (p === '/api/student/relogin' && method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const password = String(body.password || '');
      if (!password) return sendJson(res, 400, { ok: false, error: '请输入密码' });
      if (!loginAllowed('stu:' + ip)) return sendJson(res, 429, { ok: false, error: '尝试次数过多，请稍后再试' });
      const pc = primaryChannelCfg();
      let cookies;
      try {
        cookies = await casLoginForUser(user.student_id, password, pc ? pc.cfg : {});
      } catch (e) {
        recordLoginFail('stu:' + ip);
        return sendJson(res, 401, { ok: false, error: '密码不正确' });
      }
      clearLoginFails('stu:' + ip);
      db.prepare('UPDATE users SET cas_cookies = ?, cas_online = 1, cas_updated_at = ?, last_login_at = ?, cas_pass_enc = ?, auto_relogin = 1 WHERE id = ?').run(cookies, nowSec(), nowSec(), encryptSecret(password), user.id);
      return sendJson(res, 200, { ok: true, cas_online: true, auto_relogin: true });
    }

    // 学生令牌
    if (p === '/api/student/tokens' && method === 'GET') {
      const rows = db.prepare('SELECT * FROM tokens WHERE user_id = ? ORDER BY id DESC').all(user.id).map(tokenPublic);
      return sendJson(res, 200, { ok: true, items: rows, limit: MAX_TOKENS_PER_USER });
    }
    if (p === '/api/student/tokens' && method === 'POST') {
      const cnt = db.prepare('SELECT COUNT(*) AS c FROM tokens WHERE user_id = ?').get(user.id).c;
      if (cnt >= MAX_TOKENS_PER_USER) return sendJson(res, 400, { ok: false, error: `最多创建 ${MAX_TOKENS_PER_USER} 个令牌` });
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 60) || '我的令牌';
      const key = 'sk-' + crypto.randomBytes(24).toString('base64url');
      const lim = parseTokenLimits(body);
      const r = db.prepare('INSERT INTO tokens (name, key_hash, key_prefix, key_last4, key_enc, enabled, created_at, user_id, quota_tokens, rpm_limit, expires_at, allowed_models, allowed_ips, max_concurrency, quota_period) VALUES (?,?,?,?,?,1,?,?,?,?,?,?,?,?,?)').run(
        name, sha256Hex(key), key.slice(0, 10), key.slice(-4), encryptTokenKey(key), nowSec(), user.id,
        lim.quota_tokens || 0, lim.rpm_limit || 0, lim.expires_at || null,
        lim.allowed_models ?? '', lim.allowed_ips ?? '', lim.max_concurrency ?? 0, lim.quota_period || 'total'
      );
      const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(Number(r.lastInsertRowid));
      return sendJson(res, 200, { ok: true, token: key, item: tokenPublic(row) });
    }
    let mk = /^\/api\/student\/tokens\/(\d+)\/key$/.exec(p);
    if (mk && method === 'GET') {
      const id = Number(mk[1]);
      const row = db.prepare('SELECT * FROM tokens WHERE id = ? AND user_id = ?').get(id, user.id);
      if (!row) return sendJson(res, 404, { ok: false, error: '令牌不存在' });
      const key = row.key_enc ? decryptTokenKey(row.key_enc) : null;
      if (!key) return sendJson(res, 409, { ok: false, error: '该令牌创建于旧版本，密钥不可恢复，请重新创建' });
      return sendJson(res, 200, { ok: true, key });
    }
    let m = /^\/api\/student\/tokens\/(\d+)$/.exec(p);
    if (m) {
      const id = Number(m[1]);
      const row = db.prepare('SELECT * FROM tokens WHERE id = ? AND user_id = ?').get(id, user.id);
      if (!row) return sendJson(res, 404, { ok: false, error: '令牌不存在' });
      if (method === 'PATCH') {
        const body = await readBody(req);
        const name = body.name !== undefined ? (String(body.name).trim().slice(0, 60) || row.name) : row.name;
        const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : row.enabled;
        const lim = parseTokenLimits(body);
        const quota = lim.quota_tokens !== undefined ? lim.quota_tokens : (row.quota_tokens || 0);
        const rpm = lim.rpm_limit !== undefined ? lim.rpm_limit : (row.rpm_limit || 0);
        const exp = lim.expires_at !== undefined ? lim.expires_at : (row.expires_at || null);
        const period = lim.quota_period !== undefined ? lim.quota_period : (row.quota_period || 'total');
        const models = lim.allowed_models !== undefined ? lim.allowed_models : (row.allowed_models || '');
        const ips = lim.allowed_ips !== undefined ? lim.allowed_ips : (row.allowed_ips || '');
        const conc = lim.max_concurrency !== undefined ? lim.max_concurrency : (row.max_concurrency || 0);
        db.prepare('UPDATE tokens SET name = ?, enabled = ?, quota_tokens = ?, rpm_limit = ?, expires_at = ?, quota_period = ?, allowed_models = ?, allowed_ips = ?, max_concurrency = ? WHERE id = ? AND user_id = ?')
          .run(name, enabled, quota, rpm, exp, period, models, ips, conc, id, user.id);
        return sendJson(res, 200, { ok: true, item: tokenPublic(db.prepare('SELECT * FROM tokens WHERE id = ?').get(id)) });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM tokens WHERE id = ? AND user_id = ?').run(id, user.id);
        return sendJson(res, 200, { ok: true });
      }
    }

    // 学生日志
    if (p === '/api/student/logs' && method === 'GET') {
      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const pageSize = Math.min(100, Math.max(5, parseInt(url.searchParams.get('pageSize') || '20', 10) || 20));
      const status = url.searchParams.get('status') || 'all';
      const where = ['user_id = ?'];
      const args = [user.id];
      if (status === 'ok') where.push('status = 200');
      else if (status === 'err') where.push('status != 200');
      const whereSql = 'WHERE ' + where.join(' AND ');
      const total = db.prepare(`SELECT COUNT(*) AS c FROM logs ${whereSql}`).get(...args).c;
      const items = db.prepare(`SELECT * FROM logs ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize).map(logPublic);
      return sendJson(res, 200, { ok: true, items, total, page, pageSize });
    }
    if (p === '/api/student/logs/export' && method === 'GET') {
      const status = url.searchParams.get('status') || 'all';
      const where = ['user_id = ?'];
      const args = [user.id];
      if (status === 'ok') where.push('status = 200');
      else if (status === 'err') where.push('status != 200');
      const rows = db.prepare(`SELECT * FROM logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 5000`).all(...args);
      return sendCsv(res, 'senara-my-logs.csv', rows);
    }

    // 人设卡
    if (p === '/api/student/personas' && method === 'GET') {
      const presets = db.prepare('SELECT * FROM personas WHERE user_id = 0 ORDER BY id ASC').all().map(personaPublic);
      const mine = db.prepare('SELECT * FROM personas WHERE user_id = ? ORDER BY id DESC').all(user.id).map(personaPublic);
      return sendJson(res, 200, { ok: true, presets, mine });

    }
    if (p === '/api/student/personas' && method === 'POST') {
      const cnt = db.prepare('SELECT COUNT(*) AS c FROM personas WHERE user_id = ?').get(user.id).c;
      if (cnt >= MAX_PERSONAS_PER_USER) return sendJson(res, 400, { ok: false, error: `最多保存 ${MAX_PERSONAS_PER_USER} 个人设` });
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 40);
      const prompt = String(body.prompt || '').trim().slice(0, 4000);
      const tagline = String(body.tagline || '').trim().slice(0, 80);
      if (!name || !prompt) return sendJson(res, 400, { ok: false, error: '请填写人设名称与设定内容' });
      const r = db.prepare('INSERT INTO personas (user_id, name, tagline, prompt, created_at) VALUES (?,?,?,?,?)').run(user.id, name, tagline, prompt, nowSec());
      return sendJson(res, 200, { ok: true, item: personaPublic(db.prepare('SELECT * FROM personas WHERE id = ?').get(Number(r.lastInsertRowid))) });
    }
    m = /^\/api\/student\/personas\/(\d+)$/.exec(p);
    if (m) {
      const id = Number(m[1]);
      const row = db.prepare('SELECT * FROM personas WHERE id = ? AND user_id = ?').get(id, user.id);
      if (!row) return sendJson(res, 404, { ok: false, error: '人设不存在' });
      if (method === 'PATCH') {
        const body = await readBody(req);
        const name = body.name !== undefined ? (String(body.name).trim().slice(0, 40) || row.name) : row.name;
        const prompt = body.prompt !== undefined ? (String(body.prompt).trim().slice(0, 4000) || row.prompt) : row.prompt;
        const tagline = body.tagline !== undefined ? String(body.tagline).trim().slice(0, 80) : row.tagline;
        db.prepare('UPDATE personas SET name = ?, prompt = ?, tagline = ? WHERE id = ? AND user_id = ?').run(name, prompt, tagline, id, user.id);
        return sendJson(res, 200, { ok: true, item: personaPublic(db.prepare('SELECT * FROM personas WHERE id = ?').get(id)) });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM personas WHERE id = ? AND user_id = ?').run(id, user.id);
        return sendJson(res, 200, { ok: true });
      }
    }

    // 学生对话（走自己的 CAS 会话）
    if (p === '/api/portal/chat' && method === 'POST') {
      const body = await readBody(req);
      return await handleChat({ req, res, body, token: null, source: 'portal', user });
    }

    // ---------- 对话历史 ----------
    if (p === '/api/student/conversations' && method === 'GET') {
      const q = String(url.searchParams.get('q') || '').trim().slice(0, 100);
      const rows = q
        ? db.prepare(
            `SELECT * FROM conversations
             WHERE user_id = ? AND (instr(lower(title), lower(?)) > 0 OR instr(lower(messages), lower(?)) > 0)
             ORDER BY COALESCE(pinned, 0) DESC, updated_at DESC, id DESC`
          ).all(user.id, q, q)
        : db.prepare('SELECT * FROM conversations WHERE user_id = ? ORDER BY COALESCE(pinned, 0) DESC, updated_at DESC, id DESC').all(user.id);
      return sendJson(res, 200, { ok: true, items: rows.map(convSummary), q });
    }
    if (p === '/api/student/conversations' && method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const cnt = db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE user_id = ?').get(user.id).c;
      if (cnt >= MAX_CONVERSATIONS_PER_USER) {
        // 自动淘汰最久未更新的对话
        const oldest = db.prepare('SELECT id FROM conversations WHERE user_id = ? ORDER BY updated_at ASC, id ASC LIMIT ?').all(user.id, cnt - MAX_CONVERSATIONS_PER_USER + 1);
        for (const o of oldest) db.prepare('DELETE FROM conversations WHERE id = ?').run(o.id);
      }
      const now = nowSec();
      const title = String(body.title || '').trim().slice(0, 60) || '新对话';
      const r = db.prepare('INSERT INTO conversations (user_id, title, model, persona_id, messages, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(
        user.id, title, body.model ? String(body.model).slice(0, 80) : null, body.persona_id || null, '[]', now, now
      );
      return sendJson(res, 200, { ok: true, item: convFull(db.prepare('SELECT * FROM conversations WHERE id = ?').get(Number(r.lastInsertRowid))) });
    }
    m = /^\/api\/student\/conversations\/(\d+)$/.exec(p);
    if (m) {
      const id = Number(m[1]);
      const row = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(id, user.id);
      if (!row) return sendJson(res, 404, { ok: false, error: '对话不存在' });
      if (method === 'GET') return sendJson(res, 200, { ok: true, item: convFull(row) });
      if (method === 'PATCH') {
        const body = await readBody(req, 8 * 1024 * 1024);
        const msgs = Array.isArray(body.messages) ? body.messages.slice(-200) : null;
        let title = body.title !== undefined ? (String(body.title).trim().slice(0, 60) || row.title) : row.title;
        if (msgs && body.title === undefined && row.title === '新对话') title = autoTitle(msgs);
        const model = body.model !== undefined ? String(body.model || '').slice(0, 80) : row.model;
        const personaId = body.persona_id !== undefined ? (body.persona_id || null) : row.persona_id;
        const pinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : Number(row.pinned || 0);
        const messagesJson = msgs ? JSON.stringify(msgs.map((x) => ({
          role: x.role === 'assistant' ? 'assistant' : 'user',
          content: String(x.content || '').slice(0, 200000),
          meta: x.meta ? String(x.meta).slice(0, 300) : undefined,
        }))) : row.messages;
        // 仅重命名/置顶不改变最近更新时间，避免侧栏顺序跳动
        const touch = msgs !== null || body.model !== undefined || body.persona_id !== undefined;
        db.prepare('UPDATE conversations SET title = ?, model = ?, persona_id = ?, messages = ?, pinned = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(
          title, model, personaId, messagesJson, pinned, touch ? nowSec() : row.updated_at, id, user.id
        );
        return sendJson(res, 200, { ok: true, item: convFull(db.prepare('SELECT * FROM conversations WHERE id = ?').get(id)) });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(id, user.id);
        return sendJson(res, 200, { ok: true });
      }
    }

    // ---------- 偏好设置 ----------
    if (p === '/api/student/prefs' && method === 'GET') {
      return sendJson(res, 200, { ok: true, prefs: getUserPrefs(user.id) });
    }
    if (p === '/api/student/prefs' && method === 'PATCH') {
      const body = await readBody(req).catch(() => ({}));
      return sendJson(res, 200, { ok: true, prefs: setUserPrefs(user.id, body) });
    }

    // ---------- 系统提示词预设（个人） ----------
    if (p === '/api/student/presets' && method === 'GET') {
      return sendJson(res, 200, { ok: true, items: getUserPresets(user.id) });
    }
    if (p === '/api/student/presets' && method === 'POST') {
      const body = await readBody(req);
      const item = addUserPreset(user.id, body);
      return sendJson(res, 200, { ok: true, item });
    }
    m = /^\/api\/student\/presets\/(\d+)$/.exec(p);
    if (m) {
      const id = Number(m[1]);
      if (method === 'DELETE') {
        if (!delUserPreset(user.id, id)) return sendJson(res, 404, { ok: false, error: '预设不存在' });
        return sendJson(res, 200, { ok: true });
      }
    }

    return sendJson(res, 404, { ok: false, error: '接口不存在' });
  }

  // ---------- 以下为管理员接口 ----------
  if (!isAdmin) return sendJson(res, 401, { ok: false, error: '未登录或会话已过期' });

  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const origin = req.headers['origin'];
    if (origin) {
      let oh = '';
      try { oh = new URL(origin).host; } catch {}
      if (oh && oh !== req.headers['host']) return sendJson(res, 403, { ok: false, error: '跨站请求被拒绝' });
    }
  }

  if (p === '/api/overview' && method === 'GET') {
    const daysN = parseInt(url.searchParams.get('days') || '7', 10) === 30 ? 30 : 7;
    return sendJson(res, 200, Object.assign({ ok: true }, overview(daysN)));
  }

  // ---------- 管理员令牌 ----------
  if (p === '/api/tokens' && method === 'GET') {
    const rows = db.prepare('SELECT * FROM tokens ORDER BY id DESC').all().map(tokenPublic);
    return sendJson(res, 200, { ok: true, items: rows });
  }
  if (p === '/api/tokens' && method === 'POST') {
    const body = await readBody(req);
    const name = String(body.name || '').trim().slice(0, 60) || '未命名令牌';
    const key = 'sk-' + crypto.randomBytes(24).toString('base64url');
    const lim = parseTokenLimits(body);
    const r = db.prepare('INSERT INTO tokens (name, key_hash, key_prefix, key_last4, key_enc, enabled, created_at, user_id, quota_tokens, rpm_limit, expires_at, allowed_models, allowed_ips, max_concurrency, quota_period) VALUES (?,?,?,?,?,1,?,NULL,?,?,?,?,?,?,?)').run(
      name, sha256Hex(key), key.slice(0, 10), key.slice(-4), encryptTokenKey(key), nowSec(),
      lim.quota_tokens || 0, lim.rpm_limit || 0, lim.expires_at || null,
      lim.allowed_models ?? '', lim.allowed_ips ?? '', lim.max_concurrency ?? 0, lim.quota_period || 'total'
    );
    const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(Number(r.lastInsertRowid));
    audit(req, 'token.create', name, `id=${row.id}`);
    return sendJson(res, 200, { ok: true, token: key, item: tokenPublic(row) });
  }
  let mk = /^\/api\/tokens\/(\d+)\/key$/.exec(p);
  if (mk && method === 'GET') {
    const id = Number(mk[1]);
    const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(id);
    if (!row) return sendJson(res, 404, { ok: false, error: '令牌不存在' });
    const key = row.key_enc ? decryptTokenKey(row.key_enc) : null;
    if (!key) return sendJson(res, 409, { ok: false, error: '该令牌创建于旧版本，密钥不可恢复，请重新创建' });
    return sendJson(res, 200, { ok: true, key });
  }
  let m = /^\/api\/tokens\/(\d+)$/.exec(p);
  if (m) {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(id);
    if (!row) return sendJson(res, 404, { ok: false, error: '令牌不存在' });
    if (method === 'PATCH') {
      const body = await readBody(req);
      const name = body.name !== undefined ? (String(body.name).trim().slice(0, 60) || row.name) : row.name;
      const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : row.enabled;
      const lim = parseTokenLimits(body);
      const quota = lim.quota_tokens !== undefined ? lim.quota_tokens : (row.quota_tokens || 0);
      const rpm = lim.rpm_limit !== undefined ? lim.rpm_limit : (row.rpm_limit || 0);
      const exp = lim.expires_at !== undefined ? lim.expires_at : (row.expires_at || null);
      const period = lim.quota_period !== undefined ? lim.quota_period : (row.quota_period || 'total');
      const models = lim.allowed_models !== undefined ? lim.allowed_models : (row.allowed_models || '');
      const ips = lim.allowed_ips !== undefined ? lim.allowed_ips : (row.allowed_ips || '');
      const conc = lim.max_concurrency !== undefined ? lim.max_concurrency : (row.max_concurrency || 0);
      db.prepare('UPDATE tokens SET name = ?, enabled = ?, quota_tokens = ?, rpm_limit = ?, expires_at = ?, quota_period = ?, allowed_models = ?, allowed_ips = ?, max_concurrency = ? WHERE id = ?')
        .run(name, enabled, quota, rpm, exp, period, models, ips, conc, id);
      audit(req, 'token.update', name, `id=${id} enabled=${enabled} quota=${quota}/${period} rpm=${rpm} conc=${conc}`);
      return sendJson(res, 200, { ok: true, item: tokenPublic(db.prepare('SELECT * FROM tokens WHERE id = ?').get(id)) });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM tokens WHERE id = ?').run(id);
      audit(req, 'token.delete', row.name, `id=${id}`);
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---------- 渠道 ----------
  if (p === '/api/channels' && method === 'GET') {
    const rows = db.prepare('SELECT * FROM channels ORDER BY priority DESC, id ASC').all().map(channelPublic);
    return sendJson(res, 200, { ok: true, items: rows });
  }
  if (p === '/api/channels' && method === 'POST') {
    const body = await readBody(req);
    const created = createChannel(body);
    audit(req, 'channel.create', created.name, `id=${created.id} type=${created.type} models=${created.models.join(',')}`);
    return sendJson(res, 200, { ok: true, item: created });
  }
  m = /^\/api\/channels\/(\d+)\/test$/.exec(p);
  if (m && method === 'POST') {
    const r = await testChannelById(Number(m[1]));
    return sendJson(res, 200, Object.assign({ ok: r.ok }, r));
  }
  m = /^\/api\/channels\/(\d+)$/.exec(p);
  if (m) {
    const id = Number(m[1]);
    const row = getChannelRaw(id);
    if (!row) return sendJson(res, 404, { ok: false, error: '渠道不存在' });
    if (method === 'PATCH') {
      const body = await readBody(req);
      const updated = updateChannel(id, body);
      audit(req, 'channel.update', updated.name, `id=${id} enabled=${updated.enabled} priority=${updated.priority} weight=${updated.weight}`);
      return sendJson(res, 200, { ok: true, item: updated });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM channels WHERE id = ?').run(id);
      audit(req, 'channel.delete', row.name, `id=${id}`);
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---------- 日志 ----------
  if (p === '/api/logs' && method === 'GET') {
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(5, parseInt(url.searchParams.get('pageSize') || '20', 10) || 20));
    const status = url.searchParams.get('status') || 'all';
    const model = url.searchParams.get('model') || '';
    const tokenId = url.searchParams.get('token_id') || '';
    const source = url.searchParams.get('source') || '';
    const userId = url.searchParams.get('user_id') || '';
    const where = [];
    const args = [];
    if (status === 'ok') where.push('status = 200');
    else if (status === 'err') where.push('status != 200');
    if (model) { where.push('model = ?'); args.push(model); }
    if (tokenId) { where.push('token_id = ?'); args.push(Number(tokenId)); }
    if (source) { where.push('source = ?'); args.push(source); }
    if (userId === 'admin') where.push('user_id IS NULL');
    else if (userId) { where.push('user_id = ?'); args.push(Number(userId)); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = db.prepare(`SELECT COUNT(*) AS c FROM logs ${whereSql}`).get(...args).c;
    const items = db.prepare(`SELECT * FROM logs ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize).map(logPublic);
    const tokens = db.prepare('SELECT id, name FROM tokens ORDER BY id DESC').all();
    const users = db.prepare('SELECT id, student_id FROM users ORDER BY id DESC').all();
    return sendJson(res, 200, { ok: true, items, total, page, pageSize, tokens, users });
  }

  // ---------- 管理员 Playground ----------
  if (p === '/api/playground/chat' && method === 'POST') {
    const body = await readBody(req);
    return await handleChat({ req, res, body, token: null, source: 'playground' });
  }

  // ---------- 日志导出 ----------
  if (p === '/api/logs/export' && method === 'GET') {
    const where = [];
    const args = [];
    const status = url.searchParams.get('status') || 'all';
    const model = url.searchParams.get('model') || '';
    const tokenId = url.searchParams.get('token_id') || '';
    const source = url.searchParams.get('source') || '';
    const userId = url.searchParams.get('user_id') || '';
    if (status === 'ok') where.push('status = 200');
    else if (status === 'err') where.push('status != 200');
    if (model) { where.push('model = ?'); args.push(model); }
    if (tokenId) { where.push('token_id = ?'); args.push(Number(tokenId)); }
    if (source) { where.push('source = ?'); args.push(source); }
    if (userId === 'admin') where.push('user_id IS NULL');
    else if (userId) { where.push('user_id = ?'); args.push(Number(userId)); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const rows = db.prepare(`SELECT * FROM logs ${whereSql} ORDER BY id DESC LIMIT 10000`).all(...args);
    return sendCsv(res, 'senara-logs.csv', rows);
  }

  // ---------- 模型目录（管理台用） ----------
  if (p === '/api/models' && method === 'GET') {
    return sendJson(res, 200, { ok: true, items: modelCatalog() });
  }

  // ---------- 系统设置（日志保留 / 渠道冷却 / 内容过滤 / 缓存 / 告警） ----------
  const settingsPayload = () => ({
    ok: true,
    log_retention_days: getSettingInt('log_retention_days', 30),
    channel_cooldown_sec: getSettingInt('channel_cooldown_sec', 60),
    blocked_words: getSetting('blocked_words', ''),
    response_cache_ttl: getSettingInt('response_cache_ttl', 0),
    alert_webhook_url: getSetting('alert_webhook_url', ''),
    alert_error_rate: getSettingInt('alert_error_rate', 0),
  });
  if (p === '/api/settings' && method === 'GET') {
    return sendJson(res, 200, settingsPayload());
  }
  if (p === '/api/settings' && method === 'PATCH') {
    const body = await readBody(req).catch(() => ({}));
    const changed = [];
    if (body.log_retention_days !== undefined) {
      setSetting('log_retention_days', clampInt(body.log_retention_days, 30, 0, 3650));
      changed.push('log_retention_days');
    }
    if (body.channel_cooldown_sec !== undefined) {
      setSetting('channel_cooldown_sec', clampInt(body.channel_cooldown_sec, 60, 5, 3600));
      changed.push('channel_cooldown_sec');
    }
    if (body.blocked_words !== undefined) {
      const words = String(body.blocked_words || '').split(/[\n,，;；]+/).map((s) => s.trim()).filter(Boolean).slice(0, 200);
      setSetting('blocked_words', words.join('\n'));
      changed.push('blocked_words');
    }
    if (body.response_cache_ttl !== undefined) {
      setSetting('response_cache_ttl', clampInt(body.response_cache_ttl, 0, 0, 3600));
      changed.push('response_cache_ttl');
    }
    if (body.alert_webhook_url !== undefined) {
      const url = String(body.alert_webhook_url || '').trim().slice(0, 500);
      if (url && !/^https?:\/\//i.test(url)) return sendJson(res, 400, { ok: false, error: 'Webhook 地址必须以 http:// 或 https:// 开头' });
      setSetting('alert_webhook_url', url);
      changed.push('alert_webhook_url');
    }
    if (body.alert_error_rate !== undefined) {
      setSetting('alert_error_rate', clampInt(body.alert_error_rate, 0, 0, 100));
      changed.push('alert_error_rate');
    }
    if (changed.length) audit(req, 'settings.update', changed.join(','), changed.join(','));
    return sendJson(res, 200, settingsPayload());
  }

  // ---------- 登录会话管理 ----------
  if (p === '/api/sessions' && method === 'GET') {
    return sendJson(res, 200, { ok: true, admin: listAdminSessions(adminSid || ''), students: listUserSessions() });
  }
  if (p === '/api/sessions/revoke' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const type = body.type === 'student' ? 'student' : 'admin';
    const sid = String(body.sid || '');
    if (!sid) return sendJson(res, 400, { ok: false, error: '缺少会话标识' });
    const ok = type === 'student' ? revokeUserSessionBySid(sid) : revokeAdminSessionBySid(sid);
    if (ok) audit(req, 'session.revoke', `${type}:${sid.slice(0, 8)}`, type === 'student' ? '踢下线学生登录会话' : '注销管理员登录会话');
    return sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { ok: false, error: '会话不存在或已失效' });
  }

  // ---------- 管理 API 令牌（可调用 /api/* 管理接口） ----------
  if (p === '/api/admin-tokens' && method === 'GET') {
    const rows = db.prepare('SELECT * FROM admin_tokens ORDER BY id DESC').all().map(adminTokenPublic);
    return sendJson(res, 200, { ok: true, items: rows });
  }
  if (p === '/api/admin-tokens' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const name = String(body.name || '').trim().slice(0, 60) || '管理令牌';
    const key = 'sk-adm-' + crypto.randomBytes(24).toString('base64url');
    const r = db.prepare('INSERT INTO admin_tokens (name, key_hash, key_prefix, key_last4, key_enc, enabled, created_at) VALUES (?,?,?,?,?,1,?)').run(
      name, sha256Hex(key), key.slice(0, 11), key.slice(-4), encryptTokenKey(key), nowSec()
    );
    audit(req, 'admin_token.create', name, `id=${Number(r.lastInsertRowid)}`);
    const row = db.prepare('SELECT * FROM admin_tokens WHERE id = ?').get(Number(r.lastInsertRowid));
    return sendJson(res, 200, { ok: true, token: key, item: adminTokenPublic(row) });
  }
  m = /^\/api\/admin-tokens\/(\d+)\/key$/.exec(p);
  if (m && method === 'GET') {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM admin_tokens WHERE id = ?').get(id);
    if (!row) return sendJson(res, 404, { ok: false, error: '令牌不存在' });
    const key = row.key_enc ? decryptTokenKey(row.key_enc) : null;
    if (!key) return sendJson(res, 409, { ok: false, error: '该令牌创建于旧版本，密钥不可恢复，请重新创建' });
    return sendJson(res, 200, { ok: true, key });
  }
  m = /^\/api\/admin-tokens\/(\d+)$/.exec(p);
  if (m) {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM admin_tokens WHERE id = ?').get(id);
    if (!row) return sendJson(res, 404, { ok: false, error: '令牌不存在' });
    if (method === 'PATCH') {
      const body = await readBody(req).catch(() => ({}));
      const name = body.name !== undefined ? (String(body.name).trim().slice(0, 60) || row.name) : row.name;
      const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : row.enabled;
      db.prepare('UPDATE admin_tokens SET name = ?, enabled = ? WHERE id = ?').run(name, enabled, id);
      audit(req, 'admin_token.update', name, `enabled=${enabled}`);
      return sendJson(res, 200, { ok: true, item: adminTokenPublic(db.prepare('SELECT * FROM admin_tokens WHERE id = ?').get(id)) });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM admin_tokens WHERE id = ?').run(id);
      audit(req, 'admin_token.delete', row.name, `id=${id}`);
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---------- 公告管理 ----------
  if (p === '/api/announcements' && method === 'GET') {
    const rows = db.prepare('SELECT * FROM announcements ORDER BY id DESC').all().map(annPublic);
    return sendJson(res, 200, { ok: true, items: rows });
  }
  if (p === '/api/announcements' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const title = String(body.title || '').trim().slice(0, 80);
    const content = String(body.content || '').trim().slice(0, 2000);
    if (!title) return sendJson(res, 400, { ok: false, error: '公告标题不能为空' });
    const level = ['info', 'warn'].includes(body.level) ? body.level : 'info';
    let expiresAt = null;
    if (body.expires_at !== undefined && body.expires_at !== null && body.expires_at !== '' && Number(body.expires_at) > 0) expiresAt = Math.floor(Number(body.expires_at));
    const now = nowSec();
    const r = db.prepare('INSERT INTO announcements (title, content, level, active, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(
      title, content, level, body.active === false ? 0 : 1, expiresAt, now, now
    );
    audit(req, 'announcement.create', title, `id=${Number(r.lastInsertRowid)}`);
    return sendJson(res, 200, { ok: true, item: annPublic(db.prepare('SELECT * FROM announcements WHERE id = ?').get(Number(r.lastInsertRowid))) });
  }
  m = /^\/api\/announcements\/(\d+)$/.exec(p);
  if (m) {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id);
    if (!row) return sendJson(res, 404, { ok: false, error: '公告不存在' });
    if (method === 'PATCH') {
      const body = await readBody(req).catch(() => ({}));
      const title = body.title !== undefined ? (String(body.title).trim().slice(0, 80) || row.title) : row.title;
      const content = body.content !== undefined ? String(body.content).trim().slice(0, 2000) : row.content;
      const level = body.level !== undefined ? (['info', 'warn'].includes(body.level) ? body.level : row.level) : row.level;
      const active = body.active !== undefined ? (body.active ? 1 : 0) : row.active;
      let expiresAt = row.expires_at;
      if (body.expires_at !== undefined) {
        expiresAt = (body.expires_at === null || body.expires_at === '' || Number(body.expires_at) <= 0) ? null : Math.floor(Number(body.expires_at));
      }
      db.prepare('UPDATE announcements SET title = ?, content = ?, level = ?, active = ?, expires_at = ?, updated_at = ? WHERE id = ?').run(
        title, content, level, active, expiresAt, nowSec(), id
      );
      audit(req, 'announcement.update', title, `id=${id} active=${active}`);
      return sendJson(res, 200, { ok: true, item: annPublic(db.prepare('SELECT * FROM announcements WHERE id = ?').get(id)) });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
      audit(req, 'announcement.delete', row.title, `id=${id}`);
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---------- 审计日志 ----------
  if (p === '/api/audit' && method === 'GET') {
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(10, parseInt(url.searchParams.get('pageSize') || '30', 10) || 30));
    const action = url.searchParams.get('action') || '';
    const q = String(url.searchParams.get('q') || '').trim();
    const where = [];
    const args = [];
    if (action) { where.push('action = ?'); args.push(action); }
    if (q) { where.push('(target LIKE ? OR detail LIKE ? OR actor LIKE ?)'); args.push('%' + q + '%', '%' + q + '%', '%' + q + '%'); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = db.prepare(`SELECT COUNT(*) AS c FROM audit_logs ${whereSql}`).get(...args).c;
    const items = db.prepare(`SELECT * FROM audit_logs ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize).map(auditPublic);
    const actions = db.prepare('SELECT DISTINCT action FROM audit_logs ORDER BY action').all().map((r) => r.action);
    return sendJson(res, 200, { ok: true, items, total, page, pageSize, actions });
  }

  // ---------- 用量分析（按模型 / 来源 / 渠道 / 学生） ----------
  if (p === '/api/analytics' && method === 'GET') {
    const daysN = parseInt(url.searchParams.get('days') || '7', 10) === 30 ? 30 : 7;
    const now = new Date();
    const todayStart = Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
    const since = todayStart - (daysN - 1) * 86400;
    const byModel = db.prepare(
      `SELECT model, COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens,
              COALESCE(SUM(CASE WHEN status = 200 THEN 1 ELSE 0 END), 0) AS success,
              COALESCE(SUM(cost_est), 0) AS cost
       FROM logs WHERE ts >= ? GROUP BY model ORDER BY requests DESC LIMIT 20`
    ).all(since);
    const bySource = db.prepare(
      `SELECT source, COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens
       FROM logs WHERE ts >= ? GROUP BY source ORDER BY requests DESC`
    ).all(since);
    const byChannel = db.prepare(
      `SELECT channel_name, COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens,
              COALESCE(SUM(CASE WHEN status = 200 THEN 1 ELSE 0 END), 0) AS success
       FROM logs WHERE ts >= ? GROUP BY channel_name ORDER BY requests DESC`
    ).all(since);
    const topUsers = db.prepare(
      `SELECT l.user_id, u.student_id, COUNT(*) AS requests, COALESCE(SUM(l.total_tokens), 0) AS tokens,
              COALESCE(SUM(CASE WHEN l.status = 200 THEN 1 ELSE 0 END), 0) AS success
       FROM logs l JOIN users u ON u.id = l.user_id
       WHERE l.ts >= ? AND l.user_id IS NOT NULL
       GROUP BY l.user_id ORDER BY requests DESC LIMIT 10`
    ).all(since);
    const mapRow = (r) => ({
      model: r.model || '—', source: r.source || '—', channel: r.channel_name || '—',
      student_id: r.student_id || '', user_id: r.user_id || null,
      requests: Number(r.requests || 0), tokens: Number(r.tokens || 0),
      success: Number(r.success || 0),
      success_rate: r.requests ? Math.round((Number(r.success || 0) / Number(r.requests)) * 100) : 100,
      cost: Math.round(Number(r.cost || 0) * 1e6) / 1e6,
    });
    return sendJson(res, 200, {
      ok: true, days: daysN, since,
      by_model: byModel.map(mapRow), by_source: bySource.map(mapRow),
      by_channel: byChannel.map(mapRow), top_users: topUsers.map(mapRow),
    });
  }

  // ---------- 模型定价 ----------
  if (p === '/api/prices' && method === 'GET') {
    const prices = listPrices();
    const models = [...new Set([...modelCatalog().map((m) => m.id), ...prices.map((x) => x.model)])];
    return sendJson(res, 200, { ok: true, items: prices, models });
  }
  if (p === '/api/prices' && method === 'PATCH') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const item = setPrice(body.model, body.input_per_million, body.output_per_million, body.currency || 'CNY');
      if (body.currency) setSetting('price_currency', ['CNY', 'USD'].includes(body.currency) ? body.currency : 'CNY');
      audit(req, 'price.update', item.model, `in=${item.input_per_million} out=${item.output_per_million} ${item.currency}`);
      return sendJson(res, 200, { ok: true, item });
    } catch (e) {
      if (e && e.status === 400) throw e;
      return sendJson(res, 400, { ok: false, error: e.message || '保存失败' });
    }
  }
  m = /^\/api\/prices\/(.+)$/.exec(p);
  if (m && method === 'DELETE') {
    let model;
    try { model = decodeURIComponent(m[1]); } catch { model = m[1]; }
    deletePrice(model);
    audit(req, 'price.delete', model, '');
    return sendJson(res, 200, { ok: true });
  }

  // ---------- 告警测试 ----------
  if (p === '/api/alerts/test' && method === 'POST') {
    if (!getSetting('alert_webhook_url', '')) return sendJson(res, 400, { ok: false, error: '请先保存 Webhook 地址' });
    const r = await sendAlert('test', '这是一条来自 senara 的测试告警，收到即表示 Webhook 配置正确。');
    return sendJson(res, 200, Object.assign({ ok: !!r.ok }, r));
  }

  // ---------- 用户管理 ----------
  if (p === '/api/users' && method === 'GET') {
    const rows = db.prepare('SELECT * FROM users ORDER BY id DESC').all().map(userPublic);
    return sendJson(res, 200, { ok: true, items: rows });
  }
  m = /^\/api\/users\/(\d+)$/.exec(p);
  if (m) {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!row) return sendJson(res, 404, { ok: false, error: '用户不存在' });
    if (method === 'PATCH') {
      const body = await readBody(req);
      if (body.enabled !== undefined) {
        db.prepare('UPDATE users SET enabled = ? WHERE id = ?').run(body.enabled ? 1 : 0, id);
        if (!body.enabled) {
          db.prepare('UPDATE tokens SET enabled = 0 WHERE user_id = ?').run(id);
          destroyUserSessionsByUser(id);
        }
        audit(req, 'user.update', row.student_id, `enabled=${body.enabled ? 1 : 0}`);
      }
      return sendJson(res, 200, { ok: true, item: userPublic(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM tokens WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM personas WHERE user_id = ?').run(id);
      destroyUserSessionsByUser(id);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
      audit(req, 'user.delete', row.student_id, `id=${id}`);
      return sendJson(res, 200, { ok: true });
    }
  }
  m = /^\/api\/users\/(\d+)\/kick$/.exec(p);
  if (m && method === 'POST') {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!row) return sendJson(res, 404, { ok: false, error: '用户不存在' });
    db.prepare('UPDATE users SET cas_online = 0, cas_cookies = ?, cas_pass_enc = NULL WHERE id = ?').run('', id);
    destroyUserSessionsByUser(id);
    audit(req, 'user.kick', row.student_id, `id=${id}`);
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在' });
}

export { gzhuProbe };
