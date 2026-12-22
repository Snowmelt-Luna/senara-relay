import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { env, ROOT } from './src/env.mjs';
import { db, seedDefaultChannel, seedPersonas, cleanupOldLogs } from './src/db.mjs';
import { handleApi } from './src/admin.mjs';
import { authenticateToken, handleChat, handleModels, handleModelRetrieve, testChannelById } from './src/relay.mjs';
import { sendJson, openAiError, readBody, clientIp, ipMatches } from './src/http-util.mjs';
import {
  anthropicToOpenAI, createAnthropicSink,
  responsesToOpenAI, createResponsesSink,
  estimateTokensFromText,
} from './src/protocols.mjs';
import { cacheStats } from './src/cache.mjs';
import { checkAlerts } from './src/alerts.mjs';

const PORT = Number(env.PORT || 9000);
const HOST = env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(ROOT, 'public');
const ASSETS_DIR = path.join(PUBLIC_DIR, 'assets');

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
};

const HTML_CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

async function serveFile(res, file, { html = false, longCache = false } = {}) {
  let stat;
  try { stat = await fsp.stat(file); } catch { return false; }
  if (!stat.isFile()) return false;
  const data = await fsp.readFile(file);
  const ext = path.extname(file).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': html ? 'no-store' : (longCache ? 'public, max-age=86400' : 'no-cache'),
  };
  if (html) {
    headers['Content-Security-Policy'] = HTML_CSP;
    headers['X-Frame-Options'] = 'DENY';
  }
  res.writeHead(200, headers);
  res.end(data);
  return true;
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (pathname === '/' || pathname === '/index.html') {
    return serveFile(res, path.join(PUBLIC_DIR, 'index.html'), { html: true });
  }
  if (pathname === '/login' || pathname === '/login/' || pathname === '/login.html') {
    return serveFile(res, path.join(PUBLIC_DIR, 'login.html'), { html: true });
  }
  if (pathname === '/app' || pathname === '/app/') {
    return serveFile(res, path.join(PUBLIC_DIR, 'app.html'), { html: true });
  }
  if (pathname === '/portal' || pathname === '/portal/') {
    return serveFile(res, path.join(PUBLIC_DIR, 'portal.html'), { html: true });
  }
  if (pathname === '/favicon.ico') {
    return serveFile(res, path.join(PUBLIC_DIR, 'assets', 'favicon.svg'));
  }
  if (pathname === '/manifest.webmanifest') {
    return serveFile(res, path.join(PUBLIC_DIR, 'manifest.webmanifest'));
  }
  if (pathname === '/sw.js') {
    return serveFile(res, path.join(PUBLIC_DIR, 'sw.js'));
  }
  if (pathname.startsWith('/assets/')) {
    let rel;
    try { rel = decodeURIComponent(pathname.slice('/assets/'.length)); } catch { return false; }
    if (!rel || rel.includes('\0')) return false;
    const file = path.resolve(ASSETS_DIR, rel);
    if (!file.startsWith(ASSETS_DIR + path.sep) && file !== ASSETS_DIR) return false;
    return serveFile(res, file, { longCache: path.extname(file) === '.woff2' });
  }
  return false;
}

function withV1Headers(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Request-Id, x-api-key, anthropic-version, anthropic-beta');
  res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, X-Senara-Cache');
  res.setHeader('Access-Control-Max-Age', '86400');
}

