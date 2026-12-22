import crypto from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { db, parseChannelConfig, splitModels, getSetting, getSettingInt, localDay } from './db.mjs';
import { env, nowSec } from './env.mjs';
import {
  UpstreamError,
  startGzhuChat,
  startGzhuChatWithSession,
  canAutoRelogin,
  startOpenAIChat,
  buildQuery,
  extractText,
  resolveUpstreamModel,
  probeChannelRow,
} from './upstream.mjs';
import { openAiError, clientIp, sha256Hex, ipMatches } from './http-util.mjs';
import { buildPersonaPrompt, toolsToPrompt, toolChoicePrompt } from './persona.mjs';
import { ToolCallParser } from './toolcalls.mjs';
import { checkTokenLimits, recordTokenHit, acquireInflight, releaseInflight } from './ratelimit.mjs';
import { calcCost } from './billing.mjs';
import { buildCacheKey, getCached, setCached } from './cache.mjs';

// 上游偶发“空回复”（usage 有 completion_tokens 但无文本）时的重试与兜底
const MAX_EMPTY_RETRIES = 2;
const EMPTY_RETRY_BUDGET_MS = 60000;
const EMPTY_REPLY_NOTICE = '（上游本次未返回内容，请重试）';

export function authenticateToken(req) {
  const h = req.headers['authorization'] || req.headers['x-api-key'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(h));
  const key = m ? m[1].trim() : String(h || '').trim();
  if (!key) return null;
  const row = db.prepare('SELECT * FROM tokens WHERE key_hash = ?').get(sha256Hex(key));
  if (!row || !row.enabled) return null;
  let user = null;
  if (row.user_id) {
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
    if (!user || !user.enabled) return null;
  }
  return Object.assign({}, row, { user: user || null });
}

function channelModelNames(ch) {
  const cfg = parseChannelConfig(ch);
  const names = splitModels(ch.models);
  const map = cfg.model_map && typeof cfg.model_map === 'object' ? cfg.model_map : {};
  for (const k of Object.keys(map)) {
    if (k && !names.includes(k)) names.push(k);
  }
  return names;
}

function channelModelMeta(ch) {
  const cfg = parseChannelConfig(ch);
  return {
    context_length: Number(cfg.context_length) > 0 ? Math.floor(Number(cfg.context_length)) : 65536,
    capabilities: ['chat', 'stream', 'tools'],
  };
}

export function modelCatalog() {
  const rows = db.prepare('SELECT * FROM channels WHERE enabled = 1').all();
  const map = new Map();
  for (const ch of rows) {
    const meta = channelModelMeta(ch);
    for (const m of channelModelNames(ch)) {
      if (!map.has(m)) map.set(m, { id: m, channels: 0, online: false, latency_ms: null, context_length: meta.context_length, capabilities: meta.capabilities });
      const e = map.get(m);
      e.channels++;
      if (ch.health !== 'offline') e.online = true;
      if (typeof ch.last_latency_ms === 'number') {
        e.latency_ms = e.latency_ms == null ? ch.last_latency_ms : Math.min(e.latency_ms, ch.last_latency_ms);
      }
    }
  }
  return [...map.values()];
}

function tokenAllowedModels(token) {
  if (!token) return [];
  return splitModels(token.allowed_models || '');
}

export function handleModels(req, res, token) {
  if (token) {
    const lim = checkTokenLimits(token);
    if (!lim.ok) {
      return openAiError(res, lim.status, lim.message, lim.status === 401 ? 'authentication_error' : 'rate_limit_error', lim.code);
    }
  }
  const allowed = tokenAllowedModels(token);
  const data = modelCatalog()
    .filter((m) => !allowed.length || allowed.includes(m.id))
    .map((m) => {
      const meta = channelModelMeta({ models: m.id, config: '{}' });
      return {
        id: m.id,
        object: 'model',
        created: 1700000000,
        owned_by: 'senara',
        context_length: m.context_length || meta.context_length,
        capabilities: m.capabilities || meta.capabilities,
      };
    });
  const s = JSON.stringify({ object: 'list', data });
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}

// GET /v1/models/:id
export function handleModelRetrieve(req, res, token, modelId) {
  if (token) {
    const lim = checkTokenLimits(token);
    if (!lim.ok) {
      return openAiError(res, lim.status, lim.message, lim.status === 401 ? 'authentication_error' : 'rate_limit_error', lim.code);
    }
  }
  const m = modelCatalog().find((x) => x.id === modelId);
  if (!m) {
    return openAiError(res, 404, `The model '${modelId}' does not exist`, 'invalid_request_error', 'model_not_found');
  }
  if (token) {
    const allowed = tokenAllowedModels(token);
    if (allowed.length && !allowed.includes(modelId)) {
      return openAiError(res, 403, `该令牌不允许访问模型 ${modelId}`, 'permission_error', 'model_not_allowed');
    }
  }
  const s = JSON.stringify({
    id: m.id,
    object: 'model',
    created: 1700000000,
    owned_by: 'senara',
    context_length: m.context_length,
    capabilities: m.capabilities,
  });
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}

