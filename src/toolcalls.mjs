// ============================================================
// 流式工具调用解析器
// 主标记：[[TOOL_CALL]]{"name":"x","arguments":{...}}[[/TOOL_CALL]]
// 兼容：
//   - 单括号 [TOOL_CALL] / [/TOOL_CALL]
//   - 旧 <tool_call> / </tool_call>
//   - 模型仿写对话历史时误用的结束标记（</previous_tool_call>、[[/tool_call]] 等）
//   - 结束标记缺失：JSON 对象一闭合就立即产出工具调用
//   - 同一标签内连续多个 JSON 调用 / JSON 数组
//   - <function=x>...</function> / <parameter=a>1</parameter>
//   - 非法 JSON 降级为文本
// 对模型手写的瑕疵 JSON（字符串内字面换行、未转义引号、尾随逗号等）
// 优先经 json-lenient.mjs 宽松修复后再解析，修不动才降级为文本
// ============================================================

import { parseJsonLenient } from './json-lenient.mjs';

export const TOOL_CALL_OPEN = '[[TOOL_CALL]]';
export const TOOL_CALL_CLOSE = '[[/TOOL_CALL]]';

const OPEN_TOKENS = ['[[TOOL_CALL]]', '<tool_call>', '[TOOL_CALL]'];
const CLOSE_TOKENS = [
  '[[/TOOL_CALL]]',
  '[[/tool_call]]',
  '</previous_tool_call>',
  '[/TOOL_CALL]',
  '</tool_call>',
  '[/tool_call]',
];
const ALL_TOKENS = [...OPEN_TOKENS, ...CLOSE_TOKENS];

function stripFence(s) {
  let t = String(s || '').trim();
  t = t.replace(/^```[a-zA-Z0-9_-]*\s*/, '').replace(/```\s*$/, '').trim();
  return t;
}

function extractJsonObject(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const candidates = [s];
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i >= 0 && j > i) candidates.push(s.slice(i, j + 1));
  for (const c of candidates) {
    try {
      const o = JSON.parse(c);
      if (o && typeof o === 'object' && !Array.isArray(o)) return o;
    } catch {}
    const o = parseJsonLenient(c);
    if (o && typeof o === 'object' && !Array.isArray(o)) return o;
  }
  return null;
}

function isToolPayload(v) {
  if (!v || typeof v !== 'object') return false;
  if (Array.isArray(v)) return v.some((item) => callFromObject(item));
  return !!callFromObject(v);
}

// 先严格解析，失败再宽松修复；成功返回对象/数组，失败返回 null
function parseJsonStrictThenLenient(raw) {
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === 'object') return v;
  } catch {}
  const v = parseJsonLenient(raw);
  return v && typeof v === 'object' ? v : null;
}

// 宽松定位：字符串里未转义引号会让严格扫描算错括号深度，
// 此时从后往前尝试以 '}' / ']' 结尾的切片，返回第一个能宽松解析出
// 工具调用结构的切片长度；找不到返回 -1（流式场景下继续等待后续分片）
function findLenientJsonEnd(buf) {
  const open = buf[0];
  if (open !== '{' && open !== '[') return -1;
  const close = open === '{' ? '}' : ']';
  let tried = 0;
  for (let i = buf.length - 1; i > 0 && tried < 60; i--) {
    if (buf[i] !== close) continue;
    tried++;
    const sliceEnd = i + 1;
    const parsed = parseJsonLenient(buf.slice(0, sliceEnd));
    if (!parsed || typeof parsed !== 'object') continue;
    if (Array.isArray(parsed)) {
      if (parsed.some((item) => callFromObject(item))) return sliceEnd;
    } else if (callFromObject(parsed)) {
      return sliceEnd;
    }
  }
  return -1;
}

function parseParameterTags(body) {
  const args = {};
  const re = /<parameter\s*=\s*["']?([^"'\s>]+)["']?\s*>([\s\S]*?)(?:<\/parameter>|$)/gi;
  let m = null;
  let any = false;
  while ((m = re.exec(body))) {
    any = true;
    const k = m[1].trim();
    let v = m[2].trim();
    if (/^(?:\{[\s\S]*\}|\[[\s\S]*\]|true|false|null|-?\d+(?:\.\d+)?)$/.test(v)) {
      try { v = JSON.parse(v); } catch {}
    }
    args[k] = v;
  }
  return any ? args : null;
}

