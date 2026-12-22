import crypto from 'node:crypto';

// 精确匹配响应缓存（仅非流式请求，短 TTL，小容量 LRU）
const store = new Map(); // key -> { exp, payload }
const MAX_ENTRIES = 300;

export function buildCacheKey({ model, messages, temperature, maxTokens, tools, persona }) {
  try {
    const norm = {
      model: model || '',
      messages: (messages || []).map((m) => ({ role: m.role, content: m.content, tool_calls: m.tool_calls, tool_call_id: m.tool_call_id })),
      temperature: temperature === undefined ? null : temperature,
      maxTokens: maxTokens === undefined ? null : maxTokens,
      tools: tools || null,
      persona: persona ? { name: persona.name || '', prompt: persona.prompt || '' } : null,
    };
    return crypto.createHash('sha256').update(JSON.stringify(norm)).digest('hex');
  } catch {
    return null;
  }
}

export function getCached(key) {
  if (!key) return null;
  const e = store.get(key);
  if (!e) return null;
  if (e.exp < Date.now()) { store.delete(key); return null; }
  // LRU 触达
  store.delete(key);
  store.set(key, e);
  return e.payload;
}

export function setCached(key, payload, ttlSec) {
  if (!key || !ttlSec || ttlSec <= 0) return;
  if (store.has(key)) store.delete(key);
  while (store.size >= MAX_ENTRIES) {
    const first = store.keys().next().value;
    store.delete(first);
  }
  store.set(key, { exp: Date.now() + ttlSec * 1000, payload });
}

export function cacheStats() {
  return { entries: store.size, max: MAX_ENTRIES };
}
