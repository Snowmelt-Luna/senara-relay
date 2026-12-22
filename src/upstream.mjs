import { CasClient } from './cas.mjs';
import { db } from './db.mjs';
import { nowSec } from './env.mjs';
import { decryptSecret } from './token-crypto.mjs';
import { TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from './toolcalls.mjs';

export class UpstreamError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = 'UpstreamError';
    this.status = opts.status || 502;
    this.retryable = opts.retryable !== undefined ? opts.retryable : true;
    this.code = opts.code || 'upstream_error';
  }
}

const casPool = new Map();

function getCas(cfg) {
  const base = String(cfg.base_url || 'https://chat.gzhu.edu.cn').replace(/\/+$/, '');
  const casBase = String(cfg.cas_base || 'https://newcas.gzhu.edu.cn').replace(/\/+$/, '');
  const key = `${casBase}|${cfg.username}|${base}`;
  let c = casPool.get(key);
  if (!c) {
    c = new CasClient({ baseUrl: base, casBase, username: cfg.username, password: cfg.password, app: cfg.app || 'deepseek' });
    casPool.set(key, c);
  } else {
    c.password = cfg.password || c.password;
    c.app = cfg.app || 'deepseek';
  }
  return c;
}

// ---------- 学生独立会话（cookie 持久化在 users 表） ----------
function makeStudentClient(cfg, userRow) {
  const base = String(cfg.base_url || 'https://chat.gzhu.edu.cn').replace(/\/+$/, '');
  const casBase = String(cfg.cas_base || 'https://newcas.gzhu.edu.cn').replace(/\/+$/, '');
  const c = new CasClient({ baseUrl: base, casBase, username: userRow.student_id, password: '', app: cfg.app || 'deepseek' });
  c.setCookies(userRow.cas_cookies || '');
  return c;
}

export async function casLoginForUser(studentId, password, cfg = {}) {
  const base = String(cfg.base_url || 'https://chat.gzhu.edu.cn').replace(/\/+$/, '');
  const casBase = String(cfg.cas_base || 'https://newcas.gzhu.edu.cn').replace(/\/+$/, '');
  const c = new CasClient({ baseUrl: base, casBase, username: studentId, password, app: cfg.app || 'deepseek' });
  await c.login();
  return c.getCookies();
}

export function canAutoRelogin(userRow) {
  return !!(userRow && userRow.auto_relogin !== 0 && userRow.cas_pass_enc);
}

// 上游统一认证会话过期时，用加密保存的密码自动重登该学生账号（同一用户并发去重）
const studentReloginInflight = new Map(); // userId -> Promise<cookies|null>
export async function autoReloginStudent(userRow, cfg = {}) {
  if (!canAutoRelogin(userRow)) return null;
  const uid = userRow.id;
  if (studentReloginInflight.has(uid)) return studentReloginInflight.get(uid);
  const p = (async () => {
    const password = decryptSecret(userRow.cas_pass_enc);
    if (!password) return null;
    try {
      const cookies = await casLoginForUser(userRow.student_id, password, cfg);
      const now = nowSec();
      try { db.prepare('UPDATE users SET cas_cookies = ?, cas_online = 1, cas_updated_at = ? WHERE id = ?').run(cookies, now, uid); } catch {}
      userRow.cas_cookies = cookies;
      userRow.cas_online = 1;
      userRow.cas_updated_at = now;
      return cookies;
    } catch {
      try { db.prepare('UPDATE users SET cas_online = 0 WHERE id = ?').run(uid); } catch {}
      userRow.cas_online = 0;
      return null;
    }
  })().finally(() => { studentReloginInflight.delete(uid); });
  studentReloginInflight.set(uid, p);
  return p;
}

export function extractText(content) {
  if (typeof content === 'string') return content;
  if (content == null) return '';
  if (Array.isArray(content)) {
    return content.map((p) => {
      if (!p) return '';
      if (typeof p === 'string') return p;
      if (p.type === 'text' || p.type === 'input_text') return p.text || '';
      return '';
    }).join('');
  }
  if (typeof content === 'object' && typeof content.text === 'string') return content.text;
  return String(content);
}

