// ============================================================
// 流式工具调用解析器
// 主标记：[[TOOL_CALL]]{"name":"x","arguments":{...}}[[/TOOL_CALL]]
// 同时兼容旧的 <tool_call> ... </tool_call> 输出。
// 支持：
//   1. [[TOOL_CALL]]{"name":"x","arguments":{...}}[[/TOOL_CALL]]
//   2. 标记内 <function=x>{"a":1}</function>（DeepSeek 原生风格）
//   3. 标记内 <function=x><parameter=a>1</parameter></function>
//   4. <function name="x">...</function> / <function=x>...</function>
//   5. 一个标签内多个 function、``` 代码围栏包裹、非法 JSON 降级为文本
// ============================================================

export const TOOL_CALL_OPEN = '[[TOOL_CALL]]';
export const TOOL_CALL_CLOSE = '[[/TOOL_CALL]]';
const LEGACY_OPEN = '<tool_call>';
const LEGACY_CLOSE = '</tool_call>';
const OPEN_TAGS = [TOOL_CALL_OPEN, LEGACY_OPEN];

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
  }
  return null;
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

export class ToolCallParser {
  constructor() {
    this.buf = '';
    this.inTag = false;
    this.openTag = '';
    this.closeTag = '';
  }

  reset() {
    this.buf = '';
    this.inTag = false;
    this.openTag = '';
    this.closeTag = '';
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
      const c = normalizeCall(typeof name === 'object' && name ? (name.name || '') : name, args);
      if (c) return [c];
    }
    return [];
  }

  feed(text) {
    this.buf += String(text ?? '');
    const out = [];
    while (this.buf.length) {
      if (!this.inTag) {
        let idx = -1;
        let openTag = '';
        for (const tag of OPEN_TAGS) {
          const i = this.buf.indexOf(tag);
          if (i >= 0 && (idx < 0 || i < idx)) { idx = i; openTag = tag; }
        }
        if (idx < 0) {
          let keep = 0;
          for (const tag of OPEN_TAGS) keep = Math.max(keep, partialSuffix(this.buf, tag));
          const safe = this.buf.slice(0, this.buf.length - keep);
          if (safe) out.push({ type: 'text', text: safe });
          this.buf = this.buf.slice(this.buf.length - keep);
          break;
        }
        if (idx > 0) out.push({ type: 'text', text: this.buf.slice(0, idx) });
        this.inTag = true;
        this.openTag = openTag;
        this.closeTag = openTag === TOOL_CALL_OPEN ? TOOL_CALL_CLOSE : LEGACY_CLOSE;
        this.buf = this.buf.slice(idx + openTag.length);
        continue;
      }
      // 必须在同一个缓冲区里找结束标记，才能处理被流式分片切开的标签。
      const cidx = this.buf.indexOf(this.closeTag);
      if (cidx < 0) break;
      const body = this.buf.slice(0, cidx);
      this.buf = this.buf.slice(cidx + this.closeTag.length);
      const calls = this._parseCalls(body);
      if (calls.length) {
        for (const call of calls) out.push({ type: 'tool', call });
      } else if (body.trim()) {
        out.push({ type: 'text', text: this.openTag + body + this.closeTag });
      }
      this.inTag = false;
      this.openTag = '';
      this.closeTag = '';
    }
    return out;
  }

  end() {
    const out = [];
    if (this.inTag) {
      const calls = this._parseCalls(this.buf);
      if (calls.length) {
        for (const call of calls) out.push({ type: 'tool', call });
      } else if (this.buf.trim()) {
        out.push({ type: 'text', text: this.openTag + this.buf + this.closeTag });
      }
      this.buf = '';
      this.inTag = false;
      this.openTag = '';
      this.closeTag = '';
    }
    if (this.buf) {
      const rest = this.buf;
      this.buf = '';
      let idx = -1;
      let openTag = '';
      for (const tag of OPEN_TAGS) {
        const i = rest.indexOf(tag);
        if (i >= 0 && (idx < 0 || i < idx)) { idx = i; openTag = tag; }
      }
      if (idx >= 0) {
        if (idx > 0) out.push({ type: 'text', text: rest.slice(0, idx) });
        const body = rest.slice(idx + openTag.length);
        const calls = this._parseCalls(body);
        if (calls.length) {
          for (const call of calls) out.push({ type: 'tool', call });
          return out;
        }
        if (body.trim()) out.push({ type: 'text', text: openTag + body });
        return out;
      }
      if (rest.trim()) out.push({ type: 'text', text: rest });
    }
    return out;
  }
}

function partialSuffix(buf, token) {
  const max = Math.min(buf.length, token.length - 1);
  for (let k = max; k > 0; k--) {
    if (buf.endsWith(token.slice(0, k))) return k;
  }
  return 0;
}

// 同步解析完整文本（非流式用）
export function parseToolCalls(text) {
  const p = new ToolCallParser();
  const evts = [...p.feed(text), ...p.end()];
  const tools = evts.filter((e) => e.type === 'tool').map((e) => e.call);
  const plain = evts.filter((e) => e.type === 'text').map((e) => e.text).join('');
  return { tools, plain };
}