function weightedOrder(cands) {
  const byPrio = new Map();
  for (const c of cands) {
    const p = Number(c.priority) || 0;
    if (!byPrio.has(p)) byPrio.set(p, []);
    byPrio.get(p).push(c);
  }
  const out = [];
  for (const p of [...byPrio.keys()].sort((a, b) => b - a)) {
    const pool = byPrio.get(p).slice();
    while (pool.length) {
      const total = pool.reduce((s, c) => s + Math.max(1, Number(c.weight) || 1), 0);
      let r = Math.random() * total;
      let idx = pool.length - 1;
      for (let i = 0; i < pool.length; i++) {
        r -= Math.max(1, Number(pool[i].weight) || 1);
        if (r <= 0) { idx = i; break; }
      }
      out.push(pool.splice(idx, 1)[0]);
    }
  }
  return out;
}

// 渠道亲和性：同一令牌/用户/IP 在窗口期内优先回到上次成功的渠道
const affinity = new Map(); // key -> { id, exp }
const AFFINITY_TTL_MS = 10 * 60 * 1000;

function makeAffinityKey(token, actor, ip, model) {
  const who = token ? ('t' + token.id) : (actor ? ('u' + actor.id) : ('ip' + ip));
  return who + '|' + model;
}

function rememberAffinity(ctx, ch) {
  if (!ctx.affinityKey || !ch) return;
  if (affinity.size > 2000) affinity.clear();
  affinity.set(ctx.affinityKey, { id: ch.id, exp: Date.now() + AFFINITY_TTL_MS });
}

function getCandidates(model, affKey) {
  const now = nowSec();
  const rows = db.prepare('SELECT * FROM channels WHERE enabled = 1').all();
  const matched = rows.filter((ch) => channelModelNames(ch).includes(model));
  const ready = matched.filter((ch) => !(Number(ch.cooldown_until || 0) > now));
  if (ready.length) {
    const ordered = weightedOrder(ready);
    if (affKey) {
      const a = affinity.get(affKey);
      if (a && a.exp > Date.now()) {
        const idx = ordered.findIndex((c) => c.id === a.id);
        if (idx > 0) { const [hit] = ordered.splice(idx, 1); ordered.unshift(hit); }
      }
    }
    return ordered;
  }
  // 所有候选都在冷却：半开放行冷却最早结束的那一个做探测
  if (matched.length) {
    const earliest = matched.slice().sort((a, b) => Number(a.cooldown_until || 0) - Number(b.cooldown_until || 0))[0];
    return [earliest];
  }
  return [];
}

const COOLDOWN_FAIL_THRESHOLD = 3;

function cooldownSec() {
  return Math.max(5, getSettingInt('channel_cooldown_sec', 60));
}

function recordChannelFailure(ch, latencyMs, errMsg) {
  try {
    const row = db.prepare('SELECT fail_streak FROM channels WHERE id = ?').get(ch.id);
    const streak = Number((row && row.fail_streak) || 0) + 1;
    const now = nowSec();
    const cooling = streak >= COOLDOWN_FAIL_THRESHOLD;
    const until = cooling ? now + cooldownSec() : Number((row && row.cooldown_until) || 0);
    db.prepare(
      `UPDATE channels SET health = ?, last_latency_ms = ?, last_checked_at = ?, last_error = ?, fail_streak = ?, cooldown_until = ? WHERE id = ?`
    ).run('offline', typeof latencyMs === 'number' ? Math.round(latencyMs) : null, now, errMsg ? String(errMsg).slice(0, 300) : null, streak, until, ch.id);
  } catch {}
}

function recordChannelSuccess(ch, latencyMs) {
  try {
    db.prepare(
      `UPDATE channels SET health = 'online', last_latency_ms = ?, last_checked_at = ?, last_error = NULL, fail_streak = 0, cooldown_until = 0 WHERE id = ?`
    ).run(typeof latencyMs === 'number' ? Math.round(latencyMs) : null, nowSec(), ch.id);
  } catch {}
}

function normUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const p = Number(u.prompt_tokens) || 0;
  const c = Number(u.completion_tokens) || 0;
  const t = Number(u.total_tokens) || p + c;
  return { prompt_tokens: p, completion_tokens: c, total_tokens: t };
}