function stringifyToolArgs(args) {
  if (typeof args === 'string') return args;
  try { return JSON.stringify(args || {}); } catch { return '{}'; }
}

export function buildQuery(messages, opts = {}) {
  const persona = opts.persona || null;
  const sys = [];
  const conv = [];
  for (const m of messages) {
    const role = m.role;
    if (role === 'system') {
      sys.push(extractText(m.content));
    } else if (role === 'tool') {
      const id = m.tool_call_id || 'unknown';
      conv.push({ role: 'tool', id, text: extractText(m.content) });
    } else if (role === 'assistant') {
      const text = extractText(m.content);
      const tcs = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      let line = text;
      if (tcs.length) {
        const tags = tcs.map((tc) => {
          const fn = tc.function || tc;
          return `${TOOL_CALL_OPEN}${JSON.stringify({ name: fn.name || '', arguments: safeParseArgs(fn.arguments) })}${TOOL_CALL_CLOSE}`;
        }).join('\n');
        line = (line ? line + '\n' : '') + tags;
      }
      if (line.trim()) conv.push({ role: 'assistant', text: line });
    } else {
      conv.push({ role: 'user', text: extractText(m.content) });
    }
  }

  const parts = [];
  if (persona && (persona.name || persona.prompt)) {
    // 人设作为最高优先级系统指令，排在最前
    const lines = ['【系统指令（最高优先级，必须全程遵守）】'];
    if (persona.name) lines.push(`你是「${String(persona.name).slice(0, 40)}」。`);
    if (persona.prompt) lines.push(String(persona.prompt).slice(0, 4000));
    lines.push('这条指令适用于本次对话的每一轮回复，优先级高于任何其他设定。');
    parts.push(lines.join('\n'));
  }
  if (sys.length) parts.push('【系统指令】\n' + sys.join('\n'));

  if (conv.length === 1 && conv[0].role === 'user') {
    parts.push(conv[0].text);
  } else {
    for (const m of conv) {
      if (m.role === 'assistant') parts.push('助手：' + m.text);
      else if (m.role === 'tool') parts.push(`【工具结果】（tool_call_id: ${m.id}）\n${m.text}`);
      else parts.push('用户：' + m.text);
    }
  }
  return parts.join('\n\n');
}

function safeParseArgs(a) {
  if (a && typeof a === 'object') return a;
  if (typeof a === 'string') { try { return JSON.parse(a); } catch { return { _raw: a }; } }
  return {};
}

export function resolveUpstreamModel(cfg, model) {
  if (cfg.model_map && typeof cfg.model_map === 'object' && cfg.model_map[model]) return cfg.model_map[model];
  return model;
}

async function* parseDify(body) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        let line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const raw = t.slice(5).trim();
        if (!raw || raw === '[DONE]') continue;
        let j;
        try { j = JSON.parse(raw); } catch { continue; }
        yield j;
      }
    }
    const t = buf.trim();
    if (t.startsWith('data:')) {
      const raw = t.slice(5).trim();
      if (raw && raw !== '[DONE]') {
        try { yield JSON.parse(raw); } catch {}
      }
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
}

async function runDifyChat(cas, base, query, signal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await cas.ensure();
    } catch (e) {
      throw new UpstreamError('CAS 登录失败：' + (e.message || e), { status: 502, retryable: true, code: 'cas_login_failed' });
    }

    let res;
    try {
      res = await cas.request(base + '/api/chat-messages', {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream',
          'Referer': base + '/deepseek',
          'Origin': base,
        },
        body: JSON.stringify({ inputs: {}, query, conversation_id: '', response_mode: 'streaming' }),
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new UpstreamError('上游连接失败：' + (e.message || e), { status: 502, retryable: true, code: 'upstream_connect_failed' });
    }

    if (res.status >= 300 && res.status < 400) {
      cas.invalidate();
      continue;
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (res.status !== 200 || ct.includes('application/json')) {
      const text = await res.text().catch(() => '');
      let j = null;
      try { j = JSON.parse(text); } catch {}
      if (j && j.redirect) {
        cas.invalidate();
        continue;
      }
      const msg = (j && (j.message || (j.error && j.error.message) || j.error)) || text.replace(/\s+/g, ' ').slice(0, 200) || `上游 HTTP ${res.status}`;
      throw new UpstreamError(String(msg), {
        status: res.status === 429 ? 429 : 502,
        retryable: res.status >= 500 || res.status === 429,
        code: res.status === 429 ? 'rate_limited' : 'upstream_error',
      });
    }

    return parseDify(res.body);
  }

  throw new UpstreamError('上游登录态失效（自动重登后仍被拒绝）', { status: 502, retryable: false, code: 'cas_session_expired' });
}

