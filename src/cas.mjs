import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from './env.mjs';

const DES_PATH = path.join(ROOT, 'upstream', 'cas_des.js');
let desCodeCache = null;

function loadDes() {
  if (!desCodeCache) desCodeCache = fs.readFileSync(DES_PATH, 'utf8');
  const sandbox = { window: {}, document: {} };
  vm.createContext(sandbox);
  vm.runInContext(desCodeCache, sandbox);
  return sandbox;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class CasClient {
  constructor({ baseUrl, casBase, username, password, app = 'deepseek' }) {
    this.baseUrl = String(baseUrl || 'https://chat.gzhu.edu.cn').replace(/\/+$/, '');
    this.casBase = String(casBase || 'https://newcas.gzhu.edu.cn').replace(/\/+$/, '');
    this.username = username || '';
    this.password = password || '';
    this.app = app || 'deepseek';
    this.jar = new Map();
    this.loggingIn = null;
    this.lastLoginAt = 0;
  }

  canLogin() {
    return !!(this.username && this.password);
  }

  hasCookies() {
    return this.jar.size > 0;
  }

  getCookies() {
    return this.cookieHeader();
  }

  setCookies(str) {
    this.jar.clear();
    for (const part of String(str || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) this.jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
    }
  }

  invalidate() {
    this.jar.clear();
  }

  cookieHeader() {
    return [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async ensure() {
    if (this.jar.size > 0) return;
    if (!this.canLogin()) throw new Error('没有可用的统一认证会话');
    await this.login();
  }

  _storeCookies(res) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of raw) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) this.jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }

  async request(url, opts = {}) {
    const headers = Object.assign({
      'User-Agent': UA,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Cookie': this.cookieHeader(),
    }, opts.headers || {});
    const res = await fetch(url, Object.assign({}, opts, { headers, redirect: 'manual' }));
    this._storeCookies(res);
    return res;
  }

  async login() {
    if (!this.canLogin()) throw new Error('缺少账号密码，无法登录统一认证');
    if (this.loggingIn) return this.loggingIn;
    this.loggingIn = this._doLogin().finally(() => { this.loggingIn = null; });
    return this.loggingIn;
  }

  async _doLogin() {
    this.jar.clear();
    const service = `${this.baseUrl}/api/cas/login?base=${encodeURIComponent(this.baseUrl)}&app=${encodeURIComponent(this.app)}`;
    const loginUrl = `${this.casBase}/cas/login?service=${encodeURIComponent(service)}`;

    let res = await this.request(loginUrl);
    const html = await res.text();
    const execution = (html.match(/name="execution"\s+value="([^"]*)"/) || [])[1];
    const lt = (html.match(/name="lt"\s+value="([^"]*)"/) || [])[1];
    if (!execution || !lt) throw new Error('CAS 登录页解析失败（execution/lt 缺失）');

    const des = loadDes();
    const rsa = des.strEnc(this.username + this.password + lt, '1', '2', '3');
    const form = new URLSearchParams({
      username: this.username,
      password: this.password,
      un: this.username,
      pd: this.password,
      ul: String(this.username.length),
      pl: String(this.password.length),
      lt,
      execution,
      _eventId: 'submit',
      rsa,
    });

    res = await this.request(loginUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });

    let loc = res.headers.get('location');
    let hops = 0;
    while (loc && hops++ < 8) {
      const next = new URL(loc, this.casBase).toString();
      try {
        const u = new URL(next);
        if (u.hostname === new URL(this.casBase).hostname && u.pathname.startsWith('/cas/login') && u.searchParams.has('service')) {
          break;
        }
      } catch {}
      res = await this.request(next);
      loc = res.headers.get('location');
    }

    // 校验会话是否真正建立
    const check = await this.request(`${this.baseUrl}/api/parameters`, { headers: { Accept: 'application/json' } });
    const ct = (check.headers.get('content-type') || '').toLowerCase();
    let ok = false;
    if (check.status === 200 && ct.includes('json')) {
      const text = await check.text();
      try {
        const j = JSON.parse(text);
        ok = !!(j && !j.redirect);
      } catch {}
    }
    if (!ok) throw new Error('CAS 登录校验失败（账号密码错误或上游策略变更）');
    this.lastLoginAt = Date.now();
  }
}
