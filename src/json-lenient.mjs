// ============================================================
// 宽松 JSON 解析（零依赖，面向 LLM 手写的工具调用片段）
// 场景：上游模型被要求输出 [[TOOL_CALL]]{"name":...,"arguments":{...}}
// 但它常把多行代码原样贴进 JSON 字符串里，产生以下瑕疵：
//   - 字符串里直接写字面换行 / Tab 等控制字符
//   - 字符串里未转义的双引号（代码中的 "..."）
//   - 非标准转义（\0、\d 等）与尾随逗号、缺逗号、单引号、裸键、
//     注释、Python 字面量（True / False / None）
// 策略：
//   1. 先用严格 JSON.parse 快速路径，合法 JSON 不进入修复逻辑
//   2. 失败后按字符状态机容错解析；字符串何时结束不靠"下一个引号"，
//      而是看该引号之后是否符合容器结构：
//        - 对象的键：后面必须是 ':'
//        - 对象的值：后面必须是 '}' 或 ',' 且逗号后像一个新的键
//        - 数组元素：后面必须是 ']' 或 ',' 且逗号后像新的值
//   3. 字符串若含有字面控制字符（多行原文直接粘贴），按"原文模式"
//      逐字节保留（反斜杠转义不解码），避免把 C/Shell 里的 \n、\0
//      悄悄改坏；否则按标准 JSON 规则解码转义
// 解析失败或字符串/容器未闭合时返回 undefined，绝不给出半截结果。
// ============================================================

const NUM_RE = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WS_RE = /[ \t\r\n\uFEFF]/;
const CONTROL_IN_STRING_RE = /[\u0000-\u001F]/;
const IDENT_KEY_RE = /[A-Za-z0-9_$.-]/;

class LenientParser {
  constructor(s, allowUnclosed = false) {
    this.s = s;
    this.i = 0;
    this.n = s.length;
    // allowUnclosed: 允许对象/数组在输入末尾缺少右括号（模型漏写收尾括号）；
    // 仅在遇到结束标记或流结束时启用，字符串仍必须正常闭合
    this.allowUnclosed = allowUnclosed;
  }

  skipWs() {
    const s = this.s;
    const n = this.n;
    for (;;) {
      while (this.i < n && WS_RE.test(s[this.i])) this.i++;
      if (s[this.i] === '/' && s[this.i + 1] === '/') {
        const nl = s.indexOf('\n', this.i + 2);
        this.i = nl < 0 ? n : nl + 1;
        continue;
      }
      if (s[this.i] === '/' && s[this.i + 1] === '*') {
        const end = s.indexOf('*/', this.i + 2);
        this.i = end < 0 ? n : end + 2;
        continue;
      }
      break;
    }
  }

  // 跳过空白后的下标（不移动 this.i）
  nextNonWs(j) {
    const s = this.s;
    const n = this.n;
    while (j < n && WS_RE.test(s[j])) j++;
    return j;
  }

  // s[commaIdx] === ','：逗号后面看起来是否是一个新键（object 的下一个字段）
  looksLikeKeyAfterComma(commaIdx) {
    const s = this.s;
    const n = this.n;
    let k = this.nextNonWs(commaIdx + 1);
    if (k >= n) return false;
    if (s[k] === '}') return true; // 尾随逗号
    const q = s[k];
    if (q === '"' || q === "'") {
      let p = k + 1;
      const limit = Math.min(n, k + 200);
      while (p < limit) {
        const c = s[p];
        if (c === '\\') { p += 2; continue; }
        if (c === '\n') return false;
        if (c === q) {
          const m = this.nextNonWs(p + 1);
          return s[m] === ':';
        }
        p++;
      }
      return false;
    }
    let p = k;
    while (p < n && IDENT_KEY_RE.test(s[p])) p++;
    if (p === k) return false;
    return s[this.nextNonWs(p)] === ':';
  }

  looksLikeValueStart(k) {
    const c = this.s[k];
    if (c === undefined) return false;
    if (c === '"' || c === "'" || c === '{' || c === '[' || c === '-' || c === '$') return true;
    if (c >= '0' && c <= '9') return true;
    return 'tfnTFIN'.includes(c);
  }

  isObjectValueClose(quoteIdx) {
    const s = this.s;
    const j = this.nextNonWs(quoteIdx + 1);
    if (j >= this.n) return false;
    if (s[j] === '}') return true;
    if (s[j] === ',') return this.looksLikeKeyAfterComma(j);
    return false;
  }

