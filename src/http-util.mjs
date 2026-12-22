import crypto from 'node:crypto';

export function sendJson(res, status, obj, extraHeaders = {}) {
  if (res.headersSent) { try { res.end(); } catch {} return; }
  const s = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(s),
    'Cache-Control': 'no-store',
  }, extraHeaders));
  res.end(s);
}

export function openAiError(res, status, message, type = 'invalid_request_error', code = null) {
  sendJson(res, status, { error: { message, type, param: null, code } });
}

export function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        const err = new Error('请求体过大');
        err.status = 413;
        err.expose = true;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('请求体不是合法 JSON');
        err.status = 400;
        err.expose = true;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function parseCookies(req) {
  const out = {};
  const header = req.headers['cookie'] || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

export function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  const ra = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
  return ra.replace(/^::ffff:/, '');
}

// ---------- IP / CIDR 白名单 ----------
function ipv4ToInt(s) {
  const parts = String(s || '').trim().split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v < 0 || v > 255) return null;
    n = (n * 256) + v;
  }
  return n >>> 0;
}

export function isValidIpRule(rule) {
  const r = String(rule || '').trim();
  if (!r) return false;
  if (r === '*') return true;
  if (r.includes('/')) {
    const [base, bits] = r.split('/');
    if (ipv4ToInt(base) == null) return false;
    if (!/^\d{1,2}$/.test(bits)) return false;
    const b = Number(bits);
    return b >= 0 && b <= 32;
  }
  if (ipv4ToInt(r) != null) return true;
  // IPv6 仅支持精确匹配（含 ::1 这类缩写）
  return /^[0-9a-fA-F:]{2,45}$/.test(r) && r.includes(':');
}

export function normalizeIpList(input) {
  const raw = Array.isArray(input) ? input : String(input || '').split(/[\s,，;；]+/);
  const out = [];
  for (const item of raw) {
    const r = String(item || '').trim();
    if (!r) continue;
    if (!isValidIpRule(r)) {
      const e = new Error(`IP 规则格式不正确：${r}`);
      e.status = 400;
      e.expose = true;
      throw e;
    }
    if (!out.includes(r)) out.push(r);
  }
  return out.join(',');
}

// rules 形如 "1.2.3.4,10.0.0.0/8,*"；空规则返回 true（不限制）
export function ipMatches(ip, rules) {
  const list = String(rules || '').split(/[\s,，;；]+/).filter(Boolean);
  if (!list.length) return true;
  const clean = String(ip || '').replace(/^::ffff:/, '');
  const ipInt = ipv4ToInt(clean);
  for (const raw of list) {
    const r = raw.trim();
    if (r === '*') return true;
    if (r.includes('/')) {
      const [base, bitsStr] = r.split('/');
      const bits = Number(bitsStr);
      const baseInt = ipv4ToInt(base);
      if (ipInt != null && baseInt != null && Number.isFinite(bits) && bits >= 0 && bits <= 32) {
        const mask = bits === 0 ? 0 : ((0xFFFFFFFF << (32 - bits)) >>> 0);
        if ((ipInt & mask) === (baseInt & mask)) return true;
      }
    } else if (r === clean) {
      return true;
    }
  }
  return false;
}

export function isHttps(req) {
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' || !!(req.socket && req.socket.encrypted);
}

export function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

export function timingSafeEqualStr(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(String(pw), salt, 32);
  return 'scrypt$' + salt.toString('hex') + '$' + dk.toString('hex');
}

export function verifyPassword(pw, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  try {
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    const dk = crypto.scryptSync(String(pw), salt, expected.length);
    return crypto.timingSafeEqual(dk, expected);
  } catch { return false; }
}