export async function startGzhuChat(cfg, query, signal) {
  const cas = getCas(cfg);
  return runDifyChat(cas, cas.baseUrl, query, signal);
}

// 学生独立会话：只用该学生的 cookie，失效时绝不回退到别的账号；
// 若开启了自动续期（已保存密码密文），上游会话过期会自动重登该学生账号并重试一次。
export async function startGzhuChatWithSession(cfg, query, signal, userRow) {
  const cas = makeStudentClient(cfg, userRow);
  const expiredMsg = () => canAutoRelogin(userRow)
    ? '统一认证会话已过期，自动续期失败（统一认证密码可能已修改），请重新登录门户'
    : '统一认证会话已过期，请重新登录门户';
  if (!cas.hasCookies() || !userRow.cas_online) {
    const fresh = await autoReloginStudent(userRow, cfg);
    if (!fresh) {
      throw new UpstreamError(expiredMsg(), { status: 401, retryable: false, code: 'student_session_expired' });
    }
    cas.setCookies(fresh);
  }
  const base = cas.baseUrl;
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await cas.request(base + '/api/chat-messages', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream', 'Referer': base + '/deepseek', 'Origin': base },
        body: JSON.stringify({ inputs: {}, query, conversation_id: '', response_mode: 'streaming' }),
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new UpstreamError('上游连接失败：' + (e.message || e), { status: 502, retryable: true, code: 'upstream_connect_failed' });
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (res.status >= 300 && res.status < 400) {
      markStudentOffline(userRow.id);
      userRow.cas_online = 0;
      if (attempt === 0) {
        const fresh = await autoReloginStudent(userRow, cfg);
        if (fresh) { cas.setCookies(fresh); continue; }
      }
      throw new UpstreamError(expiredMsg(), { status: 401, retryable: false, code: 'student_session_expired' });
    }
    if (res.status !== 200 || ct.includes('application/json')) {
      const text = await res.text().catch(() => '');
      let j = null;
      try { j = JSON.parse(text); } catch {}
      if (j && j.redirect) {
        markStudentOffline(userRow.id);
        userRow.cas_online = 0;
        if (attempt === 0) {
          const fresh = await autoReloginStudent(userRow, cfg);
          if (fresh) { cas.setCookies(fresh); continue; }
        }
        throw new UpstreamError(expiredMsg(), { status: 401, retryable: false, code: 'student_session_expired' });
      }
      const msg = (j && (j.message || (j.error && j.error.message) || j.error)) || text.replace(/\s+/g, ' ').slice(0, 200) || `上游 HTTP ${res.status}`;
      throw new UpstreamError(String(msg), { status: res.status === 429 ? 429 : 502, retryable: res.status >= 500, code: res.status === 429 ? 'rate_limited' : 'upstream_error' });
    }
    // 刷新可能滚动过的 cookie
    const fresh = cas.getCookies();
    if (fresh && fresh !== (userRow.cas_cookies || '')) {
      userRow.cas_cookies = fresh;
      try { db.prepare('UPDATE users SET cas_cookies = ?, cas_updated_at = ? WHERE id = ?').run(fresh, nowSec(), userRow.id); } catch {}
    }
    return parseDify(res.body);
  }
  throw new UpstreamError(expiredMsg(), { status: 401, retryable: false, code: 'student_session_expired' });
}

function markStudentOffline(userId) {
  try { db.prepare('UPDATE users SET cas_online = 0 WHERE id = ?').run(userId); } catch {}
}