async function handleV1(req, res, url) {
  withV1Headers(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  const p = url.pathname;
  const ipBlocked = (token) => {
    if (token && token.allowed_ips && String(token.allowed_ips).trim() && !ipMatches(clientIp(req), token.allowed_ips)) {
      openAiError(res, 403, '当前 IP 不在该令牌的允许范围内', 'permission_error', 'ip_not_allowed');
      return true;
    }
    return false;
  };
  if (p === '/v1/models' || p === '/v1/models/') {
    if (req.method !== 'GET') return openAiError(res, 405, 'Method not allowed', 'invalid_request_error', 'method_not_allowed');
    const token = authenticateToken(req);
    if (!token) return openAiError(res, 401, 'Invalid API key provided', 'invalid_request_error', 'invalid_api_key');
    if (ipBlocked(token)) return;
    return handleModels(req, res, token);
  }
  let mm = /^\/v1\/models\/([^/]+)$/.exec(p);
  if (mm) {
    if (req.method !== 'GET') return openAiError(res, 405, 'Method not allowed', 'invalid_request_error', 'method_not_allowed');
    const token = authenticateToken(req);
    if (!token) return openAiError(res, 401, 'Invalid API key provided', 'invalid_request_error', 'invalid_api_key');
    if (ipBlocked(token)) return;
    let mid;
    try { mid = decodeURIComponent(mm[1]); } catch { mid = mm[1]; }
    return handleModelRetrieve(req, res, token, mid);
  }
  if (p === '/v1/chat/completions') {
    if (req.method !== 'POST') return openAiError(res, 405, 'Method not allowed', 'invalid_request_error', 'method_not_allowed');
    const token = authenticateToken(req);
    if (!token) return openAiError(res, 401, 'Invalid API key provided', 'invalid_request_error', 'invalid_api_key');
    const body = await readBody(req);
    return await handleChat({ req, res, body, token, source: 'api' });
  }

  // ---------- Anthropic Messages 兼容 ----------
  const anthropicErr = (status, type, message) => {
    if (res.headersSent) { try { res.end(); } catch {} return; }
    const s = JSON.stringify({ type: 'error', error: { type, message } });
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
    res.end(s);
  };
  if (p === '/v1/messages/count_tokens') {
    if (req.method !== 'POST') return anthropicErr(405, 'invalid_request_error', 'method not allowed');
    const token = authenticateToken(req);
    if (!token) return anthropicErr(401, 'authentication_error', 'invalid x-api-key');
    if (token.allowed_ips && String(token.allowed_ips).trim() && !ipMatches(clientIp(req), token.allowed_ips)) {
      return anthropicErr(403, 'permission_error', '当前 IP 不在该令牌的允许范围内');
    }
    const body = await readBody(req);
    const oa = anthropicToOpenAI(body && typeof body === 'object' ? body : {});
    const s = JSON.stringify({ input_tokens: estimateTokensFromText(JSON.stringify(oa.messages)) });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
    return res.end(s);
  }
  if (p === '/v1/messages') {
    if (req.method !== 'POST') return anthropicErr(405, 'invalid_request_error', 'method not allowed');
    const token = authenticateToken(req);
    if (!token) return anthropicErr(401, 'authentication_error', 'invalid x-api-key');
    if (token.allowed_ips && String(token.allowed_ips).trim() && !ipMatches(clientIp(req), token.allowed_ips)) {
      return anthropicErr(403, 'permission_error', '当前 IP 不在该令牌的允许范围内');
    }
    const raw = await readBody(req);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return anthropicErr(400, 'invalid_request_error', 'request body must be a JSON object');
    if (!raw.model) return anthropicErr(400, 'invalid_request_error', 'model: Field required');
    if (!Array.isArray(raw.messages) || !raw.messages.length) return anthropicErr(400, 'invalid_request_error', 'messages: Field required');
    const oa = anthropicToOpenAI(raw);
    const sink = createAnthropicSink(res, { model: oa.model });
    return await handleChat({ req, res: sink, body: oa, token, source: 'api' });
  }

  // ---------- OpenAI Responses API 兼容 ----------
  if (p === '/v1/responses') {
    if (req.method !== 'POST') return openAiError(res, 405, 'Method not allowed', 'invalid_request_error', 'method_not_allowed');
    const token = authenticateToken(req);
    if (!token) return openAiError(res, 401, 'Invalid API key provided', 'invalid_request_error', 'invalid_api_key');
    if (ipBlocked(token)) return;
    const raw = await readBody(req);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return openAiError(res, 400, 'request body must be a JSON object', 'invalid_request_error', 'invalid_request');
    if (!raw.model) return openAiError(res, 400, 'you must provide a model parameter', 'invalid_request_error', 'invalid_request');
    const oa = responsesToOpenAI(raw);
    if (!oa.messages.length) return openAiError(res, 400, 'input is required', 'invalid_request_error', 'invalid_request');
    const sink = createResponsesSink(res, {
      model: oa.model,
      instructions: typeof raw.instructions === 'string' ? raw.instructions : null,
      temperature: Number.isFinite(raw.temperature) ? raw.temperature : 1,
      tool_choice: raw.tool_choice || 'auto',
      tools: Array.isArray(raw.tools) ? raw.tools : [],
    });
    return await handleChat({ req, res: sink, body: oa, token, source: 'api' });
  }
  return openAiError(res, 404, `Unknown endpoint: ${req.method} ${p}`, 'invalid_request_error', 'not_found');
}

function promEscape(v) {
  return String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

function buildMetrics() {
  const now = new Date();
  const todayStart = Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
  const total = db.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(total_tokens), 0) AS tk, COALESCE(SUM(cost_est), 0) AS cost FROM logs').get();
  const today = db.prepare(
    `SELECT COUNT(*) AS c, COALESCE(SUM(CASE WHEN status = 200 THEN 1 ELSE 0 END), 0) AS ok,
            COALESCE(SUM(total_tokens), 0) AS tk, COALESCE(SUM(cost_est), 0) AS cost
     FROM logs WHERE ts >= ?`
  ).get(todayStart);
  const active = db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM logs WHERE ts >= ? AND user_id IS NOT NULL').get(todayStart).c;
  const errors5m = db.prepare('SELECT COUNT(*) AS c FROM logs WHERE ts >= ? AND status >= 500').get(Math.floor(Date.now() / 1000) - 300).c;
  const chs = db.prepare('SELECT id, name, type, health, last_latency_ms, cooldown_until, fail_streak FROM channels').all();
  const nowSec = Math.floor(Date.now() / 1000);
  const L = [];
  L.push('# HELP senara_up Service is up (1 = yes)');
  L.push('# TYPE senara_up gauge');
  L.push('senara_up 1');
  L.push('# HELP senara_uptime_seconds Process uptime');
  L.push('# TYPE senara_uptime_seconds gauge');
  L.push(`senara_uptime_seconds ${Math.floor(process.uptime())}`);
  L.push('# HELP senara_requests_total Total logged requests');
  L.push('# TYPE senara_requests_total counter');
  L.push(`senara_requests_total ${Number(total.c || 0)}`);
  L.push('# HELP senara_tokens_total Total logged tokens');
  L.push('# TYPE senara_tokens_total counter');
  L.push(`senara_tokens_total ${Number(total.tk || 0)}`);
  L.push('# HELP senara_requests_today Requests since local midnight');
  L.push('# TYPE senara_requests_today gauge');
  L.push(`senara_requests_today ${Number(today.c || 0)}`);
  L.push('# HELP senara_requests_success_today Successful requests since local midnight');
  L.push('# TYPE senara_requests_success_today gauge');
  L.push(`senara_requests_success_today ${Number(today.ok || 0)}`);
  L.push('# HELP senara_tokens_today Tokens since local midnight');
  L.push('# TYPE senara_tokens_today gauge');
  L.push(`senara_tokens_today ${Number(today.tk || 0)}`);
  L.push('# HELP senara_cost_today Estimated cost since local midnight');
  L.push('# TYPE senara_cost_today gauge');
  L.push(`senara_cost_today ${Number(today.cost || 0)}`);
  L.push('# HELP senara_active_students_today Active students today');
  L.push('# TYPE senara_active_students_today gauge');
  L.push(`senara_active_students_today ${Number(active || 0)}`);
  L.push('# HELP senara_errors_5m Server errors (5xx) in the last 5 minutes');
  L.push('# TYPE senara_errors_5m gauge');
  L.push(`senara_errors_5m ${Number(errors5m || 0)}`);
  L.push('# HELP senara_response_cache_entries Entries in exact-match response cache');
  L.push('# TYPE senara_response_cache_entries gauge');
  L.push(`senara_response_cache_entries ${cacheStats().entries}`);
  L.push('# HELP senara_channel_state Channel state (1 = current)');
  L.push('# TYPE senara_channel_state gauge');
  for (const ch of chs) {
    const state = Number(ch.cooldown_until || 0) > nowSec ? 'cooldown' : (ch.health === 'online' ? 'online' : (ch.health === 'offline' ? 'offline' : 'unknown'));
    L.push(`senara_channel_state{channel="${promEscape(ch.name)}",type="${promEscape(ch.type)}",state="${state}"} 1`);
    L.push(`senara_channel_latency_ms{channel="${promEscape(ch.name)}"} ${Number(ch.last_latency_ms || 0)}`);
    L.push(`senara_channel_fail_streak{channel="${promEscape(ch.name)}"} ${Number(ch.fail_streak || 0)}`);
  }
  return L.join('\n') + '\n';
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    res.writeHead(400);
    return res.end('bad request');
  }

  try {
    if (url.pathname === '/healthz') {
      const hasOnline = db.prepare("SELECT COUNT(*) AS c FROM channels WHERE enabled = 1 AND health = 'online'").get().c > 0;
      const s = JSON.stringify({ ok: true, online: hasOnline, uptime_s: Math.floor(process.uptime()), ts: Math.floor(Date.now() / 1000) });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s), 'Cache-Control': 'no-store' });
      return res.end(s);
    }
    if (url.pathname === '/metrics') {
      const text = buildMetrics();
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' });
      return res.end(text);
    }
    if (url.pathname === '/v1' || url.pathname.startsWith('/v1/')) {
      return await handleV1(req, res, url);
    }
    if (url.pathname.startsWith('/api/')) {
      return await handleApi(req, res, url);
    }
    if (await serveStatic(req, res, url.pathname)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  } catch (e) {
    const status = e && e.status ? e.status : 500;
    if (!res.headersSent) {
      if (url.pathname.startsWith('/v1/')) {
        openAiError(res, status, e && e.expose ? e.message : (status === 500 ? 'Internal Server Error' : String(e.message || 'error')), 'invalid_request_error', status === 413 ? 'payload_too_large' : null);
      } else {
        sendJson(res, status, { ok: false, error: e && e.expose ? e.message : '服务器内部错误' });
      }
    } else {
      try { res.end(); } catch {}
    }
    if (status >= 500) console.error('[error]', req.method, req.url, e && e.stack ? e.stack : e);
  }
});

