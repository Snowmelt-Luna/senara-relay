(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ============================================================
     utilities
     ============================================================ */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');

  function fmtTime(sec) {
    if (!sec) return '—';
    const d = new Date(sec * 1000);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtUptime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '—';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d} 天 ${pad(h)} 时`;
    if (h > 0) return `${h} 时 ${pad(m)} 分`;
    return `${m} 分钟`;
  }
  function fmtNum(n) { return Number(n || 0).toLocaleString('en-US'); }
  function fmtCompact(n) {
    n = Number(n) || 0;
    if (n >= 1e8) return (n / 1e8).toFixed(2) + ' 亿';
    if (n >= 1e5) return (n / 1e4).toFixed(1) + ' 万';
    return fmtNum(n);
  }
  function fmtMs(ms) {
    if (ms == null) return '—';
    const n = Number(ms);
    if (!Number.isFinite(n)) return '—';
    return n >= 1000 ? (n / 1000).toFixed(2) + ' s' : Math.round(n) + ' ms';
  }
  function typeLabel(t) { return t === 'gzhu-dify' ? 'GZHU · Dify' : t === 'openai-compat' ? 'OpenAI' : String(t || ''); }
  function healthLabel(h) { return h === 'online' ? '在线' : h === 'offline' ? '离线' : '未检测'; }
  function dotClass(h) { return h === 'online' ? 'ok' : h === 'offline' ? 'off' : 'unknown'; }

  async function api(url, { method = 'GET', body, signal } = {}) {
    const res = await fetch(url, {
      method,
      headers: Object.assign({ Accept: 'application/json' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });
    if (res.status === 401) {
      location.href = '/login';
      const e = new Error('未登录'); e.name = 'AuthError'; throw e;
    }
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok || (data && data.ok === false)) {
      const msg = (data && (data.error || data.message)) || `请求失败（HTTP ${res.status}）`;
      throw new Error(msg);
    }
    return data;
  }

  function toast(msg, type = 'ok') {
    const root = $('#toastRoot');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      setTimeout(() => el.remove(), 300);
    }, 2600);
  }

  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch {}
      ta.remove();
    }
    if (btn) {
      const old = btn.textContent;
      btn.textContent = '已复制';
      setTimeout(() => { btn.textContent = old; }, 1400);
    }
  }

  /* ============================================================
     modal
     ============================================================ */
  function openModal({ title, sub = '', bodyHtml = '', submitText = '保存', cancelText = '取消', danger = false, onSubmit = null, onOpen = null }) {
    const root = $('#modalRoot');
    root.innerHTML = `
      <div class="modal-backdrop" data-modal-backdrop>
        <div class="modal" role="dialog" aria-modal="true">
          <div class="modal-head">
            <h3>${esc(title)}</h3>
            ${sub ? `<p>${esc(sub)}</p>` : ''}
          </div>
          <form class="modal-form" novalidate>
            <div class="modal-body">${bodyHtml}</div>
            <p class="form-error modal-error" data-modal-error></p>
            <div class="modal-foot">
              <button type="button" class="btn btn-ghost btn-sm" data-modal-cancel>${esc(cancelText)}</button>
              ${submitText ? `<button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'} btn-sm">${esc(submitText)}</button>` : ''}
            </div>
          </form>
        </div>
      </div>`;

    if (window.SenaraUI) window.SenaraUI.enhance(root);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    function close() {
      if (window.SenaraUI) window.SenaraUI.closePopover();
      root.innerHTML = '';
      document.removeEventListener('keydown', onKey);
    }
    document.addEventListener('keydown', onKey);
    root.querySelector('[data-modal-backdrop]').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) close(); });
    root.querySelector('[data-modal-cancel]').addEventListener('click', close);

    const form = root.querySelector('.modal-form');
    const errEl = root.querySelector('[data-modal-error]');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.textContent = '';
      if (!onSubmit) { close(); return; }
      const fd = new FormData(form);
      const data = {};
      for (const [k, v] of fd.entries()) data[k] = v;
      const btn = form.querySelector('button[type=submit]');
      if (btn) { btn.disabled = true; btn.dataset.old = btn.textContent; btn.textContent = '处理中…'; }
      try {
        const keepOpen = await onSubmit(data, close, form);
        if (keepOpen !== true && root.querySelector('.modal')) close();
      } catch (err) {
        errEl.textContent = err.message || '操作失败';
      } finally {
        if (btn && document.body.contains(btn)) {
          btn.disabled = false;
          if (btn.dataset.old) btn.textContent = btn.dataset.old;
        }
      }
    });

    if (onOpen) onOpen(form, close);
    const first = root.querySelector('.modal-body input:not([type=hidden]):not([disabled]), .modal-body select:not([disabled]), .modal-body textarea:not([disabled])');
    if (first) setTimeout(() => { if (document.body.contains(first)) first.focus(); }, 70);
    return { close, form };
  }

  function confirmModal({ title, message, confirmText = '删除', onConfirm }) {
    return openModal({
      title,
      bodyHtml: `<p class="confirm-text">${esc(message)}</p>`,
      submitText: confirmText,
      danger: true,
      onSubmit: async () => { await onConfirm(); },
    });
  }

  /* ============================================================
     navigation / clock
     ============================================================ */
  const VIEW_META = {
    overview: { title: '概览', sub: '今日用量与系统运行状态' },
    tokens: { title: '令牌', sub: '管理外部客户端访问密钥' },
    channels: { title: '渠道', sub: '上游路由、权重与健康检查' },
    users: { title: '用户', sub: '统一身份认证学生用户' },
    logs: { title: '日志', sub: '每一次调用的元数据记录' },
    playground: { title: 'Playground', sub: '直接与上游模型对话，实时流式输出' },
    announcements: { title: '公告', sub: '发布给学生门户的系统通知' },
    audit: { title: '审计', sub: '管理员与管理令牌的操作记录' },
    sessions: { title: '会话', sub: '登录会话列表与强制下线' },
    settings: { title: '设置', sub: '管理员密码、系统信息与运行参数' },
  };
  const state = {
    view: 'overview',
    overviewDays: 7,
    channels: [],
    tokens: [],
    logs: { page: 1, status: 'all', tokenId: '', model: '', source: '', userId: '' },
    users: [],
    anns: [],
    audit: { page: 1, action: '', q: '' },
    prices: [],
    adminTokens: [],
    pg: { messages: [], streaming: false, ac: null, ready: false },
  };

  async function showView(name) {
    if (!VIEW_META[name]) name = 'overview';
    state.view = name;
    $$('#sideNav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
    $('#pageTitle').textContent = VIEW_META[name].title;
    $('#pageSub').textContent = VIEW_META[name].sub;
    try { history.replaceState(null, '', name === 'overview' ? '/app' : '/app#' + name); } catch {}
    const views = $('#views'); if (views) views.scrollTop = 0;
    if (window.SenaraUI && window.SenaraUI.refresh) window.SenaraUI.refresh(document);
    if (name === 'overview') await loadOverview();
    else if (name === 'tokens') await loadTokens();
    else if (name === 'channels') await loadChannels();
    else if (name === 'users') await loadUsers();
    else if (name === 'logs') await loadLogs();
    else if (name === 'playground') await ensurePlayground();
    else if (name === 'announcements') await loadAnnouncements();
    else if (name === 'audit') await loadAudit();
    else if (name === 'sessions') await loadSessions();
    else if (name === 'settings') await loadSettings();
  }

  function startClock() {
    const el = $('#clock');
    if (!el) return;
    const tick = () => {
      const d = new Date();
      el.textContent = `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} · ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    };
    tick();
    setInterval(tick, 1000);
  }

  async function refreshSideStatus() {
    try {
      const res = await fetch('/api/public/status', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const online = !!data.online;
      $('#sideDot').className = 'dot ' + (online ? 'ok' : 'off');
      $('#sideStatus').textContent = online ? `运行中 · ${fmtUptime(data.uptime_s)}` : '渠道离线';
    } catch {}
  }

  /* ============================================================
     overview
     ============================================================ */
  function renderChart(days) {
    const W = 560, H = 200, L = 34, R = 14, T = 18, B = 26;
    const max = Math.max(4, ...days.map((d) => Number(d.requests) || 0));
    const iw = W - L - R, ih = H - T - B;
    const x = (i) => L + (days.length <= 1 ? iw / 2 : (i * iw) / (days.length - 1));
    const y = (v) => T + ih - (v / max) * ih;
    const pts = days.map((d, i) => [x(i), y(Number(d.requests) || 0)]);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    const area = `${line} L${x(days.length - 1).toFixed(1)},${T + ih} L${x(0).toFixed(1)},${T + ih} Z`;

    let grid = '';
    for (const t of [0, Math.round(max / 2), max]) {
      const yy = y(t);
      grid += `<line x1="${L}" y1="${yy.toFixed(1)}" x2="${W - R}" y2="${yy.toFixed(1)}" stroke="${t ? '#EAE4D6' : '#DAD2C0'}" stroke-width="0.8" ${t ? 'stroke-dasharray="3 5"' : ''}/>`;
      grid += `<text x="${L - 8}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" fill="#736C5C" font-size="11">${t}</text>`;
    }
    const dense = days.length > 14;
    const step = dense ? Math.ceil(days.length / 6) : 1;
    let dots = '';
    days.forEach((d, i) => {
      const [px, py] = pts[i];
      const r = dense ? 2.2 : 3;
      dots += `<g><circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${r}" fill="#FFFFFF" stroke="#7A5B2F" stroke-width="${dense ? 1.1 : 1.5}"/><circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${dense ? 7 : 10}" fill="transparent"><title>${esc(d.date)}：${d.requests} 次请求 · ${fmtNum(d.tokens)} tokens</title></circle></g>`;
    });
    let labels = '';
    days.forEach((d, i) => {
      if (i % step === 0 || i === days.length - 1) {
        labels += `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="#736C5C" font-size="11">${esc(d.date)}</text>`;
      }
    });

    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="近 ${days.length} 日请求趋势">
      ${grid}
      <path d="${area}" fill="#EFE4CE"/>
      <path d="${line}" fill="none" stroke="#7A5B2F" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
      ${dots}
      ${labels}
    </svg>`;
  }

  function renderOverviewChannels(channels) {
    const wrap = $('#ovChannels');
    if (!channels || !channels.length) {
      wrap.innerHTML = `<div class="empty"><em>还没有渠道</em>先在「渠道」里添加一个上游。</div>`;
      return;
    }
    wrap.innerHTML = channels.map((c) => `
      <div class="ov-ch">
        <div class="ov-ch-main">
          <span class="dot ${c.cooldown_active ? 'off' : dotClass(c.health)}"></span>
          <div style="min-width:0">
            <div class="ov-ch-name">${esc(c.name)}${c.enabled ? '' : ' <span class="badge">停用</span>'}${c.cooldown_active ? ` <span class="badge err">冷却 ${c.cooldown_sec_left}s</span>` : ''}</div>
            <div class="ov-ch-sub">${esc((c.models || []).join(' · ') || '—')}${c.success_rate != null ? ` · 成功率 ${c.success_rate}%` : ''}</div>
          </div>
        </div>
        <div class="ov-ch-side">
          <span class="badge ${c.type === 'gzhu-dify' ? 'gold' : ''} mono">${esc(typeLabel(c.type))}</span>
          <span class="ov-lat">${fmtMs(c.latency_ms)}</span>
        </div>
      </div>`).join('');
  }

  function renderRecent(logs) {
    const wrap = $('#ovRecent');
    if (!logs || !logs.length) {
      wrap.innerHTML = `<div class="empty"><em>还没有请求记录</em>用 Playground 试一句吧。</div>`;
      return;
    }
    wrap.innerHTML = `<table>
      <thead><tr><th>时间</th><th>用户 / 令牌</th><th>模型</th><th>状态</th><th class="td-right">耗时</th><th class="td-right">Tokens</th></tr></thead>
      <tbody>${logs.map((r) => `
        <tr>
          <td class="td-num">${fmtTime(r.ts)}</td>
          <td>${esc(r.token_name || '—')}${r.persona ? `<span class="td-sub">${esc(r.persona)}</span>` : ''}</td>
          <td class="td-mono">${esc(r.model || '—')}</td>
          <td>${r.status === 200 ? '<span class="badge ok">200</span>' : `<span class="badge err">${esc(String(r.status))}</span>`}</td>
          <td class="td-num td-right">${fmtMs(r.latency_ms)}</td>
          <td class="td-num td-right">${fmtNum(r.total_tokens)}</td>
        </tr>`).join('')}</tbody>
    </table>`;
  }

  async function loadOverview() {
    try {
      const days = state.overviewDays === 30 ? 30 : 7;
      const data = await api('/api/overview?days=' + days);
      const t = data.today || {};
      $('#stRequests').textContent = fmtNum(t.requests);
      $('#stRequestsFoot').innerHTML = `学生 <b>${fmtNum(t.student_requests)}</b> · 管理员 <b>${fmtNum(t.admin_requests)}</b> · 活跃学生 <b>${fmtNum(data.active_students)}</b>`;
      $('#stTokens').textContent = fmtCompact(t.tokens);
      $('#stTokensFoot').innerHTML = `输入 <b>${fmtCompact(t.prompt_tokens)}</b> · 输出 <b>${fmtCompact(t.completion_tokens)}</b> · 估算 <b>¥${Number(t.cost || 0).toFixed(4)}</b>`;
      $('#stLatency').textContent = t.requests ? fmtMs(t.avg_latency_ms) : '—';
      $('#stLatencyFoot').innerHTML = `平均首字 <b>${t.avg_ttft_ms ? fmtMs(t.avg_ttft_ms) : '—'}</b>${t.cache_hits ? ` · 缓存命中 <b>${fmtNum(t.cache_hits)}</b>` : ''}`;
      $('#stSuccess').textContent = t.requests ? t.success_rate + '%' : '—';
      $('#stSuccessFoot').innerHTML = `成功 <b>${fmtNum(t.success)}</b> / 共 <b>${fmtNum(t.requests)}</b> 次`;

      $('#chart').innerHTML = renderChart(data.days || []);
      const rangeTotal = (data.days || []).reduce((s, d) => s + (d.requests || 0), 0);
      const rn = data.range || days;
      $('#chartTotal').textContent = `${rn} 日合计 ${fmtNum(rangeTotal)} 次`;
      const ct = $('#ovChartTitle'); if (ct) ct.textContent = `近 ${rn} 日请求`;
      $$('.range-seg .js-range').forEach((b) => b.classList.toggle('active', Number(b.dataset.days) === rn));
      renderOverviewChannels(data.channels || []);
      renderRecent(data.recent || []);
      loadAnalytics(days);

      const models = [...new Set((data.channels || []).filter((c) => c.enabled).flatMap((c) => c.models || []))];
      const base = location.origin + '/v1';
      $('#epBase').textContent = base;
      $('#epModels').innerHTML = models.length ? models.map((m) => `<code>${esc(m)}</code>`).join(' ') : '—';
      const m0 = models[0] || 'deepseek-r1';
      $('#epCurl').textContent = `curl ${base}/chat/completions \\\n  -H "Authorization: Bearer sk-你的令牌" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${m0}","messages":[{"role":"user","content":"你好"}],"stream":true}'`;

      $('#sideDot').className = 'dot ' + (data.uptime_s >= 0 ? 'ok' : 'off');
      $('#sideStatus').textContent = `运行中 · ${fmtUptime(data.uptime_s)}`;
    } catch (e) {
      if (e.name !== 'AuthError') toast('概览加载失败：' + e.message, 'err');
    }
  }

  /* ============================================================
     tokens
     ============================================================ */
  async function loadTokens() {
    const wrap = $('#tokenTable');
    try {
      const data = await api('/api/tokens');
      const items = data.items || [];
      state.tokens = items;
      if (!items.length) {
        wrap.innerHTML = `<div class="empty"><em>还没有令牌</em>点击右上角「新建令牌」，开始调用 <code>/v1</code> 接口。</div>`;
        return;
      }
      wrap.innerHTML = `<table>
        <thead><tr><th>名称</th><th>密钥</th><th>所属</th><th>状态</th><th class="td-right">请求</th><th class="td-right">Token</th><th>限额</th><th>最近使用</th><th></th></tr></thead>
        <tbody>${items.map((t) => {
          const limBits = [];
          if (t.rpm_limit) limBits.push(`≤${t.rpm_limit}/min`);
          if (t.max_concurrency) limBits.push(`并发≤${t.max_concurrency}`);
          if (t.quota_tokens) {
            const period = t.quota_period === 'daily' ? '每日' : (t.quota_period === 'monthly' ? '每月' : '累计');
            limBits.push(`${period} ${fmtCompact(t.quota_used != null ? t.quota_used : t.total_tokens)} / ${fmtCompact(t.quota_tokens)}`);
          }
          if (t.allowed_models && t.allowed_models.length) limBits.push(`模型 ${t.allowed_models.join('/')}`);
          if (t.allowed_ips) limBits.push('IP 白名单');
          if (t.expires_at) limBits.push(t.expired ? '已过期' : `至 ${fmtTime(t.expires_at)}`);
          return `
          <tr data-id="${t.id}" data-name="${esc(t.name)}">
            <td class="td-strong">${esc(t.name)}<span class="td-sub">创建于 ${fmtTime(t.created_at)}</span></td>
            <td><div class="token-key-cell"><span class="td-mono">${esc(t.prefix)}••••${esc(t.last4)}</span>${t.copyable !== false ? '<button class="copy-btn js-token-copy" type="button" title="复制完整密钥">复制密钥</button>' : ''}</div></td>
            <td>${t.owner ? `<span class="badge gold mono">${esc(t.owner)}</span>` : '<span class="badge">管理员</span>'}</td>
            <td><label class="switch" title="启用 / 停用"><input type="checkbox" class="js-token-toggle" ${t.enabled ? 'checked' : ''}><span></span></label>${t.expired ? ' <span class="badge err">过期</span>' : ''}</td>
            <td class="td-num td-right">${fmtNum(t.total_requests)}</td>
            <td class="td-num td-right">${fmtCompact(t.total_tokens)}${t.quota_used_pct != null ? `<span class="td-sub">${t.quota_used_pct}% ${t.quota_period === 'daily' ? '每日' : (t.quota_period === 'monthly' ? '每月' : '累计')}额度</span>` : ''}</td>
            <td class="td-num">${limBits.length ? esc(limBits.join(' · ')) : '不限'}</td>
            <td class="td-num">${t.last_used_at ? fmtTime(t.last_used_at) : '从未'}</td>
            <td class="td-right"><button class="btn btn-ghost btn-sm js-token-edit" type="button">编辑</button> <button class="btn btn-ghost btn-sm js-token-del" type="button">删除</button></td>
          </tr>`;
        }).join('')}</tbody>
      </table>`;
    } catch (e) {
      if (e.name !== 'AuthError') wrap.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    }
  }

  function showKeyModal(key) {
    openModal({
      title: '令牌已创建',
      sub: '完整密钥已加密保存，可在列表中随时复制；请妥善保管。',
      bodyHtml: `<div class="key-reveal">${esc(key)}</div><button type="button" class="btn btn-primary btn-sm key-copy" id="keyCopyBtn">复制密钥</button>`,
      submitText: '我已保存',
      cancelText: '关闭',
      onSubmit: async () => { toast('令牌已创建'); await loadTokens(); },
      onOpen: (form) => {
        const b = form.querySelector('#keyCopyBtn');
        b.addEventListener('click', () => copyText(key, b));
      },
    });
  }

  function tokenLimitFields(t) {
    const cur = t || {};
    const period = cur.quota_period || 'total';
    const models = Array.isArray(cur.allowed_models) ? cur.allowed_models.join(', ') : '';
    const expLocal = t && cur.expires_at ? (window.SenaraUI ? window.SenaraUI.toLocalInput(cur.expires_at) : new Date(cur.expires_at * 1000).toISOString().slice(0, 16)) : '';
    return `
        <div class="form-grid-2">
          <div class="form-row"><label>每分钟请求上限（0 不限）</label><input name="rpm_limit" type="number" min="0" value="${Number(cur.rpm_limit || 0)}"></div>
          <div class="form-row"><label>Token 额度（0 不限）</label><input name="quota_tokens" type="number" min="0" value="${Number(cur.quota_tokens || 0)}"></div>
        </div>
        <div class="form-grid-2">
          <div class="form-row"><label>额度周期</label><select name="quota_period">
            <option value="total" ${period === 'total' ? 'selected' : ''}>累计总额</option>
            <option value="daily" ${period === 'daily' ? 'selected' : ''}>每日自动重置</option>
            <option value="monthly" ${period === 'monthly' ? 'selected' : ''}>每月自动重置</option>
          </select></div>
          <div class="form-row"><label>并发上限（0 用账号默认）</label><input name="max_concurrency" type="number" min="0" max="50" value="${Number(cur.max_concurrency || 0)}"></div>
        </div>
        <div class="form-grid-2">
          <div class="form-row"><label>允许的模型（留空不限）</label><input name="allowed_models" value="${esc(models)}" placeholder="deepseek-r1"></div>
          <div class="form-row"><label>允许的 IP / CIDR（留空不限）</label><input name="allowed_ips" value="${esc(cur.allowed_ips || '')}" placeholder="1.2.3.4, 10.0.0.0/8"></div>
        </div>
        <div class="form-row"><label>过期时间${t ? '（留空永不过期）' : '（可选）'}</label><input name="expires_at" type="datetime-local"${expLocal ? ` value="${expLocal}"` : ''} data-placeholder="永不过期 · 点击选择"></div>`;
  }

  function tokenLimitPayload(data, fallbackName) {
    return {
      name: (data.name || '').trim() || fallbackName,
      rpm_limit: Number(data.rpm_limit || 0),
      quota_tokens: Number(data.quota_tokens || 0),
      quota_period: data.quota_period || 'total',
      max_concurrency: Number(data.max_concurrency || 0),
      allowed_models: String(data.allowed_models || '').trim(),
      allowed_ips: String(data.allowed_ips || '').trim(),
      expires_at: data.expires_at ? Math.floor(new Date(data.expires_at).getTime() / 1000) : null,
    };
  }

  function openNewTokenModal() {
    openModal({
      title: '新建令牌',
      sub: '为某个客户端或设备创建独立密钥，便于单独吊销。限额留空表示不限制。',
      bodyHtml: `
        <div class="form-row"><label>令牌名称</label><input name="name" maxlength="60" placeholder="例如：my-laptop / astrbot" required></div>
        ${tokenLimitFields(null)}`,
      submitText: '创建令牌',
      onSubmit: async (data) => {
        const payload = tokenLimitPayload(data, '未命名令牌');
        const res = await api('/api/tokens', { method: 'POST', body: payload });
        showKeyModal(res.token);
        return true;
      },
    });
  }

  function openTokenEditModal(t) {
    if (!t) return;
    openModal({
      title: '编辑令牌',
      sub: '调整名称、限额与访问范围；密钥本身不可查看或修改。',
      bodyHtml: `
        <div class="form-row"><label>令牌名称</label><input name="name" maxlength="60" value="${esc(t.name)}" required></div>
        ${tokenLimitFields(t)}`,
      submitText: '保存修改',
      onSubmit: async (data) => {
        const payload = tokenLimitPayload(data, t.name);
        await api('/api/tokens/' + t.id, { method: 'PATCH', body: payload });
        toast('令牌已更新');
        await loadTokens();
      },
    });
  }

  /* ============================================================
     channels
     ============================================================ */
  async function loadChannels() {
    const wrap = $('#channelList');
    try {
      const data = await api('/api/channels');
      state.channels = data.items || [];
      if (!state.channels.length) {
        wrap.innerHTML = `<div class="card"><div class="empty"><em>还没有渠道</em>点击右上角「新建渠道」，接入第一个上游。</div></div>`;
        return;
      }
      wrap.innerHTML = state.channels.map((c) => `
        <article class="channel-card ${c.enabled ? '' : 'is-disabled'}" data-id="${c.id}">
          <div class="ch-top">
            <div class="ch-title">
              <span class="dot ${dotClass(c.health)}"></span>
              <div style="min-width:0">
                <div class="ch-name">${esc(c.name)} ${c.enabled ? '' : '<span class="badge">已停用</span>'}</div>
                <div class="ch-meta">
                  <span class="badge ${c.type === 'gzhu-dify' ? 'gold' : ''} mono">${esc(typeLabel(c.type))}</span>
                  ${(c.models || []).map((m) => `<span class="badge mono">${esc(m)}</span>`).join('')}
                </div>
              </div>
            </div>
            <div class="ch-actions">
              <button class="btn btn-ghost btn-sm js-ch-test" type="button">测试</button>
              <button class="btn btn-ghost btn-sm js-ch-edit" type="button">编辑</button>
              <label class="switch" title="启用 / 停用"><input type="checkbox" class="js-ch-toggle" ${c.enabled ? 'checked' : ''}><span></span></label>
              <button class="btn btn-ghost btn-sm js-ch-del" type="button">删除</button>
            </div>
          </div>
          <div class="ch-stats">
            <div><span>健康状态</span><b class="${c.cooldown_active ? 'offline' : c.health}">${c.cooldown_active ? `冷却中 ${c.cooldown_sec_left}s` : esc(healthLabel(c.health))}</b></div>
            <div><span>成功率</span><b>${c.success_rate != null ? c.success_rate + '%' : '—'}</b></div>
            <div><span>延迟</span><b>${fmtMs(c.latency_ms)}</b></div>
            <div><span>优先级</span><b>${esc(String(c.priority))}</b></div>
            <div><span>权重</span><b>${esc(String(c.weight))}</b></div>
            <div><span>最近检测</span><b>${fmtTime(c.checked_at)}</b></div>
            <div><span>模型数</span><b>${(c.models || []).length}</b></div>
            <div><span>连续失败</span><b>${c.fail_streak || 0}</b></div>
          </div>
          ${c.last_error ? `<div class="ch-error">最近错误：${esc(c.last_error)}</div>` : ''}
        </article>`).join('');
    } catch (e) {
      if (e.name !== 'AuthError') wrap.innerHTML = `<div class="card"><div class="empty">加载失败：${esc(e.message)}</div></div>`;
    }
  }

  function openChannelModal(existing) {
    const c = existing || null;
    const cfg = (c && c.config) || {};
    const type = c ? c.type : 'gzhu-dify';
    const bodyHtml = `
      <div class="form-row"><label>渠道名称</label><input name="name" maxlength="60" value="${c ? esc(c.name) : ''}" placeholder="例如：广大 DeepSeek-R1" required></div>
      <div class="form-grid-2">
        <div class="form-row"><label>类型</label><select name="type" id="chType">
          <option value="gzhu-dify" ${type === 'gzhu-dify' ? 'selected' : ''}>GZHU · Dify（CAS 登录）</option>
          <option value="openai-compat" ${type === 'openai-compat' ? 'selected' : ''}>OpenAI 兼容上游</option>
        </select></div>
        <div class="form-row"><label>模型（逗号分隔）</label><input name="models" value="${c ? esc((c.models || []).join(', ')) : 'deepseek-r1'}" placeholder="deepseek-r1" required></div>
      </div>
      <div class="form-row"><label>上游 Base URL</label><input name="base_url" value="${esc(cfg.base_url || (type === 'gzhu-dify' ? 'https://chat.gzhu.edu.cn' : ''))}" placeholder="${type === 'gzhu-dify' ? 'https://chat.gzhu.edu.cn' : 'https://api.example.com/v1'}" required></div>
      <div class="form-grid-2">
        <div class="form-row"><label>优先级（大者优先）</label><input name="priority" type="number" value="${c ? esc(String(c.priority)) : '0'}"></div>
        <div class="form-row"><label>权重</label><input name="weight" type="number" min="1" value="${c ? esc(String(c.weight)) : '1'}"></div>
      </div>
      <div class="ch-type-fields" data-type="gzhu-dify" ${type === 'gzhu-dify' ? '' : 'hidden'}>
        <div class="form-grid-2">
          <div class="form-row"><label>CAS 登录地址</label><input name="cas_base" value="${esc(cfg.cas_base || 'https://newcas.gzhu.edu.cn')}"></div>
          <div class="form-row"><label>App 标识</label><input name="app" value="${esc(cfg.app || 'deepseek')}"></div>
        </div>
        <div class="form-grid-2">
          <div class="form-row"><label>学号 / 账号</label><input name="username" value="${esc(cfg.username || '')}" autocomplete="off"></div>
          <div class="form-row"><label>密码 ${c ? '（留空保持不变）' : ''}</label><input name="password" type="password" autocomplete="new-password" placeholder="${c ? '••••••••' : '密码'}"></div>
        </div>
      </div>
      <div class="ch-type-fields" data-type="openai-compat" ${type === 'openai-compat' ? '' : 'hidden'}>
        <div class="form-row"><label>API Key ${c && cfg.has_api_key ? '（留空保持不变）' : ''}</label><input name="api_key" type="password" autocomplete="new-password" placeholder="${cfg.has_api_key ? esc(cfg.api_key_hint || '••••••••') : 'sk-...'}"></div>
        <div class="form-row"><label>附加密钥池（可选，每行一个：sk-xxx 或 sk-xxx|权重${cfg.account_count ? `；当前已有 ${cfg.account_count} 个，留空保持` : ''}）</label><textarea name="accounts" rows="3" placeholder="sk-key-1&#10;sk-key-2|3"></textarea></div>
      </div>
      <div class="form-row"><label>模型映射（可选 JSON：对外模型名 → 上游模型名）</label><textarea name="model_map" rows="2" placeholder='{"deepseek-chat":"deepseek-r1"}'></textarea></div>
      <div class="form-grid-2">
        <div class="form-row"><label>max_tokens 上限（0 不限）</label><input name="po_max_tokens_cap" type="number" min="0" value="${Number((cfg.param_overrides && cfg.param_overrides.max_tokens_cap) || 0)}"></div>
        <div class="form-row"><label>温度覆盖（留空不改，0–2）</label><input name="po_temperature" type="number" min="0" max="2" step="0.1" value="${cfg.param_overrides && cfg.param_overrides.temperature != null ? esc(String(cfg.param_overrides.temperature)) : ''}" placeholder="不覆盖"></div>
      </div>
      <div class="form-row"><label>追加系统指令（可选，每次请求前置注入）</label><textarea name="po_system_append" rows="2" placeholder="例如：回答保持简短">${esc((cfg.param_overrides && cfg.param_overrides.system_append) || '')}</textarea></div>`;

    openModal({
      title: c ? '编辑渠道' : '新建渠道',
      sub: c ? '修改后立即生效，正在进行的请求不受影响。' : '添加一个新的上游来源。',
      bodyHtml,
      submitText: c ? '保存修改' : '创建渠道',
      onOpen: (form) => {
        if (cfg.model_map && Object.keys(cfg.model_map).length) {
          const ta = form.querySelector('[name=model_map]');
          if (ta) ta.value = JSON.stringify(cfg.model_map);
        }
        const sel = form.querySelector('#chType');
        const sync = () => {
          const t = sel.value;
          $$('.ch-type-fields', form).forEach((el) => {
            const show = el.dataset.type === t;
            el.hidden = !show;
            $$('input, textarea, select', el).forEach((inp) => { inp.disabled = !show; });
          });
          const base = form.querySelector('[name=base_url]');
          if (base) base.placeholder = t === 'gzhu-dify' ? 'https://chat.gzhu.edu.cn' : 'https://api.example.com/v1';
        };
        sel.addEventListener('change', sync);
        sync();
      },
      onSubmit: async (data) => {
        const payload = {
          name: (data.name || '').trim(),
          type: data.type,
          models: data.models,
          base_url: (data.base_url || '').trim(),
          priority: Number(data.priority || 0),
          weight: Number(data.weight || 1),
        };
        if (data.model_map && data.model_map.trim()) {
          try { payload.model_map = JSON.parse(data.model_map); }
          catch { throw new Error('模型映射不是合法 JSON'); }
        } else {
          payload.model_map = {};
        }
        const po = {};
        if (data.po_max_tokens_cap && Number(data.po_max_tokens_cap) > 0) po.max_tokens_cap = Number(data.po_max_tokens_cap);
        if (data.po_temperature !== '' && data.po_temperature != null && Number.isFinite(Number(data.po_temperature))) po.temperature = Number(data.po_temperature);
        if (data.po_system_append && String(data.po_system_append).trim()) po.system_append = String(data.po_system_append).trim();
        payload.param_overrides = po;
        if (data.type === 'gzhu-dify') {
          payload.cas_base = data.cas_base;
          payload.app = data.app;
          payload.username = data.username;
          if (data.password) payload.password = data.password;
        } else {
          if (data.api_key) payload.api_key = data.api_key;
          if (data.accounts && String(data.accounts).trim()) payload.accounts = String(data.accounts);
        }
        if (c) await api('/api/channels/' + c.id, { method: 'PATCH', body: payload });
        else await api('/api/channels', { method: 'POST', body: payload });
        toast(c ? '渠道已更新' : '渠道已创建');
        await loadChannels();
      },
    });
  }

  /* ============================================================
     users
     ============================================================ */
  async function loadUsers() {
    const wrap = $('#userTable');
    try {
      const data = await api('/api/users');
      state.users = data.items || [];
      $('#userCount').textContent = `共 ${state.users.length} 位`;
      if (!state.users.length) {
        wrap.innerHTML = `<div class="empty"><em>还没有学生用户</em>还没有学生通过统一身份认证登录过。</div>`;
        return;
      }
      wrap.innerHTML = `<table>
        <thead><tr><th>学号</th><th>统一认证会话</th><th>状态</th><th class="td-right">请求</th><th class="td-right">Token</th><th class="td-right">令牌数</th><th>最近登录</th><th></th></tr></thead>
        <tbody>${state.users.map((u) => `
          <tr data-id="${u.id}" data-sid="${esc(u.student_id)}">
            <td class="td-strong td-mono">${esc(u.student_id)}<span class="td-sub">首次 ${fmtTime(u.created_at)}</span></td>
            <td>${u.cas_online ? '<span class="badge ok">在线</span>' : '<span class="badge err">已过期</span>'}</td>
            <td><label class="switch" title="启用 / 禁用"><input type="checkbox" class="js-u-toggle" ${u.enabled ? 'checked' : ''}><span></span></label>${u.enabled ? '' : ' <span class="badge">已禁用</span>'}</td>
            <td class="td-num td-right">${fmtNum(u.total_requests)}</td>
            <td class="td-num td-right">${fmtCompact(u.total_tokens)}</td>
            <td class="td-num td-right">${fmtNum(u.token_count)}</td>
            <td class="td-num">${u.last_login_at ? fmtTime(u.last_login_at) : '—'}</td>
            <td class="td-right"><button class="btn btn-ghost btn-sm js-u-kick" type="button">踢下线</button> <button class="btn btn-ghost btn-sm js-u-del" type="button">删除</button></td>
          </tr>`).join('')}</tbody>
      </table>`;
    } catch (e) {
      if (e.name !== 'AuthError') wrap.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    }
  }

  /* ============================================================
     logs
     ============================================================ */
  async function loadLogs(page) {
    const L = state.logs;
    if (page != null) L.page = Math.max(1, page);
    const p = new URLSearchParams();
    p.set('page', String(L.page));
    p.set('pageSize', '20');
    if (L.status && L.status !== 'all') p.set('status', L.status);
    if (L.tokenId) p.set('token_id', L.tokenId);
    if (L.model) p.set('model', L.model);
    if (L.source) p.set('source', L.source);
    if (L.userId) p.set('user_id', L.userId);

    const wrap = $('#logTable');
    const pager = $('#logPager');
    try {
      const data = await api('/api/logs?' + p.toString());
      const sel = $('#logToken');
      const cur = L.tokenId;
      sel.innerHTML = '<option value="">全部令牌</option>' + (data.tokens || []).map((t) => `<option value="${t.id}" ${String(t.id) === String(cur) ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
      const usel = $('#logUser');
      const ucur = L.userId;
      usel.innerHTML = '<option value="">全部用户</option><option value="admin" ' + (ucur === 'admin' ? 'selected' : '') + '>管理员 / 渠道</option>' + (data.users || []).map((u) => `<option value="${u.id}" ${String(u.id) === String(ucur) ? 'selected' : ''}>${esc(u.student_id)}</option>`).join('');

      const items = data.items || [];
      if (!items.length) {
        wrap.innerHTML = `<div class="empty"><em>暂无匹配记录</em>没有符合筛选条件的调用记录。</div>`;
      } else {
        wrap.innerHTML = `<table>
          <thead><tr><th>时间</th><th>用户 / 令牌</th><th>模型</th><th>渠道</th><th>状态</th><th class="td-right">耗时</th><th class="td-right">首字</th><th class="td-right">Tokens</th><th></th></tr></thead>
          <tbody>${items.map((r) => `
            <tr data-log='${esc(JSON.stringify(r))}'>
              <td class="td-num">${fmtTime(r.ts)}<span class="td-sub">${r.source === 'portal' ? '门户对话' : r.source === 'playground' ? 'playground' : esc(r.client_ip || '')}</span>${r.request_id ? `<span class="td-sub"><button class="copy-btn js-copy-req" type="button" title="复制请求 ID">${esc(r.request_id)}</button></span>` : ''}</td>
              <td>${esc(r.token_name || '—')}${r.persona ? `<span class="td-sub">人设 · ${esc(r.persona)}</span>` : ''}</td>
              <td class="td-mono">${esc(r.model || '—')}</td>
              <td>${esc(r.channel_name || '—')}</td>
              <td>
                ${r.status === 200 ? '<span class="badge ok">200</span>' : `<span class="badge err">${esc(String(r.status))}</span>`}
                <span class="badge mono">${r.stream ? 'SSE' : 'JSON'}</span>
                ${r.cache_hit ? '<span class="badge gold">CACHE</span>' : ''}
                ${r.tool_calls ? `<span class="badge gold">工具 ×${r.tool_calls}</span>` : ''}
                ${r.error ? `<span class="log-error" title="${esc(r.error)}">${esc(r.error)}</span>` : ''}
              </td>
              <td class="td-num td-right">${fmtMs(r.latency_ms)}</td>
              <td class="td-num td-right">${r.ttft_ms != null ? fmtMs(r.ttft_ms) : '—'}</td>
              <td class="td-num td-right">${fmtNum(r.prompt_tokens)} / ${fmtNum(r.completion_tokens)}</td>
              <td class="td-right"><button class="btn btn-ghost btn-sm js-log-detail" type="button">详情</button></td>
            </tr>`).join('')}</tbody>
        </table>`;
      }
      const pages = Math.max(1, Math.ceil((data.total || 0) / (data.pageSize || 20)));
      pager.innerHTML = `<span>共 ${fmtNum(data.total)} 条记录 · 第 ${data.page} / ${pages} 页</span>
        <div class="pager-btns">
          <button class="btn btn-ghost btn-sm" id="logPrev" type="button" ${data.page <= 1 ? 'disabled' : ''}>上一页</button>
          <button class="btn btn-ghost btn-sm" id="logNext" type="button" ${data.page >= pages ? 'disabled' : ''}>下一页</button>
        </div>`;
      const prev = $('#logPrev'); if (prev) prev.addEventListener('click', () => loadLogs(L.page - 1));
      const next = $('#logNext'); if (next) next.addEventListener('click', () => loadLogs(L.page + 1));
    } catch (e) {
      if (e.name !== 'AuthError') wrap.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    }
  }

  /* ============================================================
     settings
     ============================================================ */
  async function loadSettings() {
    try {
      const res = await fetch('/api/public/status', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        const el = $('#sysUptime');
        if (el) el.textContent = fmtUptime(d.uptime_s);
      }
    } catch {}
    try {
      const s = await api('/api/settings');
      const setVal = (id, v) => { const el = $(id); if (el) el.value = v == null ? '' : String(v); };
      setVal('#setRetention', s.log_retention_days);
      setVal('#setCooldown', s.channel_cooldown_sec);
      setVal('#setBlocked', s.blocked_words || '');
      setVal('#setCacheTtl', s.response_cache_ttl || 0);
      setVal('#setWebhook', s.alert_webhook_url || '');
      setVal('#setErrRate', s.alert_error_rate || 0);
    } catch {}
    await loadPrices();
    await loadAdminTokens();
  }

  /* ============================================================
     analytics (overview)
     ============================================================ */
  async function loadAnalytics(days) {
    try {
      const data = await api('/api/analytics?days=' + (days === 30 ? 30 : 7));
      const models = data.by_model || [];
      const mWrap = $('#ovModels');
      const sub = $('#ovModelsSub');
      if (sub) sub.textContent = `近 ${data.days} 天按模型统计（请求 / Token / 费用）`;
      if (!models.length) {
        mWrap.innerHTML = `<div class="empty"><em>暂无数据</em>还没有请求记录。</div>`;
      } else {
        const maxReq = Math.max(1, ...models.map((m) => m.requests));
        mWrap.innerHTML = `<table>
          <thead><tr><th>模型</th><th>请求</th><th>Tokens</th><th class="td-right">成功率</th><th class="td-right">估算费用</th></tr></thead>
          <tbody>${models.map((m) => `<tr>
            <td class="td-mono">${esc(m.model)}</td>
            <td><div class="bar-cell"><span class="bar"><i style="width:${Math.round((m.requests / maxReq) * 100)}%"></i></span><b>${fmtNum(m.requests)}</b></div></td>
            <td class="td-num">${fmtCompact(m.tokens)}</td>
            <td class="td-num td-right">${m.success_rate}%</td>
            <td class="td-num td-right">¥${Number(m.cost || 0).toFixed(4)}</td>
          </tr>`).join('')}</tbody></table>`;
      }
      const users = data.top_users || [];
      const uWrap = $('#ovTopUsers');
      if (!users.length) {
        uWrap.innerHTML = `<div class="empty"><em>暂无学生用量</em>还没有学生通过门户调用。</div>`;
      } else {
        const maxU = Math.max(1, ...users.map((u) => u.requests));
        uWrap.innerHTML = `<table>
          <thead><tr><th>学号</th><th>请求</th><th>Tokens</th><th class="td-right">成功率</th></tr></thead>
          <tbody>${users.map((u) => `<tr>
            <td class="td-mono">${esc(u.student_id)}</td>
            <td><div class="bar-cell"><span class="bar"><i style="width:${Math.round((u.requests / maxU) * 100)}%"></i></span><b>${fmtNum(u.requests)}</b></div></td>
            <td class="td-num">${fmtCompact(u.tokens)}</td>
            <td class="td-num td-right">${u.success_rate}%</td>
          </tr>`).join('')}</tbody></table>`;
      }
    } catch {}
  }

  /* ============================================================
     announcements
     ============================================================ */
  async function loadAnnouncements() {
    const wrap = $('#annList');
    try {
      const data = await api('/api/announcements');
      state.anns = data.items || [];
      if (!state.anns.length) {
        wrap.innerHTML = `<div class="card"><div class="empty"><em>还没有公告</em>点击右上角「新建公告」发布一条学生门户横幅。</div></div>`;
        return;
      }
      wrap.innerHTML = state.anns.map((a) => `
        <article class="channel-card ann-card ${a.active && !a.expired ? '' : 'is-disabled'}" data-id="${a.id}">
          <div class="ch-top">
            <div class="ch-title">
              <span class="dot ${a.active && !a.expired ? 'ok' : 'off'}"></span>
              <div style="min-width:0">
                <div class="ch-name">${esc(a.title)} ${a.level === 'warn' ? '<span class="badge err">警示</span>' : '<span class="badge gold">通知</span>'}${a.active ? '' : ' <span class="badge">已停用</span>'}${a.expired ? ' <span class="badge err">已过期</span>' : ''}</div>
                <div class="ch-meta"><span class="badge">创建 ${fmtTime(a.created_at)}</span>${a.expires_at ? `<span class="badge">到期 ${fmtTime(a.expires_at)}</span>` : ''}</div>
              </div>
            </div>
            <div class="ch-actions">
              <button class="btn btn-ghost btn-sm js-ann-edit" type="button">编辑</button>
              <label class="switch" title="启用 / 停用"><input type="checkbox" class="js-ann-toggle" ${a.active ? 'checked' : ''}><span></span></label>
              <button class="btn btn-ghost btn-sm js-ann-del" type="button">删除</button>
            </div>
          </div>
          ${a.content ? `<div class="ann-body">${esc(a.content).replace(/\n/g, '<br>')}</div>` : ''}
        </article>`).join('');
    } catch (e) {
      if (e.name !== 'AuthError') wrap.innerHTML = `<div class="card"><div class="empty">加载失败：${esc(e.message)}</div></div>`;
    }
  }

  function openAnnModal(existing) {
    const a = existing || null;
    const expLocal = a && a.expires_at ? (window.SenaraUI ? window.SenaraUI.toLocalInput(a.expires_at) : '') : '';
    openModal({
      title: a ? '编辑公告' : '新建公告',
      sub: '启用的公告会显示在学生门户顶部横幅，可设置过期时间自动下线。',
      bodyHtml: `
        <div class="form-row"><label>标题</label><input name="title" maxlength="80" value="${a ? esc(a.title) : ''}" placeholder="例如：系统维护通知" required></div>
        <div class="form-row"><label>正文（支持换行）</label><textarea name="content" rows="4" maxlength="2000" placeholder="公告内容…">${a ? esc(a.content) : ''}</textarea></div>
        <div class="form-grid-2">
          <div class="form-row"><label>级别</label><select name="level">
            <option value="info" ${!a || a.level === 'info' ? 'selected' : ''}>通知</option>
            <option value="warn" ${a && a.level === 'warn' ? 'selected' : ''}>警示</option>
          </select></div>
          <div class="form-row"><label>过期时间（可选，留空长期有效）</label><input name="expires_at" type="datetime-local"${expLocal ? ` value="${expLocal}"` : ''} data-placeholder="长期有效 · 点击选择"></div>
        </div>`,
      submitText: a ? '保存修改' : '发布公告',
      onSubmit: async (data) => {
        const payload = {
          title: (data.title || '').trim(),
          content: (data.content || '').trim(),
          level: data.level || 'info',
          expires_at: data.expires_at ? Math.floor(new Date(data.expires_at).getTime() / 1000) : null,
        };
        if (a) await api('/api/announcements/' + a.id, { method: 'PATCH', body: payload });
        else await api('/api/announcements', { method: 'POST', body: payload });
        toast(a ? '公告已更新' : '公告已发布');
        await loadAnnouncements();
      },
    });
  }

  /* ============================================================
     audit
     ============================================================ */
  async function loadAudit(page) {
    const A = state.audit;
    if (page != null) A.page = Math.max(1, page);
    const qs = new URLSearchParams({ page: String(A.page), pageSize: '30' });
    if (A.action) qs.set('action', A.action);
    if (A.q) qs.set('q', A.q);
    const wrap = $('#auditTable'), pager = $('#auditPager');
    try {
      const data = await api('/api/audit?' + qs.toString());
      const sel = $('#auditAction'); const cur = A.action;
      sel.innerHTML = '<option value="">全部动作</option>' + (data.actions || []).map((x) => `<option value="${esc(x)}" ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
      $('#auditCount').textContent = `共 ${fmtNum(data.total)} 条`;
      const items = data.items || [];
      if (!items.length) {
        wrap.innerHTML = `<div class="empty"><em>暂无记录</em>没有符合条件的审计日志。</div>`;
      } else {
        wrap.innerHTML = `<table>
          <thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>目标</th><th>详情</th><th>IP</th></tr></thead>
          <tbody>${items.map((r) => `<tr>
            <td class="td-num">${fmtTime(r.ts)}</td>
            <td>${r.actor === 'admin' ? '<span class="badge">管理员</span>' : `<span class="badge gold mono">${esc(r.actor)}</span>`}</td>
            <td class="td-mono">${esc(r.action)}</td>
            <td>${esc(r.target || '—')}</td>
            <td class="td-sub" style="white-space:normal">${esc(r.detail || '—')}</td>
            <td class="td-mono td-num">${esc(r.ip || '—')}</td>
          </tr>`).join('')}</tbody></table>`;
      }
      const pages = Math.max(1, Math.ceil((data.total || 0) / 30));
      pager.innerHTML = `<span>第 ${data.page} / ${pages} 页</span><div class="pager-btns"><button class="btn btn-ghost btn-sm" id="auditPrev" type="button" ${data.page <= 1 ? 'disabled' : ''}>上一页</button><button class="btn btn-ghost btn-sm" id="auditNext" type="button" ${data.page >= pages ? 'disabled' : ''}>下一页</button></div>`;
      const prev = $('#auditPrev'); if (prev) prev.addEventListener('click', () => loadAudit(A.page - 1));
      const next = $('#auditNext'); if (next) next.addEventListener('click', () => loadAudit(A.page + 1));
    } catch (e) {
      if (e.name !== 'AuthError') wrap.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    }
  }

  /* ============================================================
     sessions
     ============================================================ */
  function shortUa(ua) {
    const s = String(ua || '');
    if (!s) return '—';
    return s.length > 46 ? s.slice(0, 46) + '…' : s;
  }

  async function loadSessions() {
    const aWrap = $('#adminSessionTable'), sWrap = $('#studentSessionTable');
    try {
      const data = await api('/api/sessions');
      const admin = data.admin || [], stu = data.students || [];
      if (!admin.length) {
        aWrap.innerHTML = `<div class="empty"><em>没有管理员会话</em></div>`;
      } else {
        aWrap.innerHTML = `<table>
          <thead><tr><th>会话</th><th>创建</th><th>最近活动</th><th>IP</th><th>设备</th><th></th></tr></thead>
          <tbody>${admin.map((s) => `<tr data-sid="${esc(s.sid)}">
            <td class="td-mono">${esc(s.sid)}${s.current ? ' <span class="badge ok">当前</span>' : ''}</td>
            <td class="td-num">${fmtTime(s.created_at)}</td>
            <td class="td-num">${fmtTime(s.last_seen_at)}</td>
            <td class="td-mono td-num">${esc(s.ip || '—')}</td>
            <td class="td-sub" title="${esc(s.ua || '')}">${esc(shortUa(s.ua))}</td>
            <td class="td-right">${s.current ? '' : `<button class="btn btn-ghost btn-sm js-sess-revoke js-sess-admin" type="button">踢下线</button>`}</td>
          </tr>`).join('')}</tbody></table>`;
      }
      if (!stu.length) {
        sWrap.innerHTML = `<div class="empty"><em>没有学生会话</em></div>`;
      } else {
        sWrap.innerHTML = `<table>
          <thead><tr><th>学号</th><th>会话</th><th>创建</th><th>最近活动</th><th>IP</th><th>设备</th><th></th></tr></thead>
          <tbody>${stu.map((s) => `<tr data-sid="${esc(s.sid)}">
            <td class="td-mono">${esc(s.student_id)}</td>
            <td class="td-mono">${esc(s.sid)}</td>
            <td class="td-num">${fmtTime(s.created_at)}</td>
            <td class="td-num">${fmtTime(s.last_seen_at)}</td>
            <td class="td-mono td-num">${esc(s.ip || '—')}</td>
            <td class="td-sub" title="${esc(s.ua || '')}">${esc(shortUa(s.ua))}</td>
            <td class="td-right"><button class="btn btn-ghost btn-sm js-sess-revoke js-sess-student" type="button">踢下线</button></td>
          </tr>`).join('')}</tbody></table>`;
      }
    } catch (e) {
      if (e.name !== 'AuthError') { aWrap.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`; sWrap.innerHTML = ''; }
    }
  }

  /* ============================================================
     admin api tokens + prices
     ============================================================ */
  async function loadAdminTokens() {
    const wrap = $('#adminTokenTable');
    if (!wrap) return;
    try {
      const data = await api('/api/admin-tokens');
      state.adminTokens = data.items || [];
      if (!state.adminTokens.length) {
        wrap.innerHTML = `<div class="empty"><em>还没有管理 API 令牌</em>新建一个后可用 Bearer 调用管理接口。</div>`;
        return;
      }
      wrap.innerHTML = `<table>
        <thead><tr><th>名称</th><th>密钥</th><th>状态</th><th class="td-right">调用</th><th>最近使用</th><th></th></tr></thead>
        <tbody>${state.adminTokens.map((t) => `<tr data-id="${t.id}" data-name="${esc(t.name)}">
          <td class="td-strong">${esc(t.name)}<span class="td-sub">创建于 ${fmtTime(t.created_at)}</span></td>
          <td><div class="token-key-cell"><span class="td-mono">${esc(t.prefix)}••••${esc(t.last4)}</span><button class="copy-btn js-adm-copy" type="button">复制</button></div></td>
          <td><label class="switch"><input type="checkbox" class="js-adm-toggle" ${t.enabled ? 'checked' : ''}><span></span></label></td>
          <td class="td-num td-right">${fmtNum(t.total_requests)}</td>
          <td class="td-num">${t.last_used_at ? fmtTime(t.last_used_at) : '从未'}</td>
          <td class="td-right"><button class="btn btn-ghost btn-sm js-adm-del" type="button">删除</button></td>
        </tr>`).join('')}</tbody></table>`;
    } catch (e) {
      if (e.name !== 'AuthError') wrap.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    }
  }

  function openNewAdminTokenModal() {
    openModal({
      title: '新建管理 API 令牌',
      sub: '用于以 Authorization: Bearer sk-adm-… 调用 /api/* 管理接口，不能调用 /v1 聊天接口。',
      bodyHtml: `<div class="form-row"><label>令牌名称</label><input name="name" maxlength="60" placeholder="例如：ci-deploy / backup-script" required></div>`,
      submitText: '创建',
      onSubmit: async (data) => {
        const res = await api('/api/admin-tokens', { method: 'POST', body: { name: (data.name || '').trim() || '管理令牌' } });
        toast('管理 API 令牌已创建');
        openModal({
          title: '管理 API 令牌已创建',
          sub: '完整密钥已加密保存，可在列表中随时复制；请妥善保管。',
          bodyHtml: `<div class="key-reveal">${esc(res.token)}</div><button type="button" class="btn btn-primary btn-sm" id="admKeyCopyBtn">复制密钥</button>`,
          submitText: '我已保存', cancelText: '关闭',
          onSubmit: async () => { await loadAdminTokens(); },
          onOpen: (form) => { const b = form.querySelector('#admKeyCopyBtn'); b.addEventListener('click', () => copyText(res.token, b)); },
        });
        await loadAdminTokens();
      },
    });
  }

  async function loadPrices() {
    const wrap = $('#priceTable');
    if (!wrap) return;
    try {
      const data = await api('/api/prices');
      state.prices = data.items || [];
      const models = data.models || [];
      const priceOf = (m) => state.prices.find((p) => p.model === m);
      const all = [...new Set([...models, ...state.prices.map((p) => p.model)])];
      if (!all.length) { wrap.innerHTML = `<div class="empty"><em>暂无模型</em></div>`; return; }
      wrap.innerHTML = `<table>
        <thead><tr><th>模型</th><th>输入 / 1M</th><th>输出 / 1M</th><th></th></tr></thead>
        <tbody>${all.map((m) => {
          const p = priceOf(m) || {};
          return `<tr data-model="${esc(m)}">
            <td class="td-mono">${esc(m)}</td>
            <td><input class="price-in" type="number" min="0" step="0.01" value="${Number(p.input_per_million || 0)}" aria-label="${esc(m)} 输入单价"></td>
            <td><input class="price-out" type="number" min="0" step="0.01" value="${Number(p.output_per_million || 0)}" aria-label="${esc(m)} 输出单价"></td>
            <td class="td-right"><button class="btn btn-ghost btn-sm js-price-save" type="button">保存</button></td>
          </tr>`;
        }).join('')}</tbody></table>`;
    } catch (e) {
      if (e.name !== 'AuthError') wrap.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    }
  }

  function exportPlaygroundMarkdown() {
    const msgs = state.pg.messages || [];
    if (!msgs.length) { toast('当前对话为空，没有可导出的内容', 'err'); return; }
    const lines = ['# Playground 对话记录', '', `> ${new Date().toLocaleString()} · senara`, ''];
    for (const m of msgs) {
      lines.push(m.role === 'user' ? '## 我' : '## 助手');
      lines.push('');
      lines.push(String(m.content || ''));
      lines.push('');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `senara-playground-${Date.now()}.md`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ============================================================
     playground
     ============================================================ */
  function mdToHtml(src) {
    if (window.SenaraMD && typeof window.SenaraMD.render === 'function') return window.SenaraMD.render(src);
    return esc(src).replace(/\n/g, '<br>');
  }

  async function ensurePlayground() {
    if (state.pg.ready) return;
    try {
      const res = await fetch('/api/public/status', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      const data = res.ok ? await res.json() : null;
      const models = (data && data.models ? data.models : []).map((m) => m.id);
      const sel = $('#pgModel');
      sel.innerHTML = models.length
        ? models.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')
        : '<option value="">暂无可用模型</option>';
      state.pg.ready = true;
    } catch {}
  }

  function pgScroll() { const chat = $('#pgChat'); chat.scrollTop = chat.scrollHeight; }
  function pgHideEmpty() { const e = $('#pgEmpty'); if (e) e.remove(); }

  function pgAddUser(text) {
    pgHideEmpty();
    const chat = $('#pgChat');
    const el = document.createElement('div');
    el.className = 'msg user';
    const b = document.createElement('div');
    b.className = 'bubble-user';
    b.textContent = text;
    el.appendChild(b);
    chat.appendChild(el);
    pgScroll();
  }

  function pgAddAssistant() {
    pgHideEmpty();
    const chat = $('#pgChat');
    const el = document.createElement('div');
    el.className = 'msg assistant';
    el.innerHTML = `<div class="msg-avatar">s</div><div class="msg-body"><div class="msg-content"></div><div class="msg-meta"></div><div class="msg-actions"><button type="button" class="msg-act js-copy">复制</button></div></div>`;
    chat.appendChild(el);
    pgScroll();
    return el;
  }

  function pgBusy(busy) {
    state.pg.streaming = busy;
    const send = $('#pgSend');
    const stop = $('#pgStop');
    if (send) send.disabled = busy;
    if (stop) stop.hidden = !busy;
  }

  async function pgSendMessage(text) {
    const pg = state.pg;
    if (pg.streaming) return;
    const content = text.trim();
    if (!content) return;
    const model = $('#pgModel').value;
    if (!model) { toast('暂无可用模型，请先在渠道里配置', 'err'); return; }

    pg.messages.push({ role: 'user', content });
    pgAddUser(content);
    const input = $('#pgInput');
    input.value = '';
    input.style.height = 'auto';

    const system = ($('#pgSystem').value || '').trim();
    const reqMessages = [];
    if (system) reqMessages.push({ role: 'system', content: system });
    for (const m of pg.messages) reqMessages.push({ role: m.role, content: m.content });

    const assistantEl = pgAddAssistant();
    const contentEl = assistantEl.querySelector('.msg-content');
    const metaEl = assistantEl.querySelector('.msg-meta');
    const actionsEl = assistantEl.querySelector('.msg-actions');
    if (actionsEl) actionsEl.style.display = 'none';
    contentEl.innerHTML = '<span class="caret"></span>';

    const ac = new AbortController();
    pg.ac = ac;
    pgBusy(true);

    const t0 = performance.now();
    let acc = '';
    let usage = null;
    let ttft = null;
    let first = true;
    let aborted = false;
    let errMsg = null;
    let rafId = 0;
    const paintStream = () => {
      rafId = 0;
      contentEl.innerHTML = mdToHtml(acc) + '<span class="caret"></span>';
      pgScroll();
    };

    try {
      const res = await fetch('/api/playground/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          model,
          messages: reqMessages,
          stream: true,
          stream_options: { include_usage: true },
          temperature: Number($('#pgTemp').value),
          max_tokens: Number($('#pgMax').value) || undefined,
        }),
        signal: ac.signal,
        credentials: 'same-origin',
      });
      if (!res.ok) {
        let j = null;
        try { j = await res.json(); } catch {}
        throw new Error((j && j.error && j.error.message) || `请求失败（HTTP ${res.status}）`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === '[DONE]') continue;
          let j;
          try { j = JSON.parse(raw); } catch { continue; }
          if (j.error) throw new Error(j.error.message || '上游错误');
          if (j.usage) usage = j.usage;
          const d = j.choices && j.choices[0] && j.choices[0].delta;
          if (d && typeof d.content === 'string' && d.content) {
            if (first) { ttft = performance.now() - t0; first = false; }
            acc += d.content;
            if (!rafId) rafId = requestAnimationFrame(paintStream);
          }
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') aborted = true;
      else errMsg = (e && e.message) || String(e);
    }

    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    const total = performance.now() - t0;
    pgBusy(false);
    pg.ac = null;

    if (errMsg) {
      contentEl.innerHTML = (acc ? mdToHtml(acc) : '') + `<div class="msg-error">${esc(errMsg)}</div>`;
    } else {
      contentEl.innerHTML = acc ? mdToHtml(acc) : '<span class="msg-placeholder">（空响应）</span>';
    }

    const metaBits = [];
    metaBits.push(aborted ? '已停止' : `耗时 ${(total / 1000).toFixed(2)} s`);
    if (ttft != null) metaBits.push(`首字 ${(ttft / 1000).toFixed(2)} s`);
    if (usage) metaBits.push(`tokens ${fmtNum(usage.prompt_tokens)} → ${fmtNum(usage.completion_tokens)}（共 ${fmtNum(usage.total_tokens)}）`);
    metaEl.textContent = metaBits.join(' · ');
    $('#pgMeta').textContent = errMsg ? '请求失败' : metaBits.join(' · ');
    if (acc && !errMsg) {
      assistantEl.dataset.raw = acc;
      if (actionsEl) actionsEl.style.display = '';
      pg.messages.push({ role: 'assistant', content: acc });
    }
    pgScroll();
  }

  function pgReset() {
    if (state.pg.streaming && state.pg.ac) state.pg.ac.abort();
    state.pg.messages = [];
    const chat = $('#pgChat');
    chat.innerHTML = `<div class="pg-empty" id="pgEmpty">
        <span class="pg-empty-mark">s</span>
        <p class="pg-empty-title">开始一段安静的对话。</p>
        <p class="pg-empty-sub">选择模型并输入消息，流式响应会实时出现在这里。</p>
      </div>`;
    $('#pgMeta').textContent = '';
    const input = $('#pgInput');
    input.value = '';
    input.style.height = 'auto';
  }

  /* ============================================================
     quick navigation (command palette)
     ============================================================ */
  let cmdkItems = [];
  let cmdkIdx = 0;

  function closeCmdk() {
    const root = $('#cmdkRoot');
    if (root) root.innerHTML = '';
  }

  function cmdkCatalog() {
    const entries = Object.entries(VIEW_META).map(([id, v]) => ({ kind: 'view', id, title: v.title, sub: v.sub }));
    entries.push({ kind: 'reload', title: '重新加载当前页面', sub: '刷新当前页面的数据' });
    entries.push({ kind: 'top', title: '回到页面顶部', sub: '滚动到内容顶部' });
    return entries;
  }

  function renderCmdk(query) {
    const root = $('#cmdkRoot');
    if (!root) return;
    const list = root.querySelector('#cmdkList');
    if (!list) return;
    const q = String(query || '').trim().toLowerCase();
    cmdkItems = cmdkCatalog().filter((item) => !q || `${item.title} ${item.sub} ${item.id || ''}`.toLowerCase().includes(q));
    if (cmdkIdx >= cmdkItems.length) cmdkIdx = Math.max(0, cmdkItems.length - 1);
    list.innerHTML = cmdkItems.length
      ? cmdkItems.map((item, i) => `<button type="button" class="cmdk-item ${i === cmdkIdx ? 'active' : ''}" data-index="${i}" role="option" aria-selected="${i === cmdkIdx ? 'true' : 'false'}">
          <span><span class="cmdk-item-title">${esc(item.title)}</span><span class="cmdk-item-sub">${esc(item.sub)}</span></span>
          <span class="cmdk-item-arrow">↵</span>
        </button>`).join('')
      : '<div class="cmdk-empty">没有找到对应页面</div>';
  }

  function runCmdk(index) {
    const item = cmdkItems[index];
    if (!item) return;
    closeCmdk();
    if (item.kind === 'view') showView(item.id);
    else if (item.kind === 'reload') showView(state.view);
    else if (item.kind === 'top') { const v = $('#views'); if (v) v.scrollTop = 0; }
  }

  function openCmdk() {
    const root = $('#cmdkRoot');
    if (!root) return;
    cmdkIdx = 0;
    root.innerHTML = `<div class="cmdk-backdrop" data-cmdk-backdrop>
      <div class="cmdk" role="dialog" aria-modal="true" aria-label="快速跳转">
        <div class="cmdk-input-wrap">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="4.2" stroke="currentColor" stroke-width="1.3"/><path d="m10.2 10.2 3 3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          <input id="cmdkInput" type="text" placeholder="输入页面名称，例如：日志、渠道、设置…" autocomplete="off" aria-label="快速跳转" />
          <kbd>Esc</kbd>
        </div>
        <div class="cmdk-list" id="cmdkList" role="listbox"></div>
      </div>
    </div>`;
    const backdrop = root.querySelector('[data-cmdk-backdrop]');
    const input = root.querySelector('#cmdkInput');
    const list = root.querySelector('#cmdkList');
    backdrop.addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) closeCmdk(); });
    input.addEventListener('input', () => { cmdkIdx = 0; renderCmdk(input.value); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeCmdk(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); if (cmdkItems.length) { cmdkIdx = (cmdkIdx + 1) % cmdkItems.length; renderCmdk(input.value); } return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); if (cmdkItems.length) { cmdkIdx = (cmdkIdx - 1 + cmdkItems.length) % cmdkItems.length; renderCmdk(input.value); } return; }
      if (e.key === 'Enter') { e.preventDefault(); runCmdk(cmdkIdx); }
    });
    list.addEventListener('click', (e) => { const b = e.target.closest('.cmdk-item'); if (b) runCmdk(Number(b.dataset.index)); });
    renderCmdk('');
    setTimeout(() => { if (document.body.contains(input)) input.focus(); }, 30);
  }

  function bindCmdk() {
    const btn = $('#cmdkBtn');
    if (btn) btn.addEventListener('click', openCmdk);
    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        if (document.querySelector('.modal')) return;
        e.preventDefault();
        if ($('#cmdkRoot .cmdk')) closeCmdk(); else openCmdk();
      }
    });
  }

  /* ============================================================
     event bindings
     ============================================================ */
  function bindEvents() {
    $('#sideNav').addEventListener('click', (e) => {
      const b = e.target.closest('.nav-item');
      if (b && b.dataset.view) showView(b.dataset.view);
    });
    $('#logoutBtn').addEventListener('click', async () => {
      try { await fetch('/api/auth/logout', { method: 'POST', headers: { Accept: 'application/json' } }); } catch {}
      location.href = '/login';
    });
    document.addEventListener('click', (e) => {
      const goto = e.target.closest('[data-goto]');
      if (goto) { showView(goto.dataset.goto); return; }
      const cp = e.target.closest('[data-copy-target]');
      if (cp) {
        const el = document.getElementById(cp.dataset.copyTarget);
        if (el) copyText(el.textContent.trim(), cp);
      }
    });

    const pgChat = $('#pgChat');
    if (pgChat) {
      pgChat.addEventListener('click', (e) => {
        const cp = e.target.closest('.js-copy');
        if (!cp) return;
        const msg = cp.closest('.msg.assistant');
        if (!msg) return;
        const raw = msg.dataset.raw;
        const text = raw != null ? raw : (msg.querySelector('.msg-content').innerText || '');
        copyText(text || '', cp);
      });
    }

    // tokens
    $('#newTokenBtn').addEventListener('click', openNewTokenModal);
    $('#tokenTable').addEventListener('change', async (e) => {
      const cb = e.target.closest('.js-token-toggle');
      if (!cb) return;
      const tr = cb.closest('tr');
      try {
        await api('/api/tokens/' + tr.dataset.id, { method: 'PATCH', body: { enabled: cb.checked } });
        toast(cb.checked ? '令牌已启用' : '令牌已停用');
      } catch (err) {
        cb.checked = !cb.checked;
        toast(err.message, 'err');
      }
    });
    $('#tokenTable').addEventListener('click', async (e) => {
      const tr = e.target.closest('tr');
      if (!tr) return;
      const cp = e.target.closest('.js-token-copy');
      if (cp) {
        try {
          const res = await api('/api/tokens/' + tr.dataset.id + '/key');
          await copyText(res.key, cp);
        } catch (err) { toast(err.message || '复制失败', 'err'); }
        return;
      }
      if (e.target.closest('.js-token-edit')) {
        const t = (state.tokens || []).find((x) => String(x.id) === String(tr.dataset.id));
        openTokenEditModal(t);
        return;
      }
      const del = e.target.closest('.js-token-del');
      if (!del) return;
      confirmModal({
        title: '删除令牌',
        message: `确定删除令牌「${tr.dataset.name}」吗？使用该密钥的客户端将立即失效，且无法恢复。`,
        confirmText: '删除',
        onConfirm: async () => {
          await api('/api/tokens/' + tr.dataset.id, { method: 'DELETE' });
          toast('令牌已删除');
          await loadTokens();
        },
      });
    });

    // channels
    $('#newChannelBtn').addEventListener('click', () => openChannelModal(null));
    $('#channelList').addEventListener('click', async (e) => {
      const card = e.target.closest('.channel-card');
      if (!card) return;
      const id = card.dataset.id;
      const ch = state.channels.find((x) => String(x.id) === String(id));
      if (e.target.closest('.js-ch-test')) {
        const btn = e.target.closest('.js-ch-test');
        if (btn.disabled) return;
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner"></span> 测试中';
        try {
          const r = await api(`/api/channels/${id}/test`, { method: 'POST' });
          if (r.ok) toast(`连通正常 · ${fmtMs(r.latency_ms)}`);
          else toast('连接失败：' + (r.message || '未知错误'), 'err');
        } catch (err) {
          toast(err.message, 'err');
        }
        await loadChannels();
      } else if (e.target.closest('.js-ch-edit')) {
        if (ch) openChannelModal(ch);
      } else if (e.target.closest('.js-ch-del')) {
        if (!ch) return;
        confirmModal({
          title: '删除渠道',
          message: `确定删除渠道「${ch.name}」吗？该渠道的配置与凭据将被移除。`,
          confirmText: '删除',
          onConfirm: async () => {
            await api('/api/channels/' + id, { method: 'DELETE' });
            toast('渠道已删除');
            await loadChannels();
          },
        });
      }
    });
    $('#channelList').addEventListener('change', async (e) => {
      const cb = e.target.closest('.js-ch-toggle');
      if (!cb) return;
      const card = cb.closest('.channel-card');
      try {
        await api('/api/channels/' + card.dataset.id, { method: 'PATCH', body: { enabled: cb.checked } });
        toast(cb.checked ? '渠道已启用' : '渠道已停用');
        await loadChannels();
      } catch (err) {
        cb.checked = !cb.checked;
        toast(err.message, 'err');
      }
    });

    // users
    $('#userTable').addEventListener('change', async (e) => {
      const cb = e.target.closest('.js-u-toggle');
      if (!cb) return;
      const tr = cb.closest('tr');
      try {
        await api('/api/users/' + tr.dataset.id, { method: 'PATCH', body: { enabled: cb.checked } });
        toast(cb.checked ? '用户已启用' : '用户已禁用（令牌与登录会话已失效）');
        await loadUsers();
      } catch (err) { cb.checked = !cb.checked; toast(err.message, 'err'); }
    });
    $('#userTable').addEventListener('click', (e) => {
      const tr = e.target.closest('tr');
      if (!tr) return;
      if (e.target.closest('.js-u-kick')) {
        confirmModal({
          title: '踢下线',
          message: `确定让学号 ${tr.dataset.sid} 下线吗？其统一认证会话将被清除，需要重新输入密码验证。`,
          confirmText: '踢下线',
          onConfirm: async () => { await api('/api/users/' + tr.dataset.id + '/kick', { method: 'POST' }); toast('已踢下线'); await loadUsers(); },
        });
      } else if (e.target.closest('.js-u-del')) {
        confirmModal({
          title: '删除用户',
          message: `确定删除学号 ${tr.dataset.sid} 吗？其令牌、人设与登录会话将一并删除。`,
          confirmText: '删除',
          onConfirm: async () => { await api('/api/users/' + tr.dataset.id, { method: 'DELETE' }); toast('用户已删除'); await loadUsers(); },
        });
      }
    });

    // log detail modal + copy request id
    $('#logTable').addEventListener('click', (e) => {
      const cp = e.target.closest('.js-copy-req');
      if (cp) {
        const tr = cp.closest('tr');
        let rr = null;
        try { rr = JSON.parse(tr.dataset.log); } catch {}
        if (rr && rr.request_id) copyText(rr.request_id, cp);
        return;
      }
      const btn = e.target.closest('.js-log-detail');
      if (!btn) return;
      const tr = btn.closest('tr');
      let r = null;
      try { r = JSON.parse(tr.dataset.log); } catch {}
      if (!r) return;
      const rows = [
        ['时间', fmtTime(r.ts)], ['请求 ID', r.request_id || '—'], ['来源', r.source || '—'], ['令牌', r.token_name || '—'],
        ['模型', r.model || '—'], ['渠道', r.channel_name || '—'], ['人设', r.persona || '—'],
        ['状态码', r.status], ['流式', r.stream ? 'SSE' : 'JSON'], ['工具调用', r.tool_calls || 0],
        ['耗时', fmtMs(r.latency_ms)], ['首字延迟', r.ttft_ms != null ? fmtMs(r.ttft_ms) : '—'],
        ['Prompt tokens', fmtNum(r.prompt_tokens)], ['Completion tokens', fmtNum(r.completion_tokens)],
        ['Total tokens', fmtNum(r.total_tokens)], ['估算费用', `¥${Number(r.cost_est || 0).toFixed(6)}`], ['缓存命中', r.cache_hit ? '是' : '否'], ['客户端 IP', r.client_ip || '—'],
        ['错误', r.error || '—'],
      ];
      openModal({
        title: '请求详情',
        sub: `#${r.id} · ${fmtTime(r.ts)}`,
        bodyHtml: `<div class="kv-list">${rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><b>${esc(String(v))}</b></div>`).join('')}</div>`,
        submitText: '',
        cancelText: '关闭',
      });
    });

    // logs filters
    $('#logApply').addEventListener('click', () => {
      state.logs.status = $('#logStatus').value;
      state.logs.tokenId = $('#logToken').value;
      state.logs.model = $('#logModel').value.trim();
      state.logs.source = $('#logSource').value;
      state.logs.userId = $('#logUser').value;
      state.logs.page = 1;
      loadLogs();
    });
    $('#logReset').addEventListener('click', () => {
      $('#logStatus').value = 'all';
      $('#logToken').value = '';
      $('#logModel').value = '';
      $('#logSource').value = '';
      $('#logUser').value = '';
      state.logs = { page: 1, status: 'all', tokenId: '', model: '', source: '', userId: '' };
      loadLogs();
    });
    $('#logModel').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('#logApply').click();
    });

    // playground
    $('#pgTemp').addEventListener('input', () => { $('#pgTempVal').textContent = Number($('#pgTemp').value).toFixed(1); });
    $('#pgForm').addEventListener('submit', (e) => {
      e.preventDefault();
      pgSendMessage($('#pgInput').value);
    });
    $('#pgInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        $('#pgForm').requestSubmit();
      }
    });
    $('#pgInput').addEventListener('input', (e) => {
      const ta = e.target;
      ta.style.height = 'auto';
      ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
    });
    $('#pgStop').addEventListener('click', () => {
      if (state.pg.ac) state.pg.ac.abort();
    });
    $('#pgClear').addEventListener('click', pgReset);
    const pgEx = $('#pgExport');
    if (pgEx) pgEx.addEventListener('click', exportPlaygroundMarkdown);

    // logs export
    const logEx = $('#logExport');
    if (logEx) logEx.addEventListener('click', () => {
      const p = new URLSearchParams();
      const L = state.logs;
      if (L.status && L.status !== 'all') p.set('status', L.status);
      if (L.tokenId) p.set('token_id', L.tokenId);
      if (L.model) p.set('model', L.model);
      if (L.source) p.set('source', L.source);
      if (L.userId) p.set('user_id', L.userId);
      window.location.href = '/api/logs/export' + (p.toString() ? '?' + p.toString() : '');
    });

    // overview range toggle
    $$('.range-seg .js-range').forEach((b) => b.addEventListener('click', () => {
      const d = Number(b.dataset.days) === 30 ? 30 : 7;
      if (state.overviewDays === d) return;
      state.overviewDays = d;
      loadOverview();
    }));

    // announcements
    $('#newAnnBtn').addEventListener('click', () => openAnnModal(null));
    $('#annList').addEventListener('click', (e) => {
      const card = e.target.closest('.ann-card');
      if (!card) return;
      const a = state.anns.find((x) => String(x.id) === card.dataset.id);
      if (!a) return;
      if (e.target.closest('.js-ann-edit')) openAnnModal(a);
      else if (e.target.closest('.js-ann-del')) {
        confirmModal({
          title: '删除公告',
          message: `确定删除公告「${a.title}」吗？学生门户将不再显示。`,
          confirmText: '删除',
          onConfirm: async () => { await api('/api/announcements/' + a.id, { method: 'DELETE' }); toast('公告已删除'); await loadAnnouncements(); },
        });
      }
    });
    $('#annList').addEventListener('change', async (e) => {
      const cb = e.target.closest('.js-ann-toggle');
      if (!cb) return;
      const card = cb.closest('.ann-card');
      try {
        await api('/api/announcements/' + card.dataset.id, { method: 'PATCH', body: { active: cb.checked } });
        toast(cb.checked ? '公告已启用' : '公告已停用');
        await loadAnnouncements();
      } catch (err) { cb.checked = !cb.checked; toast(err.message, 'err'); }
    });

    // audit
    $('#auditApply').addEventListener('click', () => {
      state.audit.action = $('#auditAction').value;
      state.audit.q = $('#auditQ').value.trim();
      state.audit.page = 1;
      loadAudit();
    });
    $('#auditReset').addEventListener('click', () => {
      $('#auditAction').value = '';
      $('#auditQ').value = '';
      state.audit = { page: 1, action: '', q: '' };
      loadAudit();
    });
    $('#auditQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#auditApply').click(); });

    // sessions
    $('#sessionsRefresh').addEventListener('click', loadSessions);
    const revokeSession = (btn, type) => {
      const tr = btn.closest('tr');
      const sid = tr.dataset.sid;
      confirmModal({
        title: '踢下线',
        message: `确定注销该${type === 'student' ? '学生' : '管理员'}登录会话吗？对应设备需要重新登录。`,
        confirmText: '踢下线',
        onConfirm: async () => { await api('/api/sessions/revoke', { method: 'POST', body: { type, sid } }); toast('会话已注销'); await loadSessions(); },
      });
    };
    $('#adminSessionTable').addEventListener('click', (e) => { const b = e.target.closest('.js-sess-admin'); if (b) revokeSession(b, 'admin'); });
    $('#studentSessionTable').addEventListener('click', (e) => { const b = e.target.closest('.js-sess-student'); if (b) revokeSession(b, 'student'); });

    // settings: content / cache / alert / admin tokens / prices
    const saveContent = $('#saveContentBtn');
    if (saveContent) saveContent.addEventListener('click', async () => {
      try {
        const res = await api('/api/settings', { method: 'PATCH', body: { blocked_words: $('#setBlocked').value, response_cache_ttl: Number($('#setCacheTtl').value || 0) } });
        const n = res.blocked_words ? res.blocked_words.split('\n').filter(Boolean).length : 0;
        toast(`内容设置已保存（敏感词 ${n} 个 · 缓存 ${res.response_cache_ttl}s）`);
      } catch (er) { toast(er.message, 'err'); }
    });
    const saveAlert = $('#saveAlertBtn');
    if (saveAlert) saveAlert.addEventListener('click', async () => {
      try {
        await api('/api/settings', { method: 'PATCH', body: { alert_webhook_url: $('#setWebhook').value.trim(), alert_error_rate: Number($('#setErrRate').value || 0) } });
        toast('告警设置已保存');
      } catch (er) { toast(er.message, 'err'); }
    });
    const testAlert = $('#testAlertBtn');
    if (testAlert) testAlert.addEventListener('click', async () => {
      const btn = testAlert; btn.disabled = true; btn.textContent = '发送中…';
      try {
        const r = await api('/api/alerts/test', { method: 'POST' });
        toast(r.ok ? '测试告警已发送' : ('发送失败：' + (r.error || ('HTTP ' + r.status))), r.ok ? 'ok' : 'err');
      } catch (er) { toast(er.message, 'err'); }
      finally { btn.disabled = false; btn.textContent = '发送测试'; }
    });
    const newAdm = $('#newAdminTokenBtn');
    if (newAdm) newAdm.addEventListener('click', openNewAdminTokenModal);
    const admWrap = $('#adminTokenTable');
    if (admWrap) {
      admWrap.addEventListener('click', async (e) => {
        const tr = e.target.closest('tr');
        if (!tr) return;
        if (e.target.closest('.js-adm-copy')) {
          try { const r = await api('/api/admin-tokens/' + tr.dataset.id + '/key'); await copyText(r.key, e.target.closest('.js-adm-copy')); }
          catch (err) { toast(err.message || '复制失败', 'err'); }
        } else if (e.target.closest('.js-adm-del')) {
          confirmModal({
            title: '删除管理 API 令牌',
            message: `确定删除「${tr.dataset.name}」吗？使用它的脚本会立即失效。`,
            confirmText: '删除',
            onConfirm: async () => { await api('/api/admin-tokens/' + tr.dataset.id, { method: 'DELETE' }); toast('已删除'); await loadAdminTokens(); },
          });
        }
      });
      admWrap.addEventListener('change', async (e) => {
        const cb = e.target.closest('.js-adm-toggle');
        if (!cb) return;
        const tr = cb.closest('tr');
        try { await api('/api/admin-tokens/' + tr.dataset.id, { method: 'PATCH', body: { enabled: cb.checked } }); toast(cb.checked ? '已启用' : '已停用'); }
        catch (err) { cb.checked = !cb.checked; toast(err.message, 'err'); }
      });
    }
    const priceWrap = $('#priceTable');
    if (priceWrap) priceWrap.addEventListener('click', async (e) => {
      const btn = e.target.closest('.js-price-save');
      if (!btn) return;
      const tr = btn.closest('tr');
      try {
        await api('/api/prices', { method: 'PATCH', body: { model: tr.dataset.model, input_per_million: Number(tr.querySelector('.price-in').value || 0), output_per_million: Number(tr.querySelector('.price-out').value || 0) } });
        toast(`已保存 ${tr.dataset.model} 的定价`);
        await loadPrices();
      } catch (err) { toast(err.message, 'err'); }
    });

    // settings: change password
    const pwdForm = $('#pwdForm');
    if (pwdForm) pwdForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#pwdError'); err.textContent = '';
      const cur = $('#pwdCur').value, n1 = $('#pwdNew').value, n2 = $('#pwdNew2').value;
      if (!cur || !n1) { err.textContent = '请填写当前密码与新密码'; return; }
      if (n1.length < 6) { err.textContent = '新密码至少 6 位'; return; }
      if (n1 !== n2) { err.textContent = '两次输入的新密码不一致'; return; }
      const btn = $('#pwdBtn'); btn.disabled = true; btn.textContent = '保存中…';
      try {
        await api('/api/auth/password', { method: 'POST', body: { current_password: cur, new_password: n1 } });
        $('#pwdCur').value = ''; $('#pwdNew').value = ''; $('#pwdNew2').value = '';
        toast('管理员密码已更新');
      } catch (er) { err.textContent = er.message || '修改失败'; }
      finally { btn.disabled = false; btn.textContent = '更新密码'; }
    });

    // settings: retention / cooldown
    const saveSet = $('#saveSettingsBtn');
    if (saveSet) saveSet.addEventListener('click', async () => {
      const btn = saveSet; btn.disabled = true; btn.textContent = '保存中…';
      try {
        const res = await api('/api/settings', { method: 'PATCH', body: {
          log_retention_days: Number($('#setRetention').value || 30),
          channel_cooldown_sec: Number($('#setCooldown').value || 60),
        } });
        $('#setRetention').value = String(res.log_retention_days);
        $('#setCooldown').value = String(res.channel_cooldown_sec);
        toast('系统设置已保存');
      } catch (er) { toast(er.message || '保存失败', 'err'); }
      finally { btn.disabled = false; btn.textContent = '保存设置'; }
    });
  }

  /* ============================================================
     boot
     ============================================================ */
  (async function boot() {
    try {
      const res = await fetch('/api/auth/me', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) { location.replace('/login'); return; }
    } catch {
      location.replace('/login');
      return;
    }
    bindEvents();
    bindCmdk();
    startClock();
    refreshSideStatus();
    setInterval(refreshSideStatus, 30000);
    const hash = (location.hash || '').replace('#', '');
    await showView(VIEW_META[hash] ? hash : 'overview');
  })();
})();
