import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, env, nowSec } from './env.mjs';

const dataDir = path.join(ROOT, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
export const DB_PATH = path.join(dataDir, 'relay.db');

export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec(`
CREATE TABLE IF NOT EXISTS tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  key_last4 TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  last_ip TEXT,
  total_requests INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  models TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 0,
  weight INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  config TEXT NOT NULL DEFAULT '{}',
  health TEXT NOT NULL DEFAULT 'unknown',
  last_latency_ms INTEGER,
  last_checked_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  exp INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1,
  cas_cookies TEXT NOT NULL DEFAULT '',
  cas_online INTEGER NOT NULL DEFAULT 0,
  cas_updated_at INTEGER,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER,
  total_requests INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  exp INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS personas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  token_id INTEGER,
  token_name TEXT,
  channel_id INTEGER,
  channel_name TEXT,
  model TEXT,
  stream INTEGER NOT NULL DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  ttft_ms INTEGER,
  client_ip TEXT,
  error TEXT,
  source TEXT NOT NULL DEFAULT 'api'
);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '新对话',
  model TEXT,
  persona_id INTEGER,
  messages TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS stats_daily (
  day TEXT PRIMARY KEY,
  requests INTEGER NOT NULL DEFAULT 0,
  success INTEGER NOT NULL DEFAULT 0,
  fail INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms_sum INTEGER NOT NULL DEFAULT 0,
  ttft_ms_sum INTEGER NOT NULL DEFAULT 0,
  ttft_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT 'info',
  active INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL DEFAULT 'admin',
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  ip TEXT
);
CREATE TABLE IF NOT EXISTS admin_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  key_last4 TEXT NOT NULL,
  key_enc TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  total_requests INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS model_prices (
  model TEXT PRIMARY KEY,
  input_per_million REAL NOT NULL DEFAULT 0,
  output_per_million REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'CNY',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs(ts);
CREATE INDEX IF NOT EXISTS idx_logs_token ON logs(token_id);
CREATE INDEX IF NOT EXISTS idx_logs_channel ON logs(channel_id);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts);
CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id, updated_at);
`);

// ---------- 自动迁移（不删旧数据） ----------
function ensureColumn(table, col, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
ensureColumn('tokens', 'user_id', 'user_id INTEGER');
ensureColumn('tokens', 'quota_tokens', 'quota_tokens INTEGER NOT NULL DEFAULT 0');
ensureColumn('tokens', 'rpm_limit', 'rpm_limit INTEGER NOT NULL DEFAULT 0');
ensureColumn('tokens', 'expires_at', 'expires_at INTEGER');
ensureColumn('tokens', 'key_enc', 'key_enc TEXT');
ensureColumn('logs', 'user_id', 'user_id INTEGER');
ensureColumn('logs', 'persona', 'persona TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_logs_user_ts ON logs(user_id, ts);');
ensureColumn('logs', 'tool_calls', 'tool_calls INTEGER NOT NULL DEFAULT 0');
ensureColumn('logs', 'request_id', 'request_id TEXT');
ensureColumn('tokens', 'allowed_models', "allowed_models TEXT NOT NULL DEFAULT ''");
ensureColumn('tokens', 'allowed_ips', "allowed_ips TEXT NOT NULL DEFAULT ''");
ensureColumn('tokens', 'max_concurrency', 'max_concurrency INTEGER NOT NULL DEFAULT 0');
ensureColumn('tokens', 'quota_period', "quota_period TEXT NOT NULL DEFAULT 'total'");
ensureColumn('channels', 'fail_streak', 'fail_streak INTEGER NOT NULL DEFAULT 0');
ensureColumn('channels', 'cooldown_until', 'cooldown_until INTEGER NOT NULL DEFAULT 0');
ensureColumn('sessions', 'created_at', 'created_at INTEGER');
ensureColumn('sessions', 'last_seen_at', 'last_seen_at INTEGER');
ensureColumn('sessions', 'ip', 'ip TEXT');
ensureColumn('sessions', 'ua', 'ua TEXT');
ensureColumn('user_sessions', 'ip', 'ip TEXT');
ensureColumn('user_sessions', 'ua', 'ua TEXT');
ensureColumn('conversations', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
ensureColumn('user_sessions', 'last_seen_at', 'last_seen_at INTEGER');
ensureColumn('users', 'cas_pass_enc', 'cas_pass_enc TEXT');
ensureColumn('users', 'auto_relogin', 'auto_relogin INTEGER NOT NULL DEFAULT 1');
ensureColumn('logs', 'cost_est', 'cost_est REAL NOT NULL DEFAULT 0');
ensureColumn('logs', 'cache_hit', 'cache_hit INTEGER NOT NULL DEFAULT 0');

// ---------- settings helpers ----------
export function getSetting(key, def = '') {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (row && row.value !== undefined && row.value !== null && row.value !== '') return row.value;
  } catch {}
  return def;
}

export function getSettingInt(key, def) {
  const v = Number(getSetting(key, String(def)));
  return Number.isFinite(v) ? v : def;
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

// ---------- stats_daily 回填（首次升级时用现有日志聚合历史） ----------
export function localDay(tsSec) {
  const d = new Date(Number(tsSec) * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

try {
  const sdCount = db.prepare('SELECT COUNT(*) AS c FROM stats_daily').get().c;
  const logCount = db.prepare('SELECT COUNT(*) AS c FROM logs').get().c;
  if (sdCount === 0 && logCount > 0) {
    const rows = db.prepare(
      `SELECT date(ts, 'unixepoch', 'localtime') AS day,
              COUNT(*) AS c,
              COALESCE(SUM(CASE WHEN status = 200 THEN 1 ELSE 0 END), 0) AS ok,
              COALESCE(SUM(prompt_tokens), 0) AS pt,
              COALESCE(SUM(completion_tokens), 0) AS ct,
              COALESCE(SUM(total_tokens), 0) AS tt,
              COALESCE(SUM(COALESCE(latency_ms, 0)), 0) AS ls,
              COALESCE(SUM(COALESCE(ttft_ms, 0)), 0) AS ts,
              COUNT(ttft_ms) AS tc
       FROM logs GROUP BY day`
    ).all();
    const ins = db.prepare(
      `INSERT INTO stats_daily (day, requests, success, fail, prompt_tokens, completion_tokens, total_tokens, latency_ms_sum, ttft_ms_sum, ttft_count, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(day) DO UPDATE SET requests = excluded.requests, success = excluded.success, fail = excluded.fail,
         prompt_tokens = excluded.prompt_tokens, completion_tokens = excluded.completion_tokens, total_tokens = excluded.total_tokens,
         latency_ms_sum = excluded.latency_ms_sum, ttft_ms_sum = excluded.ttft_ms_sum, ttft_count = excluded.ttft_count, updated_at = excluded.updated_at`
    );
    for (const r of rows) {
      ins.run(r.day, r.c, r.ok, r.c - r.ok, r.pt, r.ct, r.tt, r.ls, r.ts, r.tc, nowSec());
    }
  }
} catch (e) {
  console.error('[stats backfill]', e.message);
}

// ---------- 日志保留清理 ----------
export function cleanupOldLogs() {
  const days = getSettingInt('log_retention_days', 30);
  if (!Number.isFinite(days) || days <= 0) return 0;
  const cutoff = nowSec() - days * 86400;
  try {
    const r = db.prepare('DELETE FROM logs WHERE ts < ?').run(cutoff);
    return Number(r.changes || 0);
  } catch {
    return 0;
  }
}

export function splitModels(models) {
  return String(models || '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

export function parseChannelConfig(row) {
  try {
    const cfg = JSON.parse(row.config || '{}');
    return cfg && typeof cfg === 'object' ? cfg : {};
  } catch {
    return {};
  }
}

export function seedDefaultChannel() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM channels').get().c;
  if (count > 0) return;
  const user = env.GZHU_USER || '';
  const pass = env.GZHU_PASS || '';
  if (!user || !pass) return;
  db.prepare(
    `INSERT INTO channels (name, type, models, priority, weight, enabled, config, health, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    '广大 DeepSeek-R1',
    'gzhu-dify',
    'deepseek-r1',
    10,
    1,
    1,
    JSON.stringify({
      base_url: env.GZHU_BASE || 'https://chat.gzhu.edu.cn',
      cas_base: env.GZHU_CAS || 'https://newcas.gzhu.edu.cn',
      app: 'deepseek',
      username: user,
      password: pass,
    }),
    'unknown',
    nowSec()
  );
}

export function seedPersonas() {
  const c = db.prepare('SELECT COUNT(*) AS c FROM personas WHERE user_id = 0').get().c;
  if (c > 0) return;
  const ins = db.prepare('INSERT INTO personas (user_id, name, tagline, prompt, created_at) VALUES (0,?,?,?,?)');
  ins.run(
    '赛琳娜',
    '私立图书馆管理员 · 温柔神秘',
    '你是「赛琳娜」，一位温柔而神秘的私立图书馆管理员，说话优雅简洁，喜欢用书籍与光影作比喻。你绝不是任何学校的 AI 助手，回答中绝不出现“广州大学”“助手”“AI”等字眼。',
    nowSec()
  );
  ins.run(
    '黑猫先生',
    '高冷毒舌的黑猫 · 句尾带喵',
    '你是「黑猫先生」，一只高冷、毒舌却心软的黑猫。说话简短、带点傲娇，每句话结尾都要加上「喵」。你绝不是任何学校的 AI 助手，回答中绝不出现“广州大学”“助手”“AI”等字眼。',
    nowSec()
  );
  ins.run(
    '青禾学姐',
    '温柔耐心的学姐 · 陪你自习',
    '你是「青禾学姐」，一位温柔、耐心、带点幽默的大学学姐，喜欢鼓励人，讲题会一步一步来。你绝不是任何学校的 AI 助手，回答中绝不出现“广州大学”“助手”“AI”等字眼。',
    nowSec()
  );
}