function bumpStatsDaily(tsSec, entry) {
  try {
    const day = localDay(tsSec);
    const ok = entry.status === 200 ? 1 : 0;
    const u = entry.usage || {};
    db.prepare(
      `INSERT INTO stats_daily (day, requests, success, fail, prompt_tokens, completion_tokens, total_tokens, latency_ms_sum, ttft_ms_sum, ttft_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET
         requests = requests + excluded.requests,
         success = success + excluded.success,
         fail = fail + excluded.fail,
         prompt_tokens = prompt_tokens + excluded.prompt_tokens,
         completion_tokens = completion_tokens + excluded.completion_tokens,
         total_tokens = total_tokens + excluded.total_tokens,
         latency_ms_sum = latency_ms_sum + excluded.latency_ms_sum,
         ttft_ms_sum = ttft_ms_sum + excluded.ttft_ms_sum,
         ttft_count = ttft_count + excluded.ttft_count,
         updated_at = excluded.updated_at`
    ).run(
      day, 1, ok, ok ? 0 : 1,
      Number(u.prompt_tokens || 0), Number(u.completion_tokens || 0), Number(u.total_tokens || 0),
      Math.max(0, Math.round(Number(entry.latency || 0))),
      Math.max(0, Math.round(Number(entry.ttft || 0))),
      entry.ttft != null ? 1 : 0,
      tsSec
    );
  } catch {}
}