function parseArgsBody(body) {
  const s = stripFence(body);
  const obj = extractJsonObject(s);
  if (obj) return obj;
  const params = parseParameterTags(s);
  if (params) return params;
  return {};
}

function normalizeCall(name, rawArgs) {
  if (!name || typeof name !== 'string') return null;
  let args = rawArgs;
  if (typeof args === 'string') {
    const obj = extractJsonObject(stripFence(args));
    args = obj || (args.trim() ? { _raw: args.trim() } : {});
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
  return { name: name.trim().slice(0, 64), arguments: args };
}

function callFromObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const name = obj.name || obj.function || obj.tool || obj.tool_name;
  let args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.input;
  if (args === undefined) {
    const rest = Object.assign({}, obj);
    delete rest.name;
    delete rest.function;
    delete rest.tool;
    delete rest.tool_name;
    args = rest;
  }
  const fnName = typeof name === 'object' && name ? (name.name || '') : name;
  return normalizeCall(fnName, args);
}

// 从 s[start]（'{' 或 '['）开始扫描一个完整 JSON 值的结束位置（不含），未闭合返回 -1
function scanJsonValueEnd(s, start) {
  const open = s[start];
  if (open !== '{' && open !== '[') return -1;
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

// 单括号变体在流式场景下可能只是双括号标记 [[...]] 尚未收全时的前缀，
// 若紧邻前一个字符是 '[' 则跳过，避免提前按单括号匹配并漏出多余的 ']'。
const SINGLE_BRACKET_TOKENS = new Set(['[TOOL_CALL]', '[/TOOL_CALL]', '[/tool_call]']);

function findEarliestToken(buf, tokens) {
  let best = null;
  for (const t of tokens) {
    let from = 0;
    for (;;) {
      const i = buf.indexOf(t, from);
      if (i < 0) break;
      if (SINGLE_BRACKET_TOKENS.has(t) && i > 0 && buf[i - 1] === '[') {
        from = i + 1;
        continue;
      }
      if (!best || i < best.idx || (i === best.idx && t.length > best.token.length)) {
        best = { idx: i, token: t };
      }
      break;
    }
  }
  return best;
}

function partialSuffix(buf, token) {
  const max = Math.min(buf.length, token.length - 1);
  for (let k = max; k > 0; k--) {
    if (buf.endsWith(token.slice(0, k))) return k;
  }
  return 0;
}

function maxPartialSuffix(buf) {
  let keep = 0;
  for (const t of ALL_TOKENS) keep = Math.max(keep, partialSuffix(buf, t));
  return keep;
}

// 可能是 "<function" 或代码围栏等结构的前缀（需要继续等待后续分片）
function isPossibleTagPrefix(s) {
  if (!s) return true;
  if ('<function'.startsWith(s)) return true;
  if (s === '`' || s === '``' || s === '```' || /^```[a-zA-Z0-9_-]*\s*$/.test(s)) return true;
  return false;
}

function isFenceLine(line) {
  return /^```[a-zA-Z0-9_-]*\s*$/.test(line);
}

export class ToolCallParser {
  constructor() {
    this.buf = '';
    this.inTag = false;
    this.openTag = '';
    this.emittedInTag = false;
  }

  reset() {
    this.buf = '';
    this.inTag = false;
    this.openTag = '';
    this.emittedInTag = false;
  }

  _parseCalls(raw) {
    const s = stripFence(raw);
    if (!s) return [];
    const calls = [];

    // DeepSeek 风格：<function=NAME>...</function> 或 <function name="NAME">...</function>
    const fnRe = /<function\s*(?:=\s*|name\s*=\s*)["']?([^"'\s>]+)["']?\s*>([\s\S]*?)(?:<\/function>|$)/gi;
    let m = null;
    while ((m = fnRe.exec(s))) {
      const c = normalizeCall(m[1], parseArgsBody(m[2]));
      if (c) calls.push(c);
    }
    if (calls.length) return calls;

    // OpenAI / JSON 风格：{"name":"x","arguments":{...}}
    const obj = extractJsonObject(s);
    if (obj) {
      const c = callFromObject(obj);
      if (c) return [c];
    }
    return [];
  }

  _emitTool(out, call) {
    out.push({ type: 'tool', call });
    this.emittedInTag = true;
  }

  _emitArray(out, arr) {
    let any = false;
    for (const item of arr) {
      const c = callFromObject(item);
      if (c) { out.push({ type: 'tool', call: c }); any = true; }
    }
    if (any) this.emittedInTag = true;
    return any;
  }

  // 把当前标签内容按原始文本输出并退出标签状态
  _degradeText(out, suffixToken = '') {
    const body = this.buf;
    this.buf = '';
    const open = this.openTag;
    this.inTag = false;
    this.openTag = '';
    this.emittedInTag = false;
    if (body.trim() || suffixToken) out.push({ type: 'text', text: open + body + suffixToken });
  }

  _degradeToBoundary(out, ev) {
    const body = this.buf.slice(0, ev.idx);
    const tail = ev.token;
    this.buf = this.buf.slice(ev.idx + ev.token.length);
    const open = this.openTag;
    this.inTag = false;
    this.openTag = '';
    this.emittedInTag = false;
    out.push({ type: 'text', text: open + body + tail });
  }

  _flush(out, final) {
    for (;;) {
      if (!this.inTag) {
        const open = findEarliestToken(this.buf, OPEN_TOKENS);
        const close = findEarliestToken(this.buf, CLOSE_TOKENS);
        let ev = null;
        let kind = '';
        if (open && (!close || open.idx <= close.idx)) { ev = open; kind = 'open'; }
        else if (close) { ev = close; kind = 'close'; }

        if (ev) {
          const pre = this.buf.slice(0, ev.idx);
          if (pre && pre.trim()) out.push({ type: 'text', text: pre });
          this.buf = this.buf.slice(ev.idx + ev.token.length);
          if (kind === 'open') {
            this.inTag = true;
            this.openTag = ev.token;
            this.emittedInTag = false;
            this.buf = this.buf.replace(/^[ \t]*\r?\n/, '');
          } else {
            // 丢弃游离结束标记后的换行
            this.buf = this.buf.replace(/^[ \t]*\r?\n?/, '');
          }
          continue;
        }
        if (this.buf === '') break;
        if (final) {
          if (this.buf.trim()) out.push({ type: 'text', text: this.buf });
          this.buf = '';
          break;
        }
        const keep = maxPartialSuffix(this.buf);
        const safe = this.buf.slice(0, this.buf.length - keep);
        if (safe) out.push({ type: 'text', text: safe });
        this.buf = this.buf.slice(this.buf.length - keep);
        break;
      }

      // ---- 标签内 ----
      // 去掉无意义的空白与可选的代码围栏
      const wsMatch = this.buf.match(/^[ \t\r\n]+/);
      if (wsMatch) this.buf = this.buf.slice(wsMatch[0].length);
      if (this.buf.startsWith('`')) {
        const nl = this.buf.indexOf('\n');
        if (nl >= 0) {
          const firstLine = this.buf.slice(0, nl);
          if (isFenceLine(firstLine)) this.buf = this.buf.slice(nl + 1);
        } else if (isFenceLine(this.buf)) {
          if (!final) break; // 等待围栏行后续内容
          this.buf = ''; // 流结束时只有孤立围栏，直接丢弃
        } else if (this.buf.startsWith('```')) {
          this.buf = this.buf.slice(3); // 例如 ```[[/TOOL_CALL]]
        } else {
          if (!final) break; // 可能是 ```json 等仍在到达
          this.buf = this.buf.replace(/^`+[a-zA-Z0-9_-]*\s*/, '');
        }
      }
      if (this.buf === '') {
        if (final) { this._degradeText(out); break; }
        break;
      }

      // 连续的开/闭标记
      const atOpen = OPEN_TOKENS.find((t) => this.buf.startsWith(t));
      if (atOpen) {
        this.buf = this.buf.slice(atOpen.length);
        this.openTag = atOpen;
        this.emittedInTag = false;
        continue;
      }
      const atClose = CLOSE_TOKENS.find((t) => this.buf.startsWith(t));
      if (atClose) {
        this.buf = this.buf.slice(atClose.length);
        this.inTag = false;
        this.openTag = '';
        this.emittedInTag = false;
        continue;
      }

      // <function ...> 旧格式
      if (this.buf.startsWith('<function')) {
        const endFn = this.buf.indexOf('</function>');
        if (endFn >= 0) {
          const seg = this.buf.slice(0, endFn + '</function>'.length);
          const calls = this._parseCalls(seg);
          if (calls.length) for (const c of calls) this._emitTool(out, c);
          else out.push({ type: 'text', text: seg });
          this.buf = this.buf.slice(seg.length);
          continue;
        }
        if (final) { this._degradeText(out); continue; }
        break; // 等待 </function> 或更多分片
      }

      // JSON 调用
      if (this.buf[0] === '{' || this.buf[0] === '[') {
        let end = scanJsonValueEnd(this.buf, 0);
        let parsed = end > 0 ? parseJsonStrictThenLenient(this.buf.slice(0, end)) : null;
        if (!parsed) {
          // 严格扫描定位失败 / 严格+宽松解析都失败：尝试宽松定位完整切片
          const lenientEnd = findLenientJsonEnd(this.buf);
          if (lenientEnd > 0) {
            const v = parseJsonStrictThenLenient(this.buf.slice(0, lenientEnd));
            if (v) { end = lenientEnd; parsed = v; }
          }
        }
        if (!parsed) {
          // 模型漏写收尾的 } / ]：仅在遇到结束标记之前或流已结束时，
          // 允许宽松解析自动补齐括号；字符串未闭合或结构不全仍不产出
          const closeTok = findEarliestToken(this.buf, CLOSE_TOKENS);
          const cut = closeTok && closeTok.idx > 0 ? closeTok.idx : (final ? this.buf.length : -1);
          if (cut > 0) {
            const v = parseJsonLenient(this.buf.slice(0, cut).trimEnd(), { allowUnclosed: true });
            if (isToolPayload(v)) {
              parsed = v;
              end = closeTok && closeTok.idx > 0 ? cut + closeTok.token.length : this.buf.length;
            }
          }
        }
        if (parsed) {
          if (Array.isArray(parsed)) {
            const ok = this._emitArray(out, parsed);
            if (ok) { this.buf = this.buf.slice(end); continue; }
          } else {
            const call = callFromObject(parsed);
            if (call) {
              this._emitTool(out, call);
              this.buf = this.buf.slice(end);
              continue;
            }
          }
        }
        // 尚未闭合（流式等待）或解析/结构失败：先看边界标记，流结束才降级为文本
        const b = findEarliestToken(this.buf, ALL_TOKENS);
        if (b) { this._degradeToBoundary(out, b); continue; }
        if (final) { this._degradeText(out); continue; }
        break;
      }

      // 其他内容：可能是 <function / 围栏 / 标记前缀，或标签内杂文本
      if (isPossibleTagPrefix(this.buf)) {
        if (final) { this._degradeText(out); continue; }
        break;
      }
      const tok = findEarliestToken(this.buf, ALL_TOKENS);
      if (tok && tok.idx > 0) {
        const body = this.buf.slice(0, tok.idx);
        if (this.emittedInTag) {
          if (body.trim()) out.push({ type: 'text', text: body });
          this.buf = this.buf.slice(tok.idx);
          if (OPEN_TOKENS.includes(tok.token)) {
            this.buf = this.buf.slice(tok.token.length);
            this.openTag = tok.token;
            this.emittedInTag = false;
          } else {
            this.buf = this.buf.slice(tok.token.length);
            this.inTag = false;
            this.openTag = '';
            this.emittedInTag = false;
          }
          continue;
        }
        const calls = this._parseCalls(body);
        if (calls.length) {
          for (const c of calls) this._emitTool(out, c);
          this.buf = this.buf.slice(tok.idx);
          if (OPEN_TOKENS.includes(tok.token)) {
            this.buf = this.buf.slice(tok.token.length);
            this.openTag = tok.token;
            this.emittedInTag = false;
          } else {
            this.buf = this.buf.slice(tok.token.length);
            this.inTag = false;
            this.openTag = '';
            this.emittedInTag = false;
          }
          continue;
        }
        this._degradeToBoundary(out, tok);
        continue;
      }
      if (this.buf.length > 64) {
        this._degradeText(out);
        continue;
      }
      if (final) { this._degradeText(out); continue; }
      // 分片太小，先等更多字符再判断（例如 "<"、"<f" 等）
      break;
    }
  }

  feed(text) {
    this.buf += String(text ?? '');
    const out = [];
    this._flush(out, false);
    return out;
  }

  end() {
    const out = [];
    this._flush(out, true);
    this.inTag = false;
    this.openTag = '';
    this.emittedInTag = false;
    this.buf = '';
    return out;
  }
}

// 同步解析完整文本（非流式用）
export function parseToolCalls(text) {
  const p = new ToolCallParser();
  const evts = [...p.feed(text), ...p.end()];
  const tools = evts.filter((e) => e.type === 'tool').map((e) => e.call);
  const plain = evts.filter((e) => e.type === 'text').map((e) => e.text).join('');
  return { tools, plain };
}