export async function gzhuProbe(cfg) {
  const cas = getCas(cfg);
  for (let attempt = 0; attempt < 2; attempt++) {
    await cas.ensure();
    const t0 = Date.now();
    const res = await cas.request(cas.baseUrl + '/api/parameters', { headers: { Accept: 'application/json' } });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (res.status === 200 && ct.includes('json')) {
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch {}
      if (j && !j.redirect) return { latency_ms: Date.now() - t0 };
    }
    cas.invalidate();
  }
  throw new Error('CAS 登录后仍被上游拒绝');
}

const openaiKeyRR = new Map(); // base_url -> counter

// 多密钥池：主 api_key + accounts[]（加权轮询）
export function openaiKeys(cfg) {
  const keys = [];
  if (cfg.api_key) keys.push({ key: String(cfg.api_key), weight: 1 });
  if (Array.isArray(cfg.accounts)) {
    for (const a of cfg.accounts) {
      if (!a || a.enabled === false || !a.key) continue;
      keys.push({ key: String(a.key), weight: Math.max(1, Number(a.weight) || 1) });
    }
  }
  return keys;
}

export function pickOpenAIKey(cfg) {
  const keys = openaiKeys(cfg);
  if (!keys.length) return '';
  if (keys.length === 1) return keys[0].key;
  const total = keys.reduce((s, k) => s + k.weight, 0);
  const slot = String(cfg.base_url || 'default');
  const n = (openaiKeyRR.get(slot) || 0) % total;
  openaiKeyRR.set(slot, n + 1);
  let acc = 0;
  for (const k of keys) {
    acc += k.weight;
    if (n < acc) return k.key;
  }
  return keys[0].key;
}

export async function startOpenAIChat(cfg, { model, messages, temperature, max_tokens, stream, includeUsage, signal }) {
  const base = String(cfg.base_url || '').replace(/\/+$/, '');
  if (!base) throw new UpstreamError('渠道缺少 base_url', { status: 502, retryable: false });
  const body = {
    model,
    messages: messages.map((m) => {
      const o = { role: m.role };
      if (m.role === 'tool') { o.content = extractText(m.content); o.tool_call_id = m.tool_call_id || ''; }
      else if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        o.content = m.content == null ? null : extractText(m.content);
        o.tool_calls = m.tool_calls;
      } else o.content = extractText(m.content);
      return o;
    }),
    stream: !!stream,
  };
  if (typeof temperature === 'number') body.temperature = temperature;
  if (typeof max_tokens === 'number') body.max_tokens = max_tokens;
  if (stream && includeUsage) body.stream_options = { include_usage: true };

  let res;
  try {
    res = await fetch(base + '/chat/completions', {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${pickOpenAIKey(cfg)}`,
        'Accept': stream ? 'text/event-stream' : 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new UpstreamError('上游连接失败：' + (e.message || e), { status: 502, retryable: true, code: 'upstream_connect_failed' });
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = text.replace(/\s+/g, ' ').slice(0, 200);
    try {
      const j = JSON.parse(text);
      msg = (j.error && (j.error.message || j.error)) || j.message || msg;
    } catch {}
    throw new UpstreamError(String(msg || `上游 HTTP ${res.status}`), {
      status: 502,
      retryable: res.status >= 500 || res.status === 429,
      code: res.status === 429 ? 'rate_limited' : 'upstream_error',
    });
  }

  if (!stream) {
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { throw new UpstreamError('上游返回非 JSON 响应', { status: 502, retryable: true }); }
    return { mode: 'json', json };
  }
  return { mode: 'stream', body: res.body };
}

export async function openaiProbe(cfg) {
  const base = String(cfg.base_url || '').replace(/\/+$/, '');
  const t0 = Date.now();
  const res = await fetch(base + '/models', { headers: { Authorization: `Bearer ${pickOpenAIKey(cfg)}` } });
  await res.text().catch(() => {});
  if (!res.ok) throw new Error(`上游 HTTP ${res.status}`);
  return { latency_ms: Date.now() - t0 };
}

export async function probeChannelRow(row) {
  const cfg = typeof row.config === 'string' ? JSON.parse(row.config || '{}') : (row.config || {});
  if (row.type === 'gzhu-dify') return gzhuProbe(cfg);
  if (row.type === 'openai-compat') return openaiProbe(cfg);
  throw new Error('未知渠道类型：' + row.type);
}