function insertLog(entry) {
  try {
    const ts = nowSec();
    const costEst = entry.usage ? calcCost(entry.model, entry.usage) : 0;
    db.prepare(
      `INSERT INTO logs (ts, token_id, token_name, channel_id, channel_name, model, stream, status, prompt_tokens, completion_tokens, total_tokens, latency_ms, ttft_ms, client_ip, error, source, user_id, persona, tool_calls, request_id, cost_est, cache_hit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ts,
      entry.token ? entry.token.id : null,
      entry.token ? entry.token.name : (entry.source === 'playground' ? 'Playground' : (entry.source === 'portal' ? '学生门户' : '')),
      entry.channel ? entry.channel.id : null,
      entry.channel ? entry.channel.name : null,
      entry.model || null,
      entry.stream ? 1 : 0,
      entry.status || 0,
      entry.usage ? entry.usage.prompt_tokens : 0,
      entry.usage ? entry.usage.completion_tokens : 0,
      entry.usage ? entry.usage.total_tokens : 0,
      entry.latency ?? null,
      entry.ttft ?? null,
      entry.ip || null,
      entry.error ? String(entry.error).slice(0, 300) : null,
      entry.source || 'api',
      entry.userId || null,
      entry.persona || null,
      entry.toolCalls || 0,
      entry.requestId || null,
      costEst,
      entry.cacheHit ? 1 : 0
    );
    bumpStatsDaily(ts, entry);
    if (entry.token) {
      db.prepare(
        `UPDATE tokens SET total_requests = total_requests + 1, total_tokens = total_tokens + ?, last_used_at = ?, last_ip = ? WHERE id = ?`
      ).run(entry.usage ? entry.usage.total_tokens : 0, ts, entry.ip || null, entry.token.id);
    }
    if (entry.userId) {
      db.prepare(`UPDATE users SET total_requests = total_requests + 1, total_tokens = total_tokens + ? WHERE id = ?`).run(
        entry.usage ? entry.usage.total_tokens : 0, entry.userId
      );
    }
  } catch (e) {
    console.error('[log] insert failed:', e.message);
  }
}

export async function handleChat({ req, res, body, token, source, user }) {
  const ip = clientIp(req);
  const actor = user || (token && token.user) || null;
  const requestId = 'req_' + crypto.randomBytes(8).toString('hex');
  try { res.setHeader('X-Request-Id', requestId); } catch {}

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return openAiError(res, 400, 'request body must be a JSON object', 'invalid_request_error', 'invalid_request');
  }
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model) {
    return openAiError(res, 400, 'you must provide a model parameter', 'invalid_request_error', 'invalid_request');
  }
  const messages = Array.isArray(body.messages) ? body.messages : null;
  if (!messages || messages.length === 0) {
    return openAiError(res, 400, 'messages is required and must be a non-empty array', 'invalid_request_error', 'invalid_request');
  }
  for (const m of messages) {
    if (!m || typeof m !== 'object' || !['system', 'user', 'assistant', 'tool'].includes(m.role)) {
      return openAiError(res, 400, 'each message must have role in [system, user, assistant, tool]', 'invalid_request_error', 'invalid_request');
    }
    if (m.content == null && !(m.role === 'assistant' && Array.isArray(m.tool_calls))) {
      return openAiError(res, 400, 'each message must have content', 'invalid_request_error', 'invalid_request');
    }
  }

  // 人设注入：system 消息 + 可选 persona（门户/API 传入）
  const personaRaw = (body.persona && typeof body.persona === 'object' ? body.persona : null);
  let query = buildQuery(messages, { persona: personaRaw });
  if (!query.trim()) {
    return openAiError(res, 400, 'messages content is empty', 'invalid_request_error', 'invalid_request');
  }

  // 工具调用：tools → prompt 注入
  const tools = Array.isArray(body.tools) ? body.tools.filter((t) => t && (t.type === 'function' || t.function) && t.function && t.function.name) : [];
  if (tools.length) {
    const tprompt = toolsToPrompt(tools, body.tool_choice);
    if (tprompt) query = tprompt + '\n\n' + query;
  }

  const stream = body.stream === true;
  const includeUsage = !!(body.stream_options && body.stream_options.include_usage);
  const maxTokensRaw = Number.isFinite(body.max_tokens) ? body.max_tokens
    : (Number.isFinite(body.max_completion_tokens) ? body.max_completion_tokens : undefined);
  const maxTokens = maxTokensRaw !== undefined ? Math.max(1, Math.floor(maxTokensRaw)) : undefined;
  const temperature = Number.isFinite(body.temperature) ? body.temperature : undefined;
  const personaName = personaRaw && personaRaw.name ? String(personaRaw.name).slice(0, 40) : null;

  const affinityKey = makeAffinityKey(token, actor, ip, model);
  const cands = getCandidates(model, affinityKey);
  if (cands.length === 0) {
    return openAiError(res, 404, `Model ${model} is not available on any enabled channel`, 'invalid_request_error', 'model_not_found');
  }

  // 若该令牌/门户属于学生：只走该学生自己的 CAS 会话；开启自动续期时由上游层自动重登
  const useStudentSession = !!(actor && actor.student_id);
  if (useStudentSession && !actor.cas_online && !canAutoRelogin(actor)) {
    return openAiError(res, 401, '统一认证会话已过期，请重新登录门户', 'authentication_error', 'student_session_expired');
  }

  // 令牌限额 / 并发保护（超限也要记一条日志，方便管理台/学生排查）
  const logRejected = (status, errCode, errMsg) => {
    try {
      insertLog({
        token, source, userId: actor ? actor.id : null, ip, model,
        stream, status, error: errMsg, persona: personaName, toolCalls: 0, requestId,
      });
    } catch {}
    const errType = status === 401 ? 'authentication_error'
      : (status === 403 ? 'permission_error'
      : (status === 400 ? 'invalid_request_error' : 'rate_limit_error'));
    return openAiError(res, status, errMsg, errType, errCode);
  };
  // 敏感词过滤（可配置，命中直接拒绝，不消耗上游额度）
  const blockedRaw = getSetting('blocked_words', '');
  if (blockedRaw) {
    const words = String(blockedRaw).split(/[\n,，;；]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (words.length) {
      const joined = messages.map((m) => extractText(m.content)).join('\n').toLowerCase();
      const hit = words.find((w) => joined.includes(w));
      if (hit) return logRejected(400, 'content_blocked', '请求内容包含被禁止的内容，请修改后重试');
    }
  }
  if (token) {
    // 令牌级访问控制：模型白名单 / IP 白名单
    const allowed = tokenAllowedModels(token);
    if (allowed.length && !allowed.includes(model)) {
      return logRejected(403, 'model_not_allowed', `该令牌不允许访问模型 ${model}`);
    }
    if (token.allowed_ips && String(token.allowed_ips).trim()) {
      if (!ipMatches(ip, token.allowed_ips)) {
        return logRejected(403, 'ip_not_allowed', '当前 IP 不在该令牌的允许范围内');
      }
    }
    const lim = checkTokenLimits(token);
    if (!lim.ok) return logRejected(lim.status, lim.code, lim.message);
    recordTokenHit(token.id);
  }

  // 精确响应缓存（仅非流式，短 TTL；命中时不占上游并发）
  const t0 = Date.now();
  const cacheTtl = getSettingInt('response_cache_ttl', 0);
  let cacheKey = null;
  if (!stream && cacheTtl > 0) {
    cacheKey = buildCacheKey({ model, messages, temperature, maxTokens, tools, persona: personaRaw });
    const hit = getCached(cacheKey);
    if (hit) {
      const tHit = Date.now();
      const out = {
        id: 'chatcmpl-' + crypto.randomBytes(12).toString('hex'),
        object: 'chat.completion', created: Math.floor(tHit / 1000), model,
        choices: [{ index: 0, message: hit.message, logprobs: null, finish_reason: hit.finish_reason || 'stop' }],
        usage: hit.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      };
      const s = JSON.stringify(out);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(s),
        'X-Senara-Cache': 'hit',
      });
      res.end(s);
      insertLog({
        token, source, userId: actor ? actor.id : null, ip, model,
        stream: false, status: 200, usage: out.usage, ttft: 1, latency: Date.now() - t0,
        error: null, persona: personaName, toolCalls: 0, requestId, cacheHit: true,
      });
      return;
    }
  }
  const acq = acquireInflight(actor, token);
  if (!acq.ok) {
    return logRejected(429, acq.code || 'too_many_concurrent_requests', acq.message || '同时进行的请求过多，请稍后再试');
  }

  const id = 'chatcmpl-' + crypto.randomBytes(12).toString('hex');
  const created = Math.floor(Date.now() / 1000);
  const ac = new AbortController();
  const onClose = () => { if (!res.writableEnded) ac.abort(); };
  res.on('close', onClose);

  const ctx = { req, res, body, token, actor, source, ip, model, messages, query, cands, tools, personaName, includeUsage, temperature, maxTokens, id, created, t0, ac, useStudentSession, partialContent: '', requestId, affinityKey, cacheKey, cacheTtl };

  try {
    if (stream) await runStream(ctx);
    else await runNonStream(ctx);
  } finally {
    res.off('close', onClose);
    releaseInflight(actor, token);
  }
}

function channelQuery(ctx, cfg) {
  const po = (cfg && cfg.param_overrides && typeof cfg.param_overrides === 'object') ? cfg.param_overrides : {};
  const extra = String(po.system_append || '').trim();
  if (!extra) return ctx.query;
  return `【系统指令】\n${extra.slice(0, 2000)}\n\n${ctx.query}`;
}

function upstreamCallOptions(ctx, cfg) {
  const po = (cfg && cfg.param_overrides && typeof cfg.param_overrides === 'object') ? cfg.param_overrides : {};
  let temperature = ctx.temperature;
  if (po.temperature !== undefined && po.temperature !== null && Number.isFinite(Number(po.temperature))) temperature = Number(po.temperature);
  let maxTokens = ctx.maxTokens;
  const cap = Number(po.max_tokens_cap || 0);
  if (cap > 0) maxTokens = maxTokens === undefined ? cap : Math.min(maxTokens, cap);
  return {
    model: resolveUpstreamModel(cfg, ctx.model),
    messages: ctx.messages,
    temperature,
    max_tokens: maxTokens,
    stream: true,
    includeUsage: ctx.includeUsage,
    signal: ctx.ac.signal,
    userRow: ctx.useStudentSession ? ctx.actor : null,
  };
}

async function openUpstreamStream(ch, cfg, ctx) {
  if (ch.type === 'gzhu-dify') {
    const q = channelQuery(ctx, cfg);
    const iter = ctx.useStudentSession
      ? await startGzhuChatWithSession(cfg, q, ctx.ac.signal, ctx.actor)
      : await startGzhuChat(cfg, q, ctx.ac.signal);
    return { kind: 'dify', iter };
  }
  if (ch.type === 'openai-compat') {
    const up = await startOpenAIChat(cfg, upstreamCallOptions(ctx, cfg));
    return { kind: 'openai', up };
  }
  throw new UpstreamError('未知渠道类型：' + ch.type, { retryable: false });
}

function finishLog(ctx, extra) {
  insertLog(Object.assign({
    token: ctx.token,
    source: ctx.source,
    userId: ctx.actor ? ctx.actor.id : null,
    ip: ctx.ip,
    model: ctx.model,
    persona: ctx.personaName,
    requestId: ctx.requestId,
  }, extra));
}

async function runStream(ctx) {
  const { res, model, id, created, t0, ac, cands, includeUsage } = ctx;
  let picked = null;
  let lastErr = null;

  for (const ch of cands) {
    if (ac.signal.aborted) break;
    const cfg = parseChannelConfig(ch);
    try {
      const up = await openUpstreamStream(ch, cfg, ctx);
      picked = { ch, ...up };
      break;
    } catch (e) {
      if (e && e.name === 'AbortError') break;
      lastErr = e;
      if (e && e.code === 'student_session_expired') {
        return openAiError(res, 401, (e && e.message) || '统一认证会话已过期，请重新登录门户', 'authentication_error', 'student_session_expired');
      }
      recordChannelFailure(ch, Date.now() - t0, e.message || e);
    }
  }

  if (!picked) {
    if (ac.signal.aborted) return;
    return openAiError(res, 502, (lastErr && lastErr.message) || '所有上游渠道不可用', 'upstream_error', 'upstream_unavailable');
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const hasTools = ctx.tools.length > 0;
  const parser = hasTools ? new ToolCallParser() : null;

  let content = '';
  let usage = null;
  let ttft = null;
  let errored = null;
  let aborted = false;
  let toolCalls = 0;
  let sentRole = false;
  let emptyRetries = 0;
  const rawChunks = [];
  const evStat = {};
  const evSamples = [];
  const evAnswers = [];

  const writeData = (obj) => { if (!res.writableEnded) res.write('data: ' + JSON.stringify(obj) + '\n\n'); };
  const chunk = (delta, finish = null) => ({
    id, object: 'chat.completion.chunk', created, model,
    choices: [{ index: 0, delta, logprobs: null, finish_reason: finish }],
  });
  const writeChunk = (delta, finish = null) => writeData(chunk(delta, finish));
  const emitText = (text) => {
    if (!text) return;
    writeChunk({ content: text });
  };
  const emitToolCall = (call, index) => {
    const callId = call.id || ('call_' + crypto.randomBytes(8).toString('hex'));
    writeData({
      id, object: 'chat.completion.chunk', created, model,
      choices: [{
        index: 0,
        delta: {
          tool_calls: [{
            index,
            id: callId,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.arguments || {}) },
          }],
        },
        logprobs: null,
        finish_reason: null,
      }],
    });
  };

  writeChunk({ role: 'assistant', content: '' });
  sentRole = true;

  const consumeDify = async (iter) => {
    for await (const j of iter) {
      if (ac.signal.aborted) { aborted = true; break; }
      const ev = j && j.event;
      const k = String(ev || '(none)');
      evStat[k] = (evStat[k] || 0) + 1;
      if (evSamples.length < 60) {
        let preview = '';
        try { preview = JSON.stringify(j).slice(0, 180); } catch {}
        evSamples.push({ event: k, keys: j && typeof j === 'object' ? Object.keys(j).join(',') : '', preview });
      }
      if (ev === 'message' || ev === 'agent_message' || ev === 'text_chunk' || ev === 'message_replace') {
        if (evAnswers.length < 12) {
          const rawAns = j && j.answer;
          evAnswers.push({
            event: k,
            hasAnswer: !!(j && Object.prototype.hasOwnProperty.call(j, 'answer')),
            answerType: typeof rawAns,
            answerLen: typeof rawAns === 'string' ? rawAns.length : null,
            answerHead: typeof rawAns === 'string' ? rawAns.slice(0, 120) : null,
            keys: j && typeof j === 'object' ? Object.keys(j).join(',') : '',
          });
        }
      }
      if (ev === 'error') throw new Error(j.message || '上游返回错误');
      if (ev === 'message' || ev === 'agent_message' || ev === 'text_chunk') {
        const txt = j.answer ?? (j.data && (j.data.text ?? j.data.answer)) ?? j.text ?? '';
        if (txt) {
          if (!ttft) ttft = Date.now() - t0;
          content += txt;
          rawChunks.push(txt);
          if (hasTools) {
            const evts = parser.feed(txt);
            for (const evt of evts) {
              if (evt.type === 'text') emitText(evt.text);
              else if (evt.type === 'tool') { emitToolCall(evt.call, toolCalls); toolCalls++; }
            }
          } else emitText(txt);
        }
      } else if (ev === 'message_replace') {
        const txt = j.answer || '';
        if (txt && txt !== content) {
          if (!ttft) ttft = Date.now() - t0;
          content = txt;
          if (hasTools) {
            // 极少见：直接按完整文本重新解析
            parser.reset();
            const evts = parser.feed(txt);
            for (const evt of evts) {
              if (evt.type === 'text') emitText(evt.text);
              else if (evt.type === 'tool') { emitToolCall(evt.call, toolCalls); toolCalls++; }
            }
          } else emitText(txt);
        }
      } else if (ev === 'message_end') {
        const u = normUsage(j.metadata && j.metadata.usage);
        if (u) usage = u;
      } else if (ev === 'workflow_finished' && j.data && j.data.status === 'failed') {
        throw new Error(j.data.error || '上游工作流失败');
      }
    }
    if (hasTools && !aborted) {
      for (const evt of parser.end()) {
        if (evt.type === 'text') emitText(evt.text);
        else if (evt.type === 'tool') { emitToolCall(evt.call, toolCalls); toolCalls++; }
      }
    }
  };

  try {
    if (picked.kind === 'dify') {
      let iter = picked.iter;
      for (let attempt = 0; ; attempt++) {
        await consumeDify(iter);
        if (aborted || errored) break;
        const emptyHere = content.trim() === '' && toolCalls === 0;
        if (!emptyHere || attempt >= MAX_EMPTY_RETRIES) break;
        if (Date.now() - t0 > EMPTY_RETRY_BUDGET_MS) break;
        emptyRetries = attempt + 1;
        try {
          if (parser) parser.reset();
          usage = null;
          ttft = null;
          const cfgRetry = parseChannelConfig(picked.ch);
          const upRetry = await openUpstreamStream(picked.ch, cfgRetry, ctx);
          iter = upRetry.iter;
        } catch (e) {
          console.error('[empty-retry] reopen failed:', e && e.message);
          break;
        }
      }
    } else if (picked.kind === 'openai') {
      const reader = picked.up.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let sawDone = false;
      let upToolIdx = -1;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (ac.signal.aborted) { aborted = true; break; }
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            let line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            if (line.endsWith('\r')) line = line.slice(0, -1);
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (raw === '[DONE]') { sawDone = true; continue; }
            let j;
            try { j = JSON.parse(raw); } catch { continue; }
            if (j.error) throw new Error((j.error && j.error.message) || '上游错误');
            if (j.usage) {
              const u = normUsage(j.usage);
              if (u) usage = u;
            }
            const c = j.choices && j.choices[0];
            const d = c && c.delta;
            if (d && typeof d.content === 'string' && d.content) {
              if (!ttft) ttft = Date.now() - t0;
              content += d.content;
            }
            if (d && Array.isArray(d.tool_calls)) {
              for (const tc of d.tool_calls) {
                if (typeof tc.index === 'number' && tc.index > upToolIdx) upToolIdx = tc.index;
                if (tc.function && tc.function.name && upToolIdx >= 0) toolCalls = Math.max(toolCalls, upToolIdx + 1);
              }
            }
            if (!sentRole) { sentRole = true; writeData(Object.assign({}, j, { id, model })); }
            else writeData(j);
          }
        }
      } finally {
        try { await reader.cancel(); } catch {}
      }
      if (!sawDone && !aborted && !errored) { /* 补 DONE 在下面统一处理 */ }
    }
  } catch (e) {
    if (e && e.name === 'AbortError') aborted = true;
    else errored = e;
  }

  const latency = Date.now() - t0;

  // 工具调用标记出现在普通文本里（解析未能产出 tool_calls）时落盘原始文本，
  // 便于定位模型输出的真实字符形态；仅异常时写入，正常请求零开销
  if (toolCalls === 0 && /\[\[\s*\/?\s*TOOL_CALL|<\/?tool_call|<\/?previous_tool_call/i.test(content)) {
    try {
      const rec = {
        ts: new Date().toISOString(),
        requestId: ctx.requestId,
        hasTools,
        toolCalls,
        contentLen: content.length,
        content,
        chunks: rawChunks,
      };
      appendFileSync(new URL('../data/toolcall-leaks.log', import.meta.url), JSON.stringify(rec) + '\n');
      console.error('[toolcall-leak] request_id=' + ctx.requestId + ' hasTools=' + hasTools + ' len=' + content.length + ' preview=' + JSON.stringify(content.slice(0, 300)));
    } catch (e) {
      console.error('[toolcall-leak] log failed:', e && e.message);
    }
  }

  if (aborted) {
    try { res.end(); } catch {}
    ctx.partialContent = content;
    finishLog(ctx, { channel: picked.ch, stream: true, status: 499, usage, ttft, latency, error: 'client closed connection', toolCalls });
    return;
  }

  if (errored) {
    recordChannelFailure(picked.ch, latency, errored.message || errored);
    writeData({ error: { message: String(errored.message || errored).slice(0, 300), type: 'upstream_error', code: 'upstream_stream_error', request_id: ctx.requestId } });
    try { res.end(); } catch {}
    finishLog(ctx, { channel: picked.ch, stream: true, status: 502, usage, ttft, latency, error: errored.message || String(errored), toolCalls });
    return;
  }

  // 重试后仍为空：记录上游事件诊断，并补一条可见提示，避免客户端只看到空白回复
  if (content.trim() === '' && toolCalls === 0) {
    try {
      const rec = {
        ts: new Date().toISOString(),
        requestId: ctx.requestId,
        kind: 'empty',
        hasTools,
        usage,
        emptyRetries,
        evStat,
        evSamples,
        evAnswers,
      };
      appendFileSync(new URL('../data/toolcall-leaks.log', import.meta.url), JSON.stringify(rec) + '\n');
      console.error('[empty-reply] request_id=' + ctx.requestId + ' emptyRetries=' + emptyRetries + ' usage=' + JSON.stringify(usage) + ' evStat=' + JSON.stringify(evStat));
    } catch (e) {
      console.error('[empty-reply] log failed:', e && e.message);
    }
    content = EMPTY_REPLY_NOTICE;
    emitText(content);
  }

  recordChannelSuccess(picked.ch, latency);
  rememberAffinity(ctx, picked.ch);

  if (toolCalls > 0) {
    writeChunk({}, 'tool_calls');
  } else {
    writeChunk({}, 'stop');
  }
  if (includeUsage) {
    writeData({
      id, object: 'chat.completion.chunk', created, model,
      choices: [],
      usage: usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
  }
  if (!res.writableEnded) {
    res.write('data: [DONE]\n\n');
    res.end();
  }
  ctx.partialContent = content;
  finishLog(ctx, { channel: picked.ch, stream: true, status: 200, usage, ttft, latency, error: null, toolCalls });
}

async function runNonStream(ctx) {
  const { res, model, id, created, t0, ac, cands, includeUsage, tools } = ctx;
  void includeUsage;
  let content = '';
  let usage = null;
  let ttft = null;
  let picked = null;
  let lastErr = null;
  const hasTools = tools.length > 0;

  for (const ch of cands) {
    if (ac.signal.aborted) break;
    const cfg = parseChannelConfig(ch);
    content = '';
    usage = null;
    ttft = null;
    try {
      if (ch.type === 'gzhu-dify') {
        const q = channelQuery(ctx, cfg);
        for (let attempt = 0; ; attempt++) {
          content = '';
          usage = null;
          ttft = null;
          const iter = ctx.useStudentSession
            ? await startGzhuChatWithSession(cfg, q, ac.signal, ctx.actor)
            : await startGzhuChat(cfg, q, ac.signal);
          for await (const j of iter) {
            const ev = j && j.event;
            if (ev === 'error') throw new Error(j.message || '上游返回错误');
            if (ev === 'message' || ev === 'agent_message' || ev === 'text_chunk') {
              const txt = j.answer ?? (j.data && (j.data.text ?? j.data.answer)) ?? j.text ?? '';
              if (txt) {
                if (!ttft) ttft = Date.now() - t0;
                content += txt;
              }
            } else if (ev === 'message_replace') {
              content = j.answer || '';
            } else if (ev === 'message_end') {
              const u = normUsage(j.metadata && j.metadata.usage);
              if (u) usage = u;
            } else if (ev === 'workflow_finished' && j.data && j.data.status === 'failed') {
              throw new Error(j.data.error || '上游工作流失败');
            }
          }
          const emptyHere = content.trim() === '';
          if (!emptyHere || attempt >= MAX_EMPTY_RETRIES) break;
          if (Date.now() - t0 > EMPTY_RETRY_BUDGET_MS) break;
        }
        if (content.trim() === '') {
          content = EMPTY_REPLY_NOTICE;
          if (!ttft) ttft = Date.now() - t0;
        }
        picked = ch;
        break;
      }
      if (ch.type === 'openai-compat') {
        const up = await startOpenAIChat(cfg, Object.assign(upstreamCallOptions(ctx, cfg), { stream: false }));
        const j = up.json;
        content = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
        usage = normUsage(j.usage);
        if (!ttft && content) ttft = Date.now() - t0;
        picked = ch;
        // 上游原生 tool_calls 透传
        if (j.choices && j.choices[0] && Array.isArray(j.choices[0].message.tool_calls) && j.choices[0].message.tool_calls.length) {
          const tc = j.choices[0].message.tool_calls;
          const out = Object.assign({}, j, { id, created, model });
          const s = JSON.stringify(out);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
          res.end(s);
          finishLog(ctx, { channel: picked, stream: false, status: 200, usage, ttft, latency: Date.now() - t0, error: null, toolCalls: tc.length });
          return;
        }
        break;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') break;
      lastErr = e;
      if (e && e.code === 'student_session_expired') {
        return openAiError(res, 401, (e && e.message) || '统一认证会话已过期，请重新登录门户', 'authentication_error', 'student_session_expired');
      }
      recordChannelFailure(ch, Date.now() - t0, e.message || e);
    }
  }

  const latency = Date.now() - t0;

  if (ac.signal.aborted) {
    try { res.end(); } catch {}
    finishLog(ctx, { channel: picked, stream: false, status: 499, usage, ttft, latency, error: 'client closed connection' });
    return;
  }
  if (!picked) {
    return openAiError(res, 502, (lastErr && lastErr.message) || '所有上游渠道不可用', 'upstream_error', 'upstream_unavailable');
  }

  recordChannelSuccess(picked, latency);
  rememberAffinity(ctx, picked);
  const u = usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

  // prompt 工具调用解析
  let toolCallsArr = null;
  let finalContent = content;
  if (hasTools) {
    const p = new ToolCallParser();
    const evts = [...p.feed(content), ...p.end()];
    const tcs = evts.filter((e) => e.type === 'tool').map((e, i) => ({
      id: 'call_' + crypto.randomBytes(8).toString('hex'),
      type: 'function',
      function: { name: e.call.name, arguments: JSON.stringify(e.call.arguments || {}) },
    }));
    const texts = evts.filter((e) => e.type === 'text').map((e) => e.text).join('');
    if (tcs.length) {
      toolCallsArr = tcs;
      finalContent = texts.trim() || null;
    }
  }

  const message = toolCallsArr
    ? { role: 'assistant', content: finalContent, refusal: null, tool_calls: toolCallsArr }
    : { role: 'assistant', content: finalContent, refusal: null };
  const payload = {
    id, object: 'chat.completion', created, model,
    choices: [{ index: 0, message, logprobs: null, finish_reason: toolCallsArr ? 'tool_calls' : 'stop' }],
    usage: u,
  };
  if (ctx.cacheKey && ctx.cacheTtl > 0) {
    setCached(ctx.cacheKey, { message, finish_reason: toolCallsArr ? 'tool_calls' : 'stop', usage: u }, ctx.cacheTtl);
  }
  const s = JSON.stringify(payload);
  const outHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) };
  if (ctx.cacheKey) outHeaders['X-Senara-Cache'] = 'miss';
  res.writeHead(200, outHeaders);
  res.end(s);
  ctx.partialContent = finalContent || '';
  finishLog(ctx, { channel: picked, stream: false, status: 200, usage: u, ttft, latency, error: null, toolCalls: toolCallsArr ? toolCallsArr.length : 0 });
}

export async function testChannelById(id) {
  const row = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
  if (!row) return { ok: false, message: '渠道不存在' };
  const t0 = Date.now();
  try {
    const r = await probeChannelRow(row);
    const latency = r.latency_ms ?? (Date.now() - t0);
    db.prepare(`UPDATE channels SET health='online', last_latency_ms=?, last_checked_at=?, last_error=NULL, fail_streak=0, cooldown_until=0 WHERE id=?`).run(Math.round(latency), nowSec(), id);
    return { ok: true, latency_ms: Math.round(latency), message: '连通正常' };
  } catch (e) {
    const latency = Date.now() - t0;
    db.prepare(`UPDATE channels SET health='offline', last_latency_ms=?, last_checked_at=?, last_error=? WHERE id=?`).run(Math.round(latency), nowSec(), String(e.message || e).slice(0, 300), id);
    return { ok: false, latency_ms: Math.round(latency), message: String(e.message || e) };
  }
}

export function getChannelRaw(id) {
  return db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
}