  isArrayValueClose(quoteIdx) {
    const s = this.s;
    const j = this.nextNonWs(quoteIdx + 1);
    if (j >= this.n) return false;
    if (s[j] === ']') return true;
    if (s[j] === ',') {
      const k = this.nextNonWs(j + 1);
      if (k >= this.n) return false;
      if (s[k] === ']') return true; // 尾随逗号
      return this.looksLikeValueStart(k);
    }
    return false;
  }

  // 切出字符串原文（不做转义解码）：返回 { raw, next } 或 undefined
  scanStringRaw(closePred) {
    const s = this.s;
    const n = this.n;
    const quote = s[this.i];
    const start = this.i + 1;
    let p = start;
    while (p < n) {
      const c = s[p];
      if (c === quote) {
        // 紧跟在反斜杠后的引号（\" 或 \\"）不当作结束候选；
        // 具体是否解码由后续 raw / standard 模式决定
        const prevBackslashes = countTrailingBackslashes(s, start, p);
        if (prevBackslashes === 0 && closePred(p)) {
          return { raw: s.slice(start, p), next: p + 1 };
        }
      }
      p++;
    }
    return undefined;
  }

  parseString(closePred) {
    const scanned = this.scanStringRaw(closePred);
    if (!scanned) return undefined;
    this.i = scanned.next;
    const raw = scanned.raw;
    // 原文模式：含字面换行等控制字符 → 说明模型把多行文本直接贴进字符串，
    // 反斜杠（\n、\0、\" 等）都是原文内容，逐字节保留
    if (CONTROL_IN_STRING_RE.test(raw)) return raw;
    return decodeJsonEscapes(raw);
  }

  parseObject() {
    const s = this.s;
    const n = this.n;
    this.i++; // '{'
    const obj = {};
    for (;;) {
      this.skipWs();
      if (this.i >= n) return this.allowUnclosed ? obj : undefined;
      if (s[this.i] === '}') { this.i++; return obj; }
      let key;
      if (s[this.i] === '"' || s[this.i] === "'") {
        key = this.parseString((idx) => {
          const j = this.nextNonWs(idx + 1);
          return s[j] === ':';
        });
        if (key === undefined) return undefined;
      } else {
        const start = this.i;
        while (this.i < n && !/[\s:{}[\],]/.test(s[this.i])) this.i++;
        key = s.slice(start, this.i);
        if (!key) return undefined;
      }
      this.skipWs();
      if (s[this.i] !== ':') return undefined;
      this.i++;
      const val = this.parseValue(false);
      if (val === undefined) return undefined;
      obj[key] = val;
      this.skipWs();
      if (this.i >= n) return this.allowUnclosed ? obj : undefined;
      if (s[this.i] === ',') { this.i++; continue; }
      if (s[this.i] === '}') { this.i++; return obj; }
      // 缺失逗号：下一个字符像新键则继续，否则失败
      if (s[this.i] === '"' || s[this.i] === "'" || /[A-Za-z_$]/.test(s[this.i])) continue;
      return undefined;
    }
  }

  // 修复“对象提前闭合、后续字段落在数组层级”的写法：
  //   [{...,"options":[...]},"multiSelect":false},{"question":...}]
  // 把数组层级里形如 "key": value 的字段并回前一个对象元素，并吞掉多余的 '}'
  mergeDanglingObjectFields(arr) {
    const s = this.s;
    const n = this.n;
    const last = arr[arr.length - 1];
    if (!last || typeof last !== 'object' || Array.isArray(last)) return false;
    let merged = false;
    for (;;) {
      const save = this.i;
      this.skipWs();
      if (s[this.i] !== ',') { this.i = save; return merged; }
      if (!this.looksLikeKeyAfterComma(this.i)) { this.i = save; return merged; }
      this.i++;
      this.skipWs();
      let key;
      if (s[this.i] === '"' || s[this.i] === "'") {
        key = this.parseString((idx) => s[this.nextNonWs(idx + 1)] === ':');
      } else {
        const start = this.i;
        while (this.i < n && !/[\s:{}[\],]/.test(s[this.i])) this.i++;
        key = s.slice(start, this.i);
      }
      if (key === undefined) { this.i = save; return merged; }
      this.skipWs();
      if (s[this.i] !== ':') { this.i = save; return merged; }
      this.i++;
      const val = this.parseValue(false);
      if (val === undefined) { this.i = save; return merged; }
      last[key] = val;
      merged = true;
      this.skipWs();
      // 吞掉对象提前闭合的多余 '}'
      if (s[this.i] === '}') {
        this.i++;
        this.skipWs();
      }
      if (s[this.i] === ',') {
        if (this.looksLikeKeyAfterComma(this.i)) continue; // 同一对象还有漏出的字段
        this.i++; // 消费元素间逗号，回到数组循环
        return true;
      }
      return true;
    }
  }