seedDefaultChannel();
seedPersonas();

// ---- background health check (every 5 minutes) ----
async function healthTick() {
  try {
    const rows = db.prepare('SELECT id FROM channels WHERE enabled = 1').all();
    for (const r of rows) {
      try { await testChannelById(r.id); } catch {}
    }
  } catch (e) {
    console.error('[health]', e.message);
  }
  try { await checkAlerts(); } catch (e) { console.error('[alerts]', e.message); }
}

server.listen(PORT, HOST, () => {
  console.log(`[senara] listening on http://${HOST}:${PORT}`);
  // 日志保留清理：启动后与每 6 小时
  const runCleanup = () => {
    try {
      const n = cleanupOldLogs();
      if (n > 0) console.log(`[retention] pruned ${n} old log rows`);
    } catch (e) { console.error('[retention]', e.message); }
  };
  setTimeout(runCleanup, 15000).unref();
  setInterval(runCleanup, 6 * 60 * 60 * 1000).unref();
  setTimeout(() => { healthTick(); }, 8000).unref();
  setInterval(() => { healthTick(); }, 5 * 60 * 1000).unref();
});

server.on('error', (e) => {
  console.error('[server error]', e && e.message ? e.message : e);
  process.exit(1);
});

process.on('unhandledRejection', (e) => {
  console.error('[unhandledRejection]', e && e.stack ? e.stack : e);
});