  parseArray() {
    const s = this.s;
    const n = this.n;
    this.i++; // '['
    const arr = [];
    for (;;) {
      this.skipWs();
      if (this.i >= n) return this.allowUnclosed ? arr : undefined;
      if (s[this.i] === ']') { this.i++; return arr; }
      const val = this.parseValue(true);
      if (val === undefined) return undefined;
      arr.push(val);
      if (this.mergeDanglingObjectFields(arr)) continue;
      this.skipWs();
      if (this.i >= n) return this.allowUnclosed ? arr : undefined;
      if (s[this.i] === ',') { this.i++; continue; }
      if (s[this.i] === ']') { this.i++; return arr; }
      // 缺失逗号：下一个字符像新值则继续
      if (s[this.i] === '{' || s[this.i] === '[' || s[this.i] === '"' || s[this.i] === "'" ||
          /[-\dA-Za-z]/.test(s[this.i])) continue;
      return undefined;
    }
  }

  parseValue(inArray) {
    this.skipWs();
    const s = this.s;
    const n = this.n;
    if (this.i >= n) return undefined;
    const c = s[this.i];
    if (c === '{') return this.parseObject();
    if (c === '[') return this.parseArray();
    if (c === '"' || c === "'") {
      return this.parseString(inArray
        ? (idx) => this.isArrayValueClose(idx)
        : (idx) => this.isObjectValueClose(idx));
    }
    // 字面量（含 Python 风格）
    const lit = /^(true|false|null|True|False|None|undefined|NaN|-?Infinity)\b/.exec(s.slice(this.i, this.i + 12));
    if (lit) {
      const t = lit[1];
      this.i += t.length;
      if (t === 'true' || t === 'True') return true;
      if (t === 'false' || t === 'False') return false;
      return null;
    }
    if (c === '-' || (c >= '0' && c <= '9')) {
      NUM_RE.lastIndex = this.i;
      const m = NUM_RE.exec(s);
      if (m) {
        this.i += m[0].length;
        return Number(m[0]);
      }
    }
    // 未加引号的裸值（.env 风格 / 模型漏引号）：读到结构分隔符为止
    if (/[A-Za-z_$\u4e00-\u9fff]/.test(c)) {
      const start = this.i;
      while (this.i < n && !/[\s,}\]]/.test(s[this.i])) this.i++;
      return s.slice(start, this.i);
    }
    return undefined;
  }
}

function countTrailingBackslashes(s, start, pos) {
  let k = pos - 1;
  let cnt = 0;
  while (k >= start && s[k] === '\\') { cnt++; k--; }
  return cnt;
}

// 标准 JSON 转义解码；无法识别的转义保留反斜杠字面量
function decodeJsonEscapes(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== '\\') { out += c; continue; }
    const e = raw[i + 1];
    if (e === undefined) { out += '\\'; break; }
    if (e === 'n') { out += '\n'; i++; }
    else if (e === 't') { out += '\t'; i++; }
    else if (e === 'r') { out += '\r'; i++; }
    else if (e === 'b') { out += '\b'; i++; }
    else if (e === 'f') { out += '\f'; i++; }
    else if (e === '"' || e === "'" || e === '\\' || e === '/') { out += e; i++; }
    else if (e === 'u') {
      const hex = raw.slice(i + 2, i + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 5;
      } else {
        out += '\\u';
        i++;
      }
    } else {
      out += '\\' + e;
      i++;
    }
  }
  return out;
}

// 解析一段（可能不规范的）JSON 值；成功返回对象/数组/标量，失败返回 undefined。
// 必须完整消费输入（尾部仅允许空白），避免把被截断的片段误当完整结果。
export function parseJsonLenient(text, opts = {}) {
  const allowUnclosed = !!(opts && opts.allowUnclosed);
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  const trimmed = s.trim();
  if (!trimmed) return undefined;
  try {
    const v = JSON.parse(trimmed);
    if (v !== undefined) return v;
  } catch {}
  const p = new LenientParser(trimmed, allowUnclosed);
  let v;
  try {
    v = p.parseValue(false);
  } catch {
    return undefined;
  }
  if (v === undefined) return undefined;
  p.skipWs();
  if (p.i < p.n) return undefined;
  return v;
}
