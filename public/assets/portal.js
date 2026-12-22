(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ============================================================
     utilities
     ============================================================ */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');

  const LS = {
    chat: 'senara_portal_chat_v1',
    persona: 'senara_portal_persona_v1',
    conv: 'senara_portal_conv_v1',
    system: 'senara_portal_system_v1',
    temp: 'senara_portal_temp_v1',
    max: 'senara_portal_max_v1',
    drafts: 'senara_portal_drafts_v1',
    quickstartPrefix: 'senara_portal_quickstart_dismissed_',
  };
  function fmtTime(sec) {
    if (!sec) return '—';
    const d = new Date(sec * 1000);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
  function tempLabel(v) {
    const n = Number(v);
    return `${n.toFixed(1)} · ${n <= 0.3 ? '严谨' : (n <= 0.9 ? '均衡' : '创意')}`;
  }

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
      const e = new Error('未登录');
      e.name = 'AuthError';
      location.href = '/login';
      throw e;
    }
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok || (data && data.ok === false)) {
      const msg = (data && (data.error || data.message)) || `请求失败（HTTP ${res.status}）`;
      const e = new Error(msg);
      e.code = data && data.code;
      e.status = res.status;
      e.requestId = res.headers.get('x-request-id') || null;
      throw e;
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
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch {}
      ta.remove();
    }
    if (btn) { const old = btn.textContent; btn.textContent = '已复制'; setTimeout(() => { btn.textContent = old; }, 1400); }
  }

  function friendlyErrorInfo(message, status, code) {
    const raw = String(message || '');
    const sc = Number(status) || 0;
    const c = String(code || '');
    if (sc === 401 || /401|统一认证|重新验证|会话已过期|未登录|invalid_api_key/i.test(raw)) {
      return {
        title: '登录状态已失效',
        desc: '统一认证会话已过期。重新验证后即可继续，当前对话不会丢失。',
        retryable: false,
        reauth: true,
        raw,
      };
    }
    if (sc === 429 || /429|限流|过于频繁|频率|rpm|quota|额度/i.test(raw)) {
      return {
        title: '请求过于频繁或额度不足',
        desc: '请稍等片刻再试，或在“我的令牌”中检查额度与频率限制。',
        retryable: true,
        reauth: false,
        raw,
      };
    }
    if (sc === 413 || /413|请求体过大|payload too large/i.test(raw)) {
      return {
        title: '消息内容过长',
        desc: '可以删减部分内容，或新建一个对话后继续。',
        retryable: false,
        reauth: false,
        raw,
      };
    }
    if (sc === 403 || /403|权限不足|forbidden|not allowed/i.test(raw)) {
      return {
        title: '当前令牌没有访问权限',
        desc: '请检查令牌是否启用、模型白名单、IP 白名单或过期时间。',
        retryable: false,
        reauth: false,
        raw,
      };
    }
    if (/超时|timeout|timed out/i.test(raw)) {
      return {
        title: '等待模型响应超时',
        desc: '模型响应时间过长，已停止等待。你的消息已保留，可以重试。',
        retryable: true,
        reauth: false,
        raw,
      };
    }
    if (sc >= 500 || /502|503|504|upstream|上游|fetch failed|Failed to fetch|NetworkError|连接失败/i.test(raw) || c === 'SERVER' || c === 'TRANSPORT') {
      return {
        title: '服务暂时不可用',
        desc: '上游连接临时失败，你的输入已保留。可以稍后重试，或复制诊断信息反馈。',
        retryable: true,
        reauth: false,
        raw,
      };
    }
    if (/网络|network|offline/i.test(raw)) {
      return {
        title: '网络连接异常',
        desc: '请检查网络连接后重试。你的输入已保留。',
        retryable: true,
        reauth: false,
        raw,
      };
    }
    return {
      title: '请求未完成',
      desc: raw || '请稍后重试。',
      retryable: true,
      reauth: false,
      raw,
    };
  }

  /* ============================================================
     modal
     ============================================================ */
  function openModal({ title, sub = '', bodyHtml = '', submitText = '保存', cancelText = '取消', danger = false, onSubmit = null, onOpen = null }) {
    const root = $('#modalRoot');
    root.innerHTML = `
      <div class="modal-backdrop" data-modal-backdrop>
        <div class="modal" role="dialog" aria-modal="true">
          <div class="modal-head"><h3>${esc(title)}</h3>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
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
        if (btn && document.body.contains(btn)) { btn.disabled = false; if (btn.dataset.old) btn.textContent = btn.dataset.old; }
      }
    });
    if (onOpen) onOpen(form, close);
    const first = root.querySelector('.modal-body input:not([type=hidden]):not([disabled]), .modal-body select:not([disabled]), .modal-body textarea:not([disabled])');
    if (first) setTimeout(() => { if (document.body.contains(first)) first.focus(); }, 70);
    return { close, form };
  }

  /* ============================================================
     state
     ============================================================ */
  const VIEW_META = {
    chat: { title: '对话', sub: '与深度模型安静地聊一会儿' },
    personas: { title: '人设卡', sub: '挑选或写下此刻想对话的角色' },
    tokens: { title: '我的令牌', sub: '管理属于我的 API 密钥' },
    usage: { title: '我的用量', sub: '只属于我的调用统计与日志' },
    account: { title: '账户', sub: '统一认证会话与账户信息' },
  };
  const state = {
    view: 'chat',
    me: null,
    personas: { presets: [], mine: [], activeId: null },
    models: [],
    modelMeta: [],
    modelsLoaded: false,
    modelsPromise: null,
    chat: { messages: [], streaming: false, ac: null, convId: null, title: '新对话', followBottom: true },
    convs: [],
    convQuery: '',
    announcements: [],
    snippetTab: 'dsh',
    snippetTokenId: null,
    presets: [],
    tokens: [],
    logs: { page: 1, status: 'all' },
    usageDays: 7,
    busy: false,
  };

  /* ============================================================
     clock / greeting / sidebar drawer
     ============================================================ */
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
  function setGreeting() {
    const h = new Date().getHours();
    const word = h < 5 ? '夜深了' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
    const el = $('#pgGreeting');
    if (el) el.textContent = `${word}，今天想聊点什么？`;
  }

  function closeSidebar() {
    if (window.SenaraUI && window.SenaraUI.closeSidebar) window.SenaraUI.closeSidebar({ restore: false });
  }

  /* ============================================================
     navigation
     ============================================================ */
  async function showView(name) {
    if (!VIEW_META[name]) name = 'chat';
    state.view = name;
    if (typeof closeNotifPanel === 'function') closeNotifPanel();
    $$('#sideNav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
    $('#pageTitle').textContent = VIEW_META[name].title;
    $('#pageSub').textContent = VIEW_META[name].sub;
    try { history.replaceState(null, '', name === 'chat' ? '/portal' : '/portal#' + name); } catch {}
    const views = $('#views');
    if (views) views.scrollTop = 0;
    if (window.SenaraUI && window.SenaraUI.refresh) window.SenaraUI.refresh(document);
    if (name === 'chat') { syncChatTitle(); ensureChatModels(); renderPersonaSelect(); renderConvList(); restoreChatView(); applyDraft(); }
    else if (name === 'personas') loadPersonas();
    else if (name === 'tokens') loadTokens();
    else if (name === 'usage') loadUsage();
    else if (name === 'account') loadAccount();
  }

  function syncChatTitle() {
    const titleEl = $('#pageTitle');
    if (!titleEl || state.view !== 'chat') return;
    const hasTitle = !!(state.chat.messages.length && state.chat.title && state.chat.title !== '新对话');
    const mobile = window.matchMedia('(max-width: 860px)').matches;
    titleEl.textContent = mobile && hasTitle ? state.chat.title : VIEW_META.chat.title;
    const cur = $('#convCurrent');
    if (cur) {
      cur.hidden = !hasTitle;
      cur.textContent = hasTitle ? state.chat.title : '';
    }
  }

  /* ============================================================
     personas
     ============================================================ */
  async function loadPersonas() {
    try {
      const data = await api('/api/student/personas');
      state.personas.presets = data.presets || [];
      state.personas.mine = data.mine || [];
      renderPersonaCards();
      renderPersonaSelect();
    } catch (e) {
      if (e.name !== 'AuthError') toast('人设加载失败：' + e.message, 'err');
    }
  }

  function activePersonaObj() {
    const id = state.personas.activeId;
    if (id == null) return null;
    return [...state.personas.presets, ...state.personas.mine].find((p) => String(p.id) === String(id)) || null;
  }

  function updateChatSettingsSummary() {
    const el = $('#chatSettingsSummary');
    if (!el) return;
    const modelEl = $('#pgModel');
    const model = modelEl && modelEl.value ? modelEl.value : '未选择模型';
    const p = activePersonaObj();
    el.textContent = `${model} · ${p ? p.name : '原始模式'}`;
  }

  function setActivePersona(id) {
    state.personas.activeId = id;
    try { localStorage.setItem(LS.persona, String(id ?? '')); } catch {}
    renderPersonaCards();
    renderPersonaSelect();
  }

  function renderPersonaCards() {
    const presets = state.personas.presets || [];
    const mine = state.personas.mine || [];
    const activeId = state.personas.activeId;
    const card = (p, isMine) => `
      <article class="persona-card ${String(p.id) === String(activeId) ? 'is-active' : ''}" data-id="${p.id}">
        <div class="p-head">
          <span class="p-avatar">${esc((p.name || '?').slice(0, 1))}</span>
          <div style="min-width:0">
            <div class="p-name">${esc(p.name)}</div>
            <div class="p-tag">${esc(p.tagline || (isMine ? '我的人设' : '预设'))}</div>
          </div>
        </div>
        <div class="p-prompt">${esc(p.prompt)}</div>
        <div class="p-actions">
          ${String(p.id) === String(activeId)
            ? '<span class="badge gold">当前对话使用中</span>'
            : '<button type="button" class="btn btn-primary btn-sm js-p-use">使用</button>'}
          <button type="button" class="btn btn-ghost btn-sm js-p-dup">复制</button>
          ${isMine ? '<button type="button" class="btn btn-ghost btn-sm js-p-edit">编辑</button><button type="button" class="btn btn-ghost btn-sm js-p-del">删除</button>' : ''}
        </div>
      </article>`;
    $('#presetGrid').innerHTML = presets.length ? presets.map((p) => card(p, false)).join('') : '<div class="empty">暂无预设</div>';
    $('#myPersonaGrid').innerHTML = mine.length ? mine.map((p) => card(p, true)).join('') : '<div class="empty"><em>还没有自己的人设。</em>写下一位属于你的角色吧。</div>';
  }

  function renderPersonaSelect() {
    const sel = $('#pgPersona');
    if (!sel) return;
    const presets = state.personas.presets || [], mine = state.personas.mine || [];
    let html = '<option value="">不使用（原始模式）</option>';
    if (presets.length) html += `<optgroup label="预设">${presets.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</optgroup>`;
    if (mine.length) html += `<optgroup label="我的人设">${mine.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</optgroup>`;
    sel.innerHTML = html;
    const cur = state.personas.activeId;
    sel.value = cur != null && [...presets, ...mine].some((p) => String(p.id) === String(cur)) ? String(cur) : '';
    updateChatSettingsSummary();
  }

  function openPersonaModal(existing, opts = {}) {
    const source = existing || null;
    const duplicate = !!opts.duplicate;
    const isEdit = !!(source && !duplicate);
    const baseName = source ? (duplicate ? `${source.name} 副本` : source.name) : '';
    openModal({
      title: duplicate ? '复制人设' : (isEdit ? '编辑人设' : '新建人设'),
      sub: '人设会以最高优先级系统指令注入对话，可写清名字、性格、说话方式与禁止事项。',
      bodyHtml: `
        <div class="form-row"><label>人设名称</label><input name="name" maxlength="40" value="${esc(baseName)}" placeholder="例如：赛琳娜" required></div>
        <div class="form-row"><label>一句话形容（可选）</label><input name="tagline" maxlength="80" value="${source ? esc(source.tagline || '') : ''}" placeholder="例如：私立图书馆管理员 · 温柔神秘"></div>
        <div class="form-row"><label>设定内容</label><textarea name="prompt" rows="5" maxlength="4000" placeholder="你是「…」，…" required>${source ? esc(source.prompt) : ''}</textarea></div>`,
      submitText: duplicate ? '保存副本' : (isEdit ? '保存修改' : '保存人设'),
      onSubmit: async (data) => {
        const payload = { name: (data.name || '').trim(), tagline: (data.tagline || '').trim(), prompt: (data.prompt || '').trim() };
        if (!payload.name || !payload.prompt) throw new Error('请填写人设名称与设定内容');
        const r = isEdit ? await api('/api/student/personas/' + source.id, { method: 'PATCH', body: payload })
                         : await api('/api/student/personas', { method: 'POST', body: payload });
        toast(isEdit ? '人设已更新' : (duplicate ? '已保存人设副本' : '人设已保存'));
        await loadPersonas();
        if (!isEdit && r.item) setActivePersona(r.item.id);
      },
    });
  }

  function exportMyPersonas() {
    const items = (state.personas.mine || []).map((p) => ({ name: p.name, tagline: p.tagline || '', prompt: p.prompt || '' }));
    if (!items.length) { toast('还没有自己的人设可导出', 'err'); return; }
    const blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'senara-personas.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已导出 ${items.length} 个人设`);
  }

  async function importPersonaFile(file) {
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { toast('文件不是有效的 JSON', 'err'); return; }
    const arr = Array.isArray(data) ? data : (Array.isArray(data && data.personas) ? data.personas : (Array.isArray(data && data.items) ? data.items : [data]));
    const valid = arr.map((x) => ({
      name: String((x && x.name) || '').trim().slice(0, 40),
      tagline: String((x && x.tagline) || '').trim().slice(0, 80),
      prompt: String((x && (x.prompt || x.content)) || '').trim().slice(0, 4000),
    })).filter((x) => x.name && x.prompt);
    if (!valid.length) { toast('没有找到可导入的人设（需要 name 与 prompt）', 'err'); return; }
    let ok = 0, lastErr = '';
    for (const p of valid) {
      try { await api('/api/student/personas', { method: 'POST', body: p }); ok++; }
      catch (e) { lastErr = e.message || '导入失败'; }
    }
    await loadPersonas();
    if (ok) toast(`已导入 ${ok} 个人设${ok < valid.length && lastErr ? `，部分失败：${lastErr}` : ''}`);
    else toast(lastErr || '导入失败', 'err');
  }

  function bindPersonas() {
    $('#newPersonaBtn').addEventListener('click', () => openPersonaModal(null));
    const importBtn = $('#personaImportBtn');
    const fileInput = $('#personaFile');
    if (importBtn && fileInput) {
      importBtn.addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });
      fileInput.addEventListener('change', async () => { await importPersonaFile(fileInput.files && fileInput.files[0]); });
    }
    const exportBtn = $('#personaExportBtn');
    if (exportBtn) exportBtn.addEventListener('click', exportMyPersonas);
    const handler = async (e) => {
      const cardEl = e.target.closest('.persona-card');
      if (!cardEl) return;
      const id = Number(cardEl.dataset.id);
      const all = [...state.personas.presets, ...state.personas.mine];
      const p = all.find((x) => x.id === id);
      if (!p) return;
      if (e.target.closest('.js-p-use')) {
        setActivePersona(id);
        toast(`已选用人设「${p.name}」`);
        saveChatSettings();
        showView('chat');
      } else if (e.target.closest('.js-p-dup')) {
        openPersonaModal(p, { duplicate: true });
      } else if (e.target.closest('.js-p-edit')) {
        openPersonaModal(p);
      } else if (e.target.closest('.js-p-del')) {
        openModal({
          title: '删除人设',
          bodyHtml: `<p class="confirm-text">确定删除人设「${esc(p.name)}」吗？此操作无法恢复。</p>`,
          submitText: '删除', danger: true,
          onSubmit: async () => {
            await api('/api/student/personas/' + id, { method: 'DELETE' });
            if (String(state.personas.activeId) === String(id)) setActivePersona(null);
            toast('人设已删除');
            await loadPersonas();
          },
        });
      }
    };
    $('#presetGrid').addEventListener('click', handler);
    $('#myPersonaGrid').addEventListener('click', handler);
  }

  /* ============================================================
     chat
     ============================================================ */
  function applyModelList(models) {
    state.modelMeta = Array.isArray(models) ? models : [];
    state.models = state.modelMeta.map((m) => m.id);
    const sel = $('#pgModel');
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = state.models.length
        ? state.models.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')
        : '<option value="">暂无可用模型</option>';
      if (prev && state.models.includes(prev)) sel.value = prev;
    }
    state.modelsLoaded = true;
    updateChatSettingsSummary();
  }

  function ensureChatModels() {
    if (state.modelsLoaded) return Promise.resolve();
    if (state.modelsPromise) return state.modelsPromise;
    state.modelsPromise = (async () => {
      try {
        const res = await fetch('/api/public/status', { headers: { Accept: 'application/json' }, cache: 'no-store' });
        const data = res.ok ? await res.json() : null;
        if (data) {
          if (Array.isArray(data.models)) applyModelList(data.models);
          updateServiceStatus(!!data.online);
        }
      } catch {}
      if (!state.personas.presets.length && !state.personas.mine.length) loadPersonas();
      state.modelsPromise = null;
    })();
    return state.modelsPromise;
  }

  function updateServiceStatus(online) {
    const dot = $('#modelStatusDot');
    const text = $('#modelStatusText');
    const pill = $('#modelStatus');
    if (dot) dot.className = 'dot ' + (online ? 'ok' : 'off');
    if (text) text.textContent = online ? '模型在线' : '服务维护中';
    if (pill) pill.title = online ? '模型服务在线' : '模型服务暂不可用，稍后会自动重试';
  }

  async function refreshServiceStatus() {
    try {
      const res = await fetch('/api/public/status', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      state.modelMeta = Array.isArray(data.models) ? data.models : [];
      if (!state.modelsLoaded && Array.isArray(data.models) && data.models.length) applyModelList(data.models);
      updateServiceStatus(!!data.online);
    } catch {}
  }

  function startStatusPoll() {
    refreshServiceStatus();
    setInterval(refreshServiceStatus, 60000);
  }

  function readDrafts() {
    try { const d = JSON.parse(localStorage.getItem(LS.drafts) || '{}'); return d && typeof d === 'object' ? d : {}; } catch { return {}; }
  }
  function writeDrafts(map) {
    try { localStorage.setItem(LS.drafts, JSON.stringify(map)); } catch {}
  }
  function draftKey() { return state.chat.convId ? String(state.chat.convId) : 'new'; }
  function saveDraft() {
    const input = $('#pgInput');
    if (!input) return;
    const map = readDrafts();
    if (input.value.trim()) map[draftKey()] = input.value;
    else delete map[draftKey()];
    // 控制本地草稿体积
    const keys = Object.keys(map);
    if (keys.length > 60) for (const k of keys.slice(0, keys.length - 60)) delete map[k];
    writeDrafts(map);
  }
  function clearCurrentDraft() {
    const map = readDrafts();
    delete map[draftKey()];
    writeDrafts(map);
  }
  function applyDraft() {
    const input = $('#pgInput');
    if (!input) return;
    const v = readDrafts()[draftKey()] || '';
    input.value = v;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 170) + 'px';
  }

  function saveChat() {
    try {
      localStorage.setItem(LS.chat, JSON.stringify({ messages: state.chat.messages, model: $('#pgModel').value, convId: state.chat.convId, title: state.chat.title }));
      if (state.chat.convId) localStorage.setItem(LS.conv, String(state.chat.convId));
      else localStorage.removeItem(LS.conv);
    } catch {}
  }
  function loadChat() {
    try {
      const raw = localStorage.getItem(LS.chat);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (!d || !Array.isArray(d.messages) || !d.messages.length) return;
      state.chat.messages = d.messages;
      state.chat.convId = d.convId || null;
      state.chat.title = d.title || '新对话';
      if (d.model) {
        const apply = () => {
          const sel = $('#pgModel');
          if (!sel) return false;
          if ([...sel.options].some((o) => o.value === d.model)) { sel.value = d.model; updateChatSettingsSummary(); return true; }
          return false;
        };
        if (!apply()) setTimeout(apply, 300);
      }
    } catch {}
  }

  function saveChatSettings() {
    try {
      localStorage.setItem(LS.system, $('#pgSystem') ? ($('#pgSystem').value || '') : '');
      localStorage.setItem(LS.temp, $('#pgTemp') ? $('#pgTemp').value : '0.7');
      localStorage.setItem(LS.max, $('#pgMax') ? $('#pgMax').value : '1024');
    } catch {}
    api('/api/student/prefs', { method: 'PATCH', body: {
      system: $('#pgSystem') ? ($('#pgSystem').value || '') : '',
      temperature: Number($('#pgTemp') ? $('#pgTemp').value : 0.7),
      max_tokens: Number($('#pgMax') ? $('#pgMax').value : 1024),
      model: $('#pgModel') ? $('#pgModel').value : undefined,
      persona_id: state.personas.activeId,
    } }).catch(() => {});
  }
  function loadChatSettings(prefs) {
    try {
      const sys = prefs && prefs.system !== undefined ? prefs.system : localStorage.getItem(LS.system);
      if (sys && $('#pgSystem')) $('#pgSystem').value = sys;
      const temp = prefs && prefs.temperature !== undefined ? prefs.temperature : localStorage.getItem(LS.temp);
      if (temp != null && $('#pgTemp')) { $('#pgTemp').value = temp; $('#pgTempVal').textContent = tempLabel(temp); }
      const max = prefs && prefs.max_tokens !== undefined ? prefs.max_tokens : localStorage.getItem(LS.max);
      if (max && $('#pgMax')) $('#pgMax').value = max;
      if (prefs && prefs.model) {
        const sel = $('#pgModel');
        if (sel && [...sel.options].some((o) => o.value === prefs.model)) sel.value = prefs.model;
      }
      if (prefs && prefs.persona_id && state.personas.activeId == null) {
        const all = [...state.personas.presets, ...state.personas.mine];
        if (all.some((p) => String(p.id) === String(prefs.persona_id))) {
          state.personas.activeId = Number(prefs.persona_id);
          renderPersonaSelect();
        }
      }
    } catch {}
    updateChatSettingsSummary();
  }

  function mdToHtml(src) {
    if (window.SenaraMD && typeof window.SenaraMD.render === 'function') return window.SenaraMD.render(src);
    return esc(src).replace(/\n/g, '<br>');
  }

  function pgAtBottom() {
    const chat = $('#pgChat');
    if (!chat) return true;
    return chat.scrollHeight - chat.scrollTop - chat.clientHeight < 96;
  }

  function pgSyncJump() {
    const btn = $('#chatJumpBottom');
    const chat = $('#pgChat');
    if (!btn || !chat) return;
    btn.hidden = chat.scrollHeight <= chat.clientHeight + 4 || pgAtBottom();
  }

  function pgScroll(force = false) {
    const chat = $('#pgChat');
    if (!chat) return;
    if (force || state.chat.followBottom) chat.scrollTop = chat.scrollHeight;
    pgSyncJump();
  }

  function quickstartDismissKey() {
    const sid = state.me && state.me.student_id ? state.me.student_id : 'guest';
    return LS.quickstartPrefix + sid;
  }

  function renderQuickStart() {
    const root = $('#quickStart');
    if (!root) return;
    const me = state.me;
    let dismissed = false;
    try { dismissed = localStorage.getItem(quickstartDismissKey()) === '1'; } catch {}
    const hasMessages = !!(me && (Number(me.total_requests || 0) > 0 || state.convs.some((c) => Number(c.message_count || 0) > 0)));
    const hasTokens = !!(me && (Number(me.token_count || 0) > 0 || (state.tokens || []).length > 0));
    if (!me || dismissed || (hasMessages && hasTokens)) { root.hidden = true; root.innerHTML = ''; return; }
    root.hidden = false;
    root.innerHTML = `<div class="quickstart-head"><b>快速开始</b><button type="button" class="quickstart-dismiss js-qs-dismiss">暂不需要</button></div>
      <div class="quickstart-list">
        <div class="quickstart-step ${hasMessages ? 'done' : ''}"><span class="quickstart-check">${hasMessages ? '✓' : '1'}</span><span class="quickstart-step-text">发送第一条消息</span></div>
        <div class="quickstart-step ${hasTokens ? 'done' : ''}"><span class="quickstart-check">${hasTokens ? '✓' : '2'}</span><span class="quickstart-step-text">创建 API 令牌</span>${hasTokens ? '' : '<button type="button" class="quickstart-action js-qs-go" data-target="tokens">去创建</button>'}</div>
        <div class="quickstart-step"><span class="quickstart-check">3</span><span class="quickstart-step-text">接入你的客户端</span><button type="button" class="quickstart-action js-qs-go" data-target="integration">查看接入</button></div>
      </div>`;
  }

  function renderEmpty() {
    const chat = $('#pgChat');
    chat.innerHTML = `<div class="pg-empty" id="pgEmpty">
        <span class="pg-empty-mark">s</span>
        <p class="pg-empty-title" id="pgGreeting">今天想聊点什么？</p>
        <p class="pg-empty-sub">选择人设与模型，输入消息，流式响应会实时出现在这里。</p>
        <div class="suggest-row" id="suggestRow">
          <button type="button" class="suggest-chip">帮我写一段优雅的自我介绍</button>
          <button type="button" class="suggest-chip">用三句话解释什么是注意力机制</button>
          <button type="button" class="suggest-chip">给今晚的自习列一个计划</button>
        </div>
        <button type="button" class="empty-integration-link js-empty-integration" id="emptyIntegrationLink">已有客户端？查看 API 接入方式 →</button>
        <div class="quickstart" id="quickStart" hidden></div>
      </div>`;
    setGreeting();
    bindSuggest();
    renderQuickStart();
    pgSyncJump();
  }

  function bindSuggest() {
    const row = $('#suggestRow');
    if (!row) return;
    row.addEventListener('click', (e) => {
      const b = e.target.closest('.suggest-chip');
      if (b) pgSendMessage(b.textContent.trim());
    });
  }

  function pgHideEmpty() { const e = $('#pgEmpty'); if (e) e.remove(); }

  function addUserEl(text, index) {
    pgHideEmpty();
    state.chat.followBottom = true;
    const chat = $('#pgChat');
    const el = document.createElement('div');
    el.className = 'msg user';
    const block = document.createElement('div');
    block.className = 'user-block';
    const b = document.createElement('div');
    b.className = 'bubble-user';
    b.textContent = text;
    const actions = document.createElement('div');
    actions.className = 'user-actions';
    actions.innerHTML = `<button type="button" class="msg-act js-edit-user" data-index="${Number.isInteger(index) ? index : ''}">编辑</button>`;
    block.appendChild(b);
    block.appendChild(actions);
    el.appendChild(block);
    chat.appendChild(el);
    pgScroll(true);
  }

  function addAssistantEl() {
    pgHideEmpty();
    state.chat.followBottom = true;
    const chat = $('#pgChat');
    const el = document.createElement('div');
    el.className = 'msg assistant';
    el.innerHTML = `<div class="msg-avatar">s</div><div class="msg-body"><div class="msg-content"></div><div class="msg-meta"></div><div class="msg-actions"><button type="button" class="msg-act js-copy">复制</button><button type="button" class="msg-act js-regen">重新生成</button></div></div>`;
    chat.appendChild(el);
    pgScroll(true);
    return el;
  }

  function ptBusy(busy) {
    state.chat.streaming = busy;
    const send = $('#pgSend'), stop = $('#pgStop');
    if (send) send.disabled = busy;
    if (stop) stop.hidden = !busy;
  }

  function restoreChatView() {
    const chat = $('#pgChat');
    if (!state.chat.messages.length) { renderEmpty(); return; }
    chat.innerHTML = '';
    state.chat.followBottom = true;
    state.chat.messages.forEach((m, i) => {
      if (m.role === 'user') addUserEl(m.content, i);
      else {
        const el = addAssistantEl();
        el.dataset.raw = m.content || '';
        el.querySelector('.msg-content').innerHTML = mdToHtml(m.content);
        el.querySelector('.msg-meta').textContent = m.meta || '';
      }
    });
    pgScroll(true);
  }

  function composerText() { return ($('#pgInput').value || '').trim(); }

  function openReauthModal(onDone) {
    openModal({
      title: '重新验证统一认证',
      sub: '验证成功后会自动重试刚才的消息，当前对话不会丢失。',
      bodyHtml: `<div class="form-row"><label for="reauthPassword">统一认证密码</label><input id="reauthPassword" name="password" type="password" autocomplete="current-password" placeholder="输入统一认证密码" required /></div>`,
      submitText: '验证并继续',
      onSubmit: async (data) => {
        const pw = String(data.password || '');
        if (!pw) throw new Error('请输入统一认证密码');
        await api('/api/student/relogin', { method: 'POST', body: { password: pw } });
        toast('统一认证已恢复');
        try { await refreshMe(); } catch {}
        if (onDone) setTimeout(() => { onDone(); }, 140);
      },
    });
  }

  async function pgSendMessage(text) {
    const pg = state.chat;
    if (pg.streaming) return;
    const content = (text || '').trim();
    if (!content) return;
    const model = $('#pgModel').value;
    if (!model) { toast('暂无可用模型，请稍后再试', 'err'); return; }

    pg.followBottom = true;
    pg.messages.push({ role: 'user', content });
    addUserEl(content, pg.messages.length - 1);
    const input = $('#pgInput');
    input.value = ''; input.style.height = 'auto';
    clearCurrentDraft();

    if (!pg.convId) await ensureConv();
    await persistConv();

    const persona = activePersonaObj();
    const reqMessages = [];
    for (const m of pg.messages) reqMessages.push({ role: m.role, content: m.content });
    const sys = $('#pgSystem') ? ($('#pgSystem').value || '').trim() : '';
    if (sys) reqMessages.unshift({ role: 'system', content: sys });
    const body = {
      model,
      messages: reqMessages,
      stream: true,
      stream_options: { include_usage: true },
      temperature: Number($('#pgTemp').value),
      max_tokens: Number($('#pgMax').value) || undefined,
    };
    if (persona) body.persona = { name: persona.name, prompt: persona.prompt };

    const el = addAssistantEl();
    const contentEl = el.querySelector('.msg-content');
    const metaEl = el.querySelector('.msg-meta');
    const actionsEl = el.querySelector('.msg-actions');
    actionsEl.style.display = 'none';
    contentEl.innerHTML = '<span class="msg-wait">正在连接模型…</span>';

    const ac = new AbortController();
    pg.ac = ac;
    ptBusy(true);

    const t0 = performance.now();
    let acc = '', usage = null, ttft = null, first = true, aborted = false, errMsg = null;
    let errStatus = 0, errCode = '', requestId = null, timedOut = false;
    let rafId = 0, waitTimer = 0;
    const stopWait = () => { if (waitTimer) { clearInterval(waitTimer); waitTimer = 0; } };
    const timeoutId = setTimeout(() => { timedOut = true; ac.abort(); }, 180000);
    waitTimer = setInterval(() => {
      const w = contentEl.querySelector('.msg-wait');
      if (!w) return;
      const sec = ((performance.now() - t0) / 1000).toFixed(1);
      w.textContent = `等待模型响应 ${sec}s`;
    }, 200);
    const paintStream = () => {
      rafId = 0;
      contentEl.innerHTML = mdToHtml(acc) + '<span class="caret"></span>';
      if (state.chat.followBottom) pgScroll(); else pgSyncJump();
    };

    try {
      const res = await fetch('/api/portal/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal: ac.signal,
        credentials: 'same-origin',
      });
      requestId = res.headers.get('x-request-id') || null;
      if (!res.ok) {
        let j = null;
        try { j = await res.json(); } catch {}
        const err = new Error((j && j.error && j.error.message) || `请求失败（HTTP ${res.status}）`);
        err.code = j && j.error && j.error.code;
        err.status = res.status;
        err.requestId = requestId;
        throw err;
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
          if (j.error) {
            const err = new Error(j.error.message || '上游错误');
            err.code = j.error.code || '';
            err.requestId = requestId;
            throw err;
          }
          if (j.usage) usage = j.usage;
          const d = j.choices && j.choices[0] && j.choices[0].delta;
          if (d && typeof d.content === 'string' && d.content) {
            if (first) { ttft = performance.now() - t0; first = false; stopWait(); }
            acc += d.content;
            if (!rafId) rafId = requestAnimationFrame(paintStream);
          }
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') {
        if (timedOut) { errMsg = '等待模型响应超时'; errCode = 'TIMEOUT'; }
        else aborted = true;
      } else {
        errMsg = (e && e.message) || String(e);
        errStatus = Number(e && e.status) || 0;
        errCode = (e && e.code) || '';
        requestId = (e && e.requestId) || requestId;
      }
    }
    clearTimeout(timeoutId);
    stopWait();

    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    const total = performance.now() - t0;
    ptBusy(false);
    pg.ac = null;

    let info = null;
    if (errMsg) {
      info = friendlyErrorInfo(errMsg, errStatus, errCode);
      el._diag = JSON.stringify({
        time: new Date().toISOString(), model, status: errStatus || null,
        code: errCode || null, requestId: requestId || null, message: errMsg,
      }, null, 2);
      const rawHtml = acc ? mdToHtml(acc) : '';
      contentEl.innerHTML = rawHtml + `<div class="msg-error-card">
        <div class="msg-error-head">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.3"/><path d="M8 4.6v4.2M8 11.2v.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          <span>${esc(info.title)}</span>
        </div>
        <p class="msg-error-desc">${esc(info.desc)}</p>
        <div class="msg-error-actions">
          ${info.reauth ? '<button type="button" class="msg-error-btn primary js-reauth">重新验证并继续</button>' : ''}
          ${info.retryable ? '<button type="button" class="msg-error-btn primary js-retry">重试</button>' : ''}
          <button type="button" class="msg-error-btn js-copy-diag">复制诊断</button>
        </div>
      </div>`;
    } else if (aborted) {
      contentEl.innerHTML = acc ? mdToHtml(acc) : '<span class="msg-placeholder">（已停止）</span>';
    } else {
      contentEl.innerHTML = acc ? mdToHtml(acc) : '<span class="msg-placeholder">（空响应）</span>';
    }

    const bits = [];
    bits.push(aborted ? '已停止' : `耗时 ${(total / 1000).toFixed(2)} s`);
    if (ttft != null) bits.push(`首字 ${(ttft / 1000).toFixed(2)} s`);
    if (usage) bits.push(`tokens ${fmtNum(usage.prompt_tokens)} → ${fmtNum(usage.completion_tokens)}（共 ${fmtNum(usage.total_tokens)}）`);
    metaEl.textContent = errMsg ? '' : bits.join(' · ');
    $('#pgMeta').textContent = errMsg ? '请求失败' : bits.join(' · ');
    if (acc && !errMsg) {
      el.dataset.raw = acc;
      actionsEl.style.display = '';
      pg.messages.push({ role: 'assistant', content: acc, meta: bits.join(' · ') });
    }
    saveChat();
    await persistConv();
    pgScroll();
  }

  function openEditUserModal(index) {
    const msg = state.chat.messages[index];
    if (!msg || msg.role !== 'user') return;
    const later = state.chat.messages.length - index - 1;
    openModal({
      title: '编辑消息',
      sub: later > 0 ? '发送后将从此处重新开始，这条消息之后的内容会被替换。' : '发送后会重新生成这条消息的回复。',
      bodyHtml: `<div class="form-row"><label for="editUserContent">消息内容</label><textarea id="editUserContent" name="content" rows="5" maxlength="20000" required>${esc(msg.content)}</textarea></div>`,
      submitText: '保存并重发',
      onSubmit: async (data) => {
        const content = String(data.content || '').trim();
        if (!content) throw new Error('请输入消息内容');
        state.chat.messages.splice(index);
        restoreChatView();
        saveChat();
        setTimeout(() => { pgSendMessage(content); }, 120);
      },
    });
  }

  async function pgRegenerate() {
    if (state.chat.streaming) return;
    const msgs = state.chat.messages;
    if (!msgs.length) return;
    let lastUser = null;
    while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop();
    if (msgs.length && msgs[msgs.length - 1].role === 'user') lastUser = msgs.pop();
    restoreChatView();
    saveChat();
    if (lastUser) await pgSendMessage(lastUser.content);
  }

  /* ============================================================
     conversations (server-side history)
     ============================================================ */
  async function loadConvs(q = state.convQuery) {
    const query = String(q ?? '').trim();
    state.convQuery = query;
    try {
      const data = await api('/api/student/conversations' + (query ? '?q=' + encodeURIComponent(query) : ''));
      state.convs = data.items || [];
      renderConvList();
    } catch (e) { if (e.name !== 'AuthError') console.error(e); }
  }

  function clearConvSearch() {
    state.convQuery = '';
    const input = $('#convSearch');
    if (input) input.value = '';
    const clear = $('#convSearchClear');
    if (clear) clear.hidden = true;
  }

  function renderConvList() {
    const wrap = $('#convList');
    if (!wrap) return;
    const cnt = $('#convCount');
    if (cnt) cnt.textContent = String(state.convs.length);
    if (!state.convs.length) {
      wrap.innerHTML = `<div class="conv-empty">${state.convQuery ? '没有找到匹配的对话' : '还没有历史对话'}</div>`;
    } else {
      wrap.innerHTML = state.convs.map((c) => `
        <div class="conv-item ${Number(c.id) === Number(state.chat.convId) ? 'is-active' : ''}" data-id="${c.id}">
          <div class="conv-main">
            <div class="conv-title">${esc(c.title || '新对话')}</div>
            <div class="conv-sub">${Number(c.pinned) ? '已置顶 · ' : ''}${c.message_count} 条消息 · ${fmtTime(c.updated_at)}</div>
          </div>
          <button type="button" class="conv-more js-conv-more" title="重命名 / 置顶 / 导出" aria-label="对话操作">⋯</button>
          <button type="button" class="conv-del js-conv-del" title="删除对话" aria-label="删除对话">×</button>
        </div>`).join('');
    }
    syncChatTitle();
  }

  function openConvMenu(c) {
    if (!c) return;
    openModal({
      title: '对话操作',
      sub: `「${c.title || '新对话'}」 · ${c.message_count || 0} 条消息`,
      bodyHtml: `
        <div class="form-row"><label>对话名称</label><input name="title" maxlength="60" value="${esc(c.title || '')}" placeholder="例如：论文修改思路" required /></div>
        <div class="conv-menu-actions">
          <button type="button" class="btn btn-ghost btn-sm js-menu-pin">${Number(c.pinned) ? '取消置顶' : '置顶对话'}</button>
          <button type="button" class="btn btn-ghost btn-sm js-menu-export">导出 Markdown</button>
          <button type="button" class="btn btn-ghost btn-sm js-menu-delete" style="margin-left:auto">删除对话</button>
        </div>
        <p class="conv-menu-hint">置顶的对话会显示在历史列表顶部；删除后无法恢复。</p>`,
      submitText: '保存名称',
      cancelText: '关闭',
      onSubmit: async (data) => {
        const title = String(data.title || '').trim();
        if (!title) throw new Error('请输入对话名称');
        const res = await api('/api/student/conversations/' + c.id, { method: 'PATCH', body: { title } });
        if (Number(state.chat.convId) === Number(c.id)) {
          state.chat.title = (res.item && res.item.title) || title;
          saveChat();
          syncChatTitle();
        }
        await loadConvs();
        toast('对话已重命名');
      },
      onOpen: (form, close) => {
        const pinBtn = form.querySelector('.js-menu-pin');
        if (pinBtn) pinBtn.addEventListener('click', async () => {
          pinBtn.disabled = true;
          try {
            await api('/api/student/conversations/' + c.id, { method: 'PATCH', body: { pinned: Number(c.pinned) ? 0 : 1 } });
            toast(Number(c.pinned) ? '已取消置顶' : '已置顶对话');
            close();
            await loadConvs();
          } catch (e) { pinBtn.disabled = false; toast(e.message || '操作失败', 'err'); }
        });
        const exportBtn = form.querySelector('.js-menu-export');
        if (exportBtn) exportBtn.addEventListener('click', async () => {
          exportBtn.disabled = true;
          try { await exportConversation(c.id); close(); }
          catch (e) { exportBtn.disabled = false; toast(e.message || '导出失败', 'err'); }
        });
        const deleteBtn = form.querySelector('.js-menu-delete');
        if (deleteBtn) deleteBtn.addEventListener('click', () => { close(); promptDeleteConv(c); });
      },
    });
  }

  function promptDeleteConv(c) {
    if (!c) return;
    openModal({
      title: '删除对话',
      bodyHtml: `<p class="confirm-text">确定删除「${esc(c.title || '新对话')}」吗？删除后无法恢复。</p>`,
      submitText: '删除', danger: true,
      onSubmit: async () => { await deleteConv(Number(c.id)); },
    });
  }

  async function ensureConv() {
    if (state.chat.convId) return state.chat.convId;
    try {
      const data = await api('/api/student/conversations', { method: 'POST', body: { model: $('#pgModel') ? $('#pgModel').value : '', persona_id: state.personas.activeId } });
      state.chat.convId = data.item.id;
      state.chat.title = data.item.title || '新对话';
      localStorage.setItem(LS.conv, String(state.chat.convId));
      clearConvSearch();
      await loadConvs('');
      return state.chat.convId;
    } catch (e) {
      if (e.name !== 'AuthError') console.error('创建对话失败', e);
      return null;
    }
  }

  async function persistConv() {
    if (!state.chat.convId) return;
    try {
      const item = await api('/api/student/conversations/' + state.chat.convId, { method: 'PATCH', body: {
        messages: state.chat.messages,
        model: $('#pgModel') ? $('#pgModel').value : '',
        persona_id: state.personas.activeId,
      } });
      if (item && item.item) state.chat.title = item.item.title || state.chat.title;
      saveChat();
      await loadConvs();
    } catch (e) { if (e.name !== 'AuthError') console.error('保存对话失败', e); }
  }

  async function openConv(id) {
    if (state.chat.streaming && state.chat.ac) state.chat.ac.abort();
    try {
      const data = await api('/api/student/conversations/' + id);
      const item = data.item;
      state.chat.convId = item.id;
      state.chat.title = item.title || '新对话';
      state.chat.messages = Array.isArray(item.messages) ? item.messages : [];
      if (item.model) { const sel = $('#pgModel'); if (sel && [...sel.options].some((o) => o.value === item.model)) sel.value = item.model; }
      if (item.persona_id) setActivePersona(item.persona_id);
      updateChatSettingsSummary();
      saveChat();
      restoreChatView();
      renderConvList();
      showView('chat');
      closeSidebar();
    } catch (e) { if (e.name !== 'AuthError') toast('打开对话失败：' + e.message, 'err'); }
  }

  async function deleteConv(id) {
    try {
      await api('/api/student/conversations/' + id, { method: 'DELETE' });
      const drafts = readDrafts(); delete drafts[String(id)]; writeDrafts(drafts);
      if (Number(state.chat.convId) === Number(id)) {
        state.chat.convId = null;
        state.chat.messages = [];
        state.chat.title = '新对话';
        try { localStorage.removeItem(LS.chat); localStorage.removeItem(LS.conv); } catch {}
        renderEmpty();
      }
      await loadConvs();
      toast('对话已删除');
    } catch (e) { if (e.name !== 'AuthError') toast(e.message, 'err'); }
  }

  function pgReset() {
    if (state.chat.streaming && state.chat.ac) state.chat.ac.abort();
    state.chat.messages = [];
    state.chat.convId = null;
    state.chat.title = '新对话';
    state.chat.followBottom = true;
    clearConvSearch();
    try { localStorage.removeItem(LS.chat); localStorage.removeItem(LS.conv); } catch {}
    renderEmpty();
    $('#pgMeta').textContent = '';
    const input = $('#pgInput');
    input.value = ''; input.style.height = 'auto';
    saveChat();
    loadConvs('');
  }

  function bindChat() {
    const onParam = () => { $('#pgTempVal').textContent = tempLabel($('#pgTemp').value); saveChatSettings(); };
    $('#pgTemp').addEventListener('input', () => { $('#pgTempVal').textContent = tempLabel($('#pgTemp').value); });
    $('#pgTemp').addEventListener('change', onParam);
    $('#pgMax').addEventListener('change', saveChatSettings);
    $('#pgSystem').addEventListener('change', saveChatSettings);
    $('#pgModel').addEventListener('change', () => { updateChatSettingsSummary(); saveChatSettings(); persistConv(); });
    $('#pgPersona').addEventListener('change', (e) => {
      const v = e.target.value;
      setActivePersona(v === '' ? null : Number(v));
      const p = activePersonaObj();
      updateChatSettingsSummary();
      toast(p ? `已切换人设「${p.name}」` : '已切回原始模式');
      saveChatSettings();
      persistConv();
    });

    const settingsToggle = $('#chatSettingsToggle');
    const settingsView = $('#view-chat');
    if (settingsToggle && settingsView) {
      settingsToggle.addEventListener('click', () => {
        const open = settingsView.classList.toggle('settings-open');
        settingsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !settingsView.classList.contains('settings-open')) return;
        if (document.body.classList.contains('sidebar-open') || document.querySelector('.modal')) return;
        settingsView.classList.remove('settings-open');
        settingsToggle.setAttribute('aria-expanded', 'false');
        settingsToggle.focus({ preventScroll: true });
      });
    }
    $('#pgForm').addEventListener('submit', (e) => { e.preventDefault(); pgSendMessage(composerText()); });
    $('#pgInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#pgForm').requestSubmit(); }
    });
    $('#pgInput').addEventListener('input', (e) => {
      const ta = e.target; ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 170) + 'px';
      saveDraft();
    });
    $('#pgStop').addEventListener('click', () => { if (state.chat.ac) state.chat.ac.abort(); });
    $('#pgClear').addEventListener('click', pgReset);
    $('#newChatBtn').addEventListener('click', () => { pgReset(); showView('chat'); closeSidebar(); });
    $('#pgExport').addEventListener('click', exportChatMarkdown);

    // smart scroll: follow the stream only while the user stays near the bottom
    const chatEl = $('#pgChat');
    if (chatEl) {
      chatEl.addEventListener('scroll', () => {
        state.chat.followBottom = pgAtBottom();
        pgSyncJump();
      }, { passive: true });
    }
    const jumpBtn = $('#chatJumpBottom');
    if (jumpBtn) jumpBtn.addEventListener('click', () => {
      const chat = $('#pgChat');
      if (!chat) return;
      state.chat.followBottom = true;
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      chat.scrollTo({ top: chat.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
      pgSyncJump();
    });
    window.addEventListener('resize', () => { syncChatTitle(); pgSyncJump(); });

    // history search (Ctrl / Cmd + K)
    const search = $('#convSearch');
    const searchClear = $('#convSearchClear');
    let searchTimer = 0;
    if (search) {
      search.addEventListener('input', () => {
        if (searchClear) searchClear.hidden = !search.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { loadConvs(search.value.trim()); }, 240);
      });
      search.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          search.value = '';
          if (searchClear) searchClear.hidden = true;
          loadConvs('');
          search.blur();
        }
      });
      if (searchClear) searchClear.addEventListener('click', () => {
        search.value = '';
        searchClear.hidden = true;
        loadConvs('');
        search.focus();
      });
      document.addEventListener('keydown', (e) => {
        if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'k') return;
        if (document.querySelector('.modal')) return;
        e.preventDefault();
        if (window.matchMedia('(max-width: 860px)').matches) {
          if (window.SenaraUI && window.SenaraUI.openSidebar) window.SenaraUI.openSidebar();
          setTimeout(() => { if (document.body.contains(search)) search.focus(); }, 100);
        } else {
          search.focus();
          search.select();
        }
      });
    }

    // conversation list
    $('#convList').addEventListener('click', (e) => {
      const item = e.target.closest('.conv-item');
      if (!item) return;
      const c = state.convs.find((x) => String(x.id) === String(item.dataset.id));
      if (e.target.closest('.js-conv-more')) {
        e.stopPropagation();
        openConvMenu(c);
        return;
      }
      if (e.target.closest('.js-conv-del')) {
        promptDeleteConv(c || { id: Number(item.dataset.id), title: item.querySelector('.conv-title')?.textContent || '新对话' });
        return;
      }
      openConv(Number(item.dataset.id));
    });

    // presets
    $('#pgPresetApply').addEventListener('click', () => {
      const sel = $('#pgPresetSel');
      const p = state.presets.find((x) => String(x.id) === sel.value);
      if (!p) { toast('先选一个预设', 'err'); return; }
      $('#pgSystem').value = p.content;
      saveChatSettings();
      toast(`已填入预设「${p.name}」`);
    });
    $('#pgPresetSave').addEventListener('click', () => {
      const content = ($('#pgSystem').value || '').trim();
      if (!content) { toast('系统提示词为空，先写点东西', 'err'); return; }
      openModal({
        title: '保存为预设',
        bodyHtml: `<div class="form-row"><label>预设名称</label><input name="name" maxlength="40" placeholder="例如：严谨解题 / 英文润色" required></div>`,
        submitText: '保存预设',
        onSubmit: async (data) => {
          const name = (data.name || '').trim();
          if (!name) throw new Error('请填写预设名称');
          await api('/api/student/presets', { method: 'POST', body: { name, content } });
          toast('预设已保存');
          await loadPresets();
        },
      });
    });
    $('#pgPresetDel').addEventListener('click', async () => {
      const sel = $('#pgPresetSel');
      if (!sel.value) { toast('先选一个预设', 'err'); return; }
      const p = state.presets.find((x) => String(x.id) === sel.value);
      if (!p) return;
      openModal({
        title: '删除预设',
        bodyHtml: `<p class="confirm-text">确定删除预设「${esc(p.name)}」吗？</p>`,
        submitText: '删除', danger: true,
        onSubmit: async () => {
          await api('/api/student/presets/' + p.id, { method: 'DELETE' });
          toast('预设已删除');
          await loadPresets();
        },
      });
    });

    $('#pgChat').addEventListener('click', async (e) => {
      const editBtn = e.target.closest('.js-edit-user');
      if (editBtn) {
        if (state.chat.streaming) { toast('请先停止当前回答再编辑', 'err'); return; }
        const idx = Number(editBtn.dataset.index);
        if (Number.isInteger(idx)) openEditUserModal(idx);
        return;
      }
      const cp = e.target.closest('.js-copy');
      if (cp) {
        const msg = cp.closest('.msg.assistant');
        const raw = msg ? msg.dataset.raw : '';
        const content = raw != null ? raw : (msg ? msg.querySelector('.msg-content').innerText : '');
        copyText(content || '', cp);
        return;
      }
      const rg = e.target.closest('.js-regen');
      if (rg) {
        const msg = rg.closest('.msg.assistant');
        const isLast = msg === $('#pgChat').querySelector('.msg.assistant:last-of-type');
        if (!isLast) { toast('只能重新生成最后一条回答', 'err'); return; }
        await pgRegenerate();
        return;
      }
      if (e.target.closest('.js-retry')) {
        await pgRegenerate();
        return;
      }
      const diagBtn = e.target.closest('.js-copy-diag');
      if (diagBtn) {
        const msg = diagBtn.closest('.msg');
        copyText((msg && msg._diag) || '没有可用的诊断信息', diagBtn);
        return;
      }
      if (e.target.closest('.js-reauth')) {
        openReauthModal(() => { pgRegenerate(); });
        return;
      }
      if (e.target.closest('.js-empty-integration')) {
        await goIntegration();
        return;
      }
      if (e.target.closest('.js-qs-dismiss')) {
        try { localStorage.setItem(quickstartDismissKey(), '1'); } catch {}
        const qs = $('#quickStart');
        if (qs) { qs.hidden = true; qs.innerHTML = ''; }
        return;
      }
      const qsGo = e.target.closest('.js-qs-go');
      if (qsGo) {
        if (qsGo.dataset.target === 'tokens') await showView('tokens');
        else await goIntegration();
      }
    });

  }

  async function goIntegration() {
    await showView('tokens');
    closeSidebar();
    setTimeout(() => {
      const card = $('#endpointCard');
      if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  }

  async function loadPresets() {
    try {
      const data = await api('/api/student/presets');
      state.presets = data.items || [];
      const sel = $('#pgPresetSel');
      if (sel) sel.innerHTML = '<option value="">选择已保存的预设…</option>' + state.presets.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    } catch (e) { if (e.name !== 'AuthError') console.error(e); }
  }

  function downloadChatMarkdown(title, msgs) {
    if (!Array.isArray(msgs) || !msgs.length) { toast('当前对话为空，没有可导出的内容', 'err'); return; }
    const lines = [`# ${title || '对话记录'}`, '', `> ${new Date().toLocaleString()} · senara`, ''];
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
    a.download = `senara-chat-${String(title || '对话').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 24)}.md`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportChatMarkdown() {
    downloadChatMarkdown(state.chat.title, state.chat.messages || []);
  }

  async function exportConversation(id) {
    const data = await api('/api/student/conversations/' + id);
    const item = data.item || {};
    downloadChatMarkdown(item.title, Array.isArray(item.messages) ? item.messages : []);
  }

  /* ============================================================
     tokens
     ============================================================ */
  function limBits(t) {
    const bits = [];
    if (t.rpm_limit) bits.push(`≤${t.rpm_limit}/min`);
    if (t.max_concurrency) bits.push(`并发≤${t.max_concurrency}`);
    if (t.quota_tokens) {
      const period = t.quota_period === 'daily' ? '每日' : (t.quota_period === 'monthly' ? '每月' : '累计');
      bits.push(`${period} ${fmtCompact(t.quota_used != null ? t.quota_used : t.total_tokens)} / ${fmtCompact(t.quota_tokens)}`);
    }
    if (t.allowed_models && t.allowed_models.length) bits.push(`模型 ${t.allowed_models.join('/')}`);
    if (t.allowed_ips) bits.push('IP 白名单');
    if (t.expires_at) bits.push(t.expired ? '已过期' : `至 ${fmtTime(t.expires_at)}`);
    return bits;
  }

  function snippetModel() { return state.models[0] || 'deepseek-r1'; }

  function snippetTemplates() {
    const base = location.origin + '/v1';
    const model = snippetModel();
    return {
      dsh: `# 在 DSH profile 的 cordis.patch.yml 中，
# 将以下 provider 加入现有 llm-pi-ai 配置的 providers 下：
      senara:
        displayName: Senara
        apiKeyEnv: SENARA_API_KEY
        api: openai-completions
        baseURL: ${base}
        models:
          - id: ${model}
            name: ${model}
            contextWindow: 131072
            maxTokens: 32768
            input:
              - text

# 将令牌密钥写入环境变量：
# export SENARA_API_KEY="sk-你的令牌"`,
      workbuddy: `客户端类型：OpenAI 兼容
Base URL：${base}
API Key：sk-你的令牌
模型：${model}

在 WorkBuddy 的模型服务 / 自定义 OpenAI 兼容设置中填入以上内容。`,
      sdk: `from openai import OpenAI

client = OpenAI(
    base_url="${base}",
    api_key="sk-你的令牌",
)

resp = client.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)`,
      curl: `curl ${base}/chat/completions \\\n  -H "Authorization: Bearer sk-你的令牌" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${model}","messages":[{"role":"user","content":"你好"}],"stream":false}'`,
    };
  }

  function renderSnippet() {
    const templates = snippetTemplates();
    const tab = templates[state.snippetTab] ? state.snippetTab : 'dsh';
    const codeEl = $('#epCurl');
    if (codeEl) codeEl.textContent = templates[tab];
    $$('.snippet-tab').forEach((b) => {
      const on = b.dataset.snippet === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const items = state.tokens || [];
    const sel = $('#epTokenSel');
    if (sel) {
      sel.innerHTML = items.length
        ? items.map((t) => `<option value="${t.id}">${esc(t.name)} · ${esc(t.prefix)}••••${esc(t.last4)}</option>`).join('')
        : '<option value="">先创建令牌…</option>';
      if (items.length) {
        if (!items.some((t) => String(t.id) === String(state.snippetTokenId))) state.snippetTokenId = items[0].id;
        sel.value = String(state.snippetTokenId);
      } else {
        state.snippetTokenId = null;
        sel.value = '';
      }
    }
    const copyKeyBtn = $('#epCopyWithKey');
    if (copyKeyBtn) copyKeyBtn.disabled = !items.length;
    const note = $('#snippetNote');
    if (note) note.textContent = items.length
      ? '配置中的密钥为占位符；“含密钥复制”会按所选令牌生成并直接复制到剪贴板，不会在页面中显示密钥。'
      : '还没有令牌。先在“我的令牌”中创建一个，再使用一键复制配置。';
  }

  async function loadTokens() {
    const wrap = $('#tokenTable');
    try {
      const data = await api('/api/student/tokens');
      const items = data.items || [];
      state.tokens = items;
      if (state.me) state.me.token_count = items.length;
      if (!items.length) {
        wrap.innerHTML = `<div class="empty"><em>还没有令牌</em>新建一个令牌，用你自己的统一认证会话调用 <code>/v1</code> 接口。</div>`;
      } else {
        const computed = items.map((t) => {
          const bits = limBits(t);
          const pct = Math.max(0, Math.min(100, Number(t.quota_used_pct) || 0));
          const period = t.quota_period === 'daily' ? '每日' : (t.quota_period === 'monthly' ? '每月' : '累计');
          return { t, bits, pct, period };
        });
        const rows = computed.map(({ t, bits, pct, period }) => `
            <tr data-id="${t.id}" data-name="${esc(t.name)}">
              <td class="td-strong">${esc(t.name)}<span class="td-sub">创建于 ${fmtTime(t.created_at)}</span></td>
              <td><div class="token-key-cell"><span class="td-mono">${esc(t.prefix)}••••${esc(t.last4)}</span>${t.copyable !== false ? '<button class="copy-btn js-token-copy" type="button" title="复制完整密钥">复制密钥</button>' : ''}</div></td>
              <td><label class="switch" title="启用 / 停用"><input type="checkbox" class="js-token-toggle" ${t.enabled ? 'checked' : ''}><span></span></label>${t.expired ? ' <span class="badge err">过期</span>' : ''}</td>
              <td class="td-num td-right">${fmtNum(t.total_requests)}</td>
              <td class="td-num td-right">${fmtCompact(t.total_tokens)}${t.quota_used_pct != null ? `<span class="td-sub">${t.quota_used_pct}% ${period}额度</span><span class="quota-meter ${pct >= 90 ? 'hot' : ''}"><i style="width:${pct}%"></i></span>` : ''}</td>
              <td class="td-num">${bits.length ? esc(bits.join(' · ')) : '不限'}</td>
              <td class="td-num">${t.last_used_at ? fmtTime(t.last_used_at) : '从未'}</td>
              <td class="td-right"><div class="token-actions"><button class="btn btn-ghost btn-sm js-token-test" type="button" title="发送一条最小请求测试令牌与模型（会消耗少量 Token）">测试</button><button class="btn btn-ghost btn-sm js-token-edit" type="button">编辑</button><button class="btn btn-ghost btn-sm js-token-del" type="button">删除</button></div></td>
            </tr>`).join('');
        const cards = computed.map(({ t, bits, pct, period }) => `
            <article class="token-card" data-id="${t.id}" data-name="${esc(t.name)}">
              <div class="token-card-head">
                <div class="token-card-name"><b>${esc(t.name)}</b><span class="td-mono">${esc(t.prefix)}••••${esc(t.last4)}</span></div>
                <div class="token-card-state"><label class="switch" title="启用 / 停用"><input type="checkbox" class="js-token-toggle" ${t.enabled ? 'checked' : ''}><span></span></label>${t.expired ? '<span class="badge err">过期</span>' : ''}</div>
              </div>
              <div class="token-card-stats">
                <span>请求<b>${fmtNum(t.total_requests)}</b></span>
                <span>Token<b>${fmtCompact(t.total_tokens)}</b></span>
                <span>最近使用<b>${t.last_used_at ? fmtTime(t.last_used_at) : '从未'}</b></span>
              </div>
              ${t.quota_used_pct != null ? `<div class="token-card-quota"><span>${t.quota_used_pct}% ${period}额度</span><span class="quota-meter ${pct >= 90 ? 'hot' : ''}"><i style="width:${pct}%"></i></span></div>` : ''}
              <div class="token-card-limit">限额：${bits.length ? esc(bits.join(' · ')) : '不限'}</div>
              <div class="token-card-actions">
                ${t.copyable !== false ? '<button class="copy-btn js-token-copy" type="button" title="复制完整密钥">复制密钥</button>' : ''}
                <button class="btn btn-ghost btn-sm js-token-test" type="button" title="发送一条最小请求测试令牌与模型（会消耗少量 Token）">测试</button>
                <button class="btn btn-ghost btn-sm js-token-edit" type="button">编辑</button>
                <button class="btn btn-ghost btn-sm js-token-del" type="button">删除</button>
              </div>
            </article>`).join('');
        wrap.innerHTML = `<div class="token-desktop"><table>
          <thead><tr><th>名称</th><th>密钥</th><th>状态</th><th class="td-right">请求</th><th class="td-right">Token</th><th>限额</th><th>最近使用</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div><div class="token-mobile">${cards}</div>`;
      }
      renderSnippet();
      renderQuickStart();
    } catch (e) {
      if (e.name !== 'AuthError') wrap.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    }
  }

  async function testToken(id, btn) {
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = '测试中…';
    try {
      const keyRes = await api('/api/student/tokens/' + id + '/key');
      const t = (state.tokens || []).find((x) => String(x.id) === String(id));
      const allowed = t && Array.isArray(t.allowed_models) && t.allowed_models.length ? t.allowed_models[0] : '';
      const model = allowed || snippetModel();
      const t0 = performance.now();
      const res = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + keyRes.key, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: '请仅回复：ok' }], max_tokens: 8, stream: false }),
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch {}
      if (!res.ok) {
        const err = new Error((data && data.error && (data.error.message || data.error)) || `请求失败（HTTP ${res.status}）`);
        err.status = res.status; err.code = data && data.error && data.error.code;
        throw err;
      }
      const ms = Math.round(performance.now() - t0);
      toast(`连接成功 · ${ms} ms · ${model}`);
    } catch (e) {
      const info = friendlyErrorInfo(e && e.message, e && e.status, e && e.code);
      toast(`测试失败 · ${info.title}`, 'err');
    } finally {
      btn.disabled = false; btn.textContent = old;
    }
  }

  function showKeyModal(key) {
    openModal({
      title: '令牌已创建',
      sub: '完整密钥已加密保存，可在列表中随时复制；请妥善保管。',
      bodyHtml: `<div class="key-reveal">${esc(key)}</div><button type="button" class="btn btn-primary btn-sm key-copy" id="keyCopyBtn">复制密钥</button>`,
      submitText: '我已保存', cancelText: '关闭',
      onSubmit: async () => { toast('令牌已创建'); },
      onOpen: (form) => { const b = form.querySelector('#keyCopyBtn'); b.addEventListener('click', () => copyText(key, b)); },
    });
  }

  function tokenLimitFields(t) {
    const cur = t || {};
    const period = cur.quota_period || 'total';
    const models = Array.isArray(cur.allowed_models) ? cur.allowed_models.join(', ') : '';
    return `
        <div class="form-grid-2">
          <div class="form-row"><label>每分钟请求上限</label><input name="rpm_limit" type="number" min="0" value="${Number(cur.rpm_limit || 0)}"></div>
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
        <div class="form-row"><label>过期时间${t ? '（留空永不过期）' : '（可选）'}</label><input name="expires_at" type="datetime-local"${t && cur.expires_at ? ` value="${cur.__expLocal || ''}"` : ''} data-placeholder="永不过期 · 点击选择"></div>`;
  }

  function tokenLimitPayload(data, fallbackName) {
    const payload = {
      name: (data.name || '').trim() || fallbackName,
      rpm_limit: Number(data.rpm_limit || 0),
      quota_tokens: Number(data.quota_tokens || 0),
      quota_period: data.quota_period || 'total',
      max_concurrency: Number(data.max_concurrency || 0),
      allowed_models: String(data.allowed_models || '').trim(),
      allowed_ips: String(data.allowed_ips || '').trim(),
      expires_at: data.expires_at ? Math.floor(new Date(data.expires_at).getTime() / 1000) : null,
    };
    return payload;
  }

  function openNewTokenModal() {
    openModal({
      title: '新建令牌',
      sub: '限额留空或 0 表示不限制；周期额度按自然日 / 自然月自动重置。',
      bodyHtml: `
        <div class="form-row"><label>令牌名称</label><input name="name" maxlength="60" placeholder="例如：my-laptop / astrbot" required></div>
        ${tokenLimitFields(null)}`,
      submitText: '创建令牌',
      onSubmit: async (data) => {
        const payload = tokenLimitPayload(data, '我的令牌');
        const res = await api('/api/student/tokens', { method: 'POST', body: payload });
        showKeyModal(res.token);
        await loadTokens();
      },
    });
  }

  function openTokenEditModal(t) {
    if (!t) return;
    const expLocal = t.expires_at ? (window.SenaraUI ? window.SenaraUI.toLocalInput(t.expires_at) : new Date(t.expires_at * 1000).toISOString().slice(0, 16)) : '';
    t.__expLocal = expLocal;
    openModal({
      title: '编辑令牌',
      sub: '调整名称、限额与访问范围；密钥不可查看或修改。',
      bodyHtml: `
        <div class="form-row"><label>令牌名称</label><input name="name" maxlength="60" value="${esc(t.name)}" required></div>
        ${tokenLimitFields(t)}`,
      submitText: '保存修改',
      onSubmit: async (data) => {
        const payload = tokenLimitPayload(data, t.name);
        await api('/api/student/tokens/' + t.id, { method: 'PATCH', body: payload });
        toast('令牌已更新');
        await loadTokens();
      },
    });
  }

  function bindTokens() {
    $('#newTokenBtn').addEventListener('click', openNewTokenModal);
    const wrap = $('#tokenTable');
    wrap.addEventListener('change', async (e) => {
      const cb = e.target.closest('.js-token-toggle');
      if (!cb) return;
      const host = cb.closest('tr, .token-card');
      if (!host) return;
      try {
        await api('/api/student/tokens/' + host.dataset.id, { method: 'PATCH', body: { enabled: cb.checked } });
        toast(cb.checked ? '令牌已启用' : '令牌已停用');
      } catch (err) { cb.checked = !cb.checked; toast(err.message, 'err'); }
    });
    wrap.addEventListener('click', async (e) => {
      const host = e.target.closest('tr, .token-card');
      if (!host) return;
      const testBtn = e.target.closest('.js-token-test');
      if (testBtn) {
        await testToken(host.dataset.id, testBtn);
        return;
      }
      const cp = e.target.closest('.js-token-copy');
      if (cp) {
        try {
          const res = await api('/api/student/tokens/' + host.dataset.id + '/key');
          await copyText(res.key, cp);
        } catch (err) { toast(err.message || '复制失败', 'err'); }
        return;
      }
      if (e.target.closest('.js-token-edit')) {
        const t = (state.tokens || []).find((x) => String(x.id) === String(host.dataset.id));
        openTokenEditModal(t);
        return;
      }
      const del = e.target.closest('.js-token-del');
      if (!del) return;
      openModal({
        title: '删除令牌',
        bodyHtml: `<p class="confirm-text">确定删除令牌「${esc(host.dataset.name)}」吗？使用该密钥的客户端将立即失效，且无法恢复。</p>`,
        submitText: '删除', danger: true,
        onSubmit: async () => { await api('/api/student/tokens/' + host.dataset.id, { method: 'DELETE' }); toast('令牌已删除'); await loadTokens(); },
      });
    });

    const tabs = $('.snippet-tabs');
    if (tabs) tabs.addEventListener('click', (e) => {
      const tab = e.target.closest('.snippet-tab');
      if (!tab) return;
      state.snippetTab = tab.dataset.snippet || 'dsh';
      renderSnippet();
    });
    const tokenSel = $('#epTokenSel');
    if (tokenSel) tokenSel.addEventListener('change', () => {
      state.snippetTokenId = tokenSel.value ? Number(tokenSel.value) : null;
    });
    const copyConfig = $('#epCopyConfig');
    if (copyConfig) copyConfig.addEventListener('click', () => {
      const code = ($('#epCurl') && $('#epCurl').textContent) || '';
      copyText(code, copyConfig);
    });
    const copyKey = $('#epCopyWithKey');
    if (copyKey) copyKey.addEventListener('click', async () => {
      const id = tokenSel && tokenSel.value ? tokenSel.value : state.snippetTokenId;
      if (!id) { toast('请先创建一个令牌', 'err'); return; }
      const old = copyKey.textContent;
      copyKey.disabled = true; copyKey.textContent = '生成中…';
      try {
        const res = await api('/api/student/tokens/' + id + '/key');
        const code = ($('#epCurl') && $('#epCurl').textContent) || '';
        await copyText(code.replaceAll('sk-你的令牌', res.key), null);
        toast('已复制含密钥配置');
        copyKey.textContent = '已复制';
        setTimeout(() => { copyKey.textContent = old; copyKey.disabled = !(state.tokens || []).length; }, 1400);
      } catch (err) {
        toast(err.message || '复制失败', 'err');
        copyKey.textContent = old;
        copyKey.disabled = !(state.tokens || []).length;
      }
    });
  }

  /* ============================================================
     usage
     ============================================================ */
  function renderChart(days) {
    const W = 560, H = 190, L = 34, R = 14, T = 18, B = 26;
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
    let dots = '', labels = '';
    days.forEach((d, i) => {
      const [px, py] = pts[i];
      const r = dense ? 2.2 : 3;
      dots += `<g><circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${r}" fill="#FFFFFF" stroke="#7A5B2F" stroke-width="${dense ? 1.1 : 1.5}"/><circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${dense ? 7 : 10}" fill="transparent"><title>${esc(d.date)}：${d.requests} 次请求 · ${fmtNum(d.tokens)} tokens</title></circle></g>`;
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

  async function loadUsage() {
    try {
      const data = await api('/api/student/overview?days=' + (state.usageDays || 7));
      const t = data.today || {};
      $('#stRequests').textContent = fmtNum(t.requests);
      $('#stRequestsFoot').innerHTML = `成功 <b>${fmtNum(t.success)}</b> 次`;
      $('#stTokens').textContent = fmtCompact(t.tokens);
      $('#stTokensFoot').innerHTML = `输入 <b>${fmtCompact(t.prompt_tokens)}</b> · 输出 <b>${fmtCompact(t.completion_tokens)}</b> · 估算 <b>¥${Number(t.cost || 0).toFixed(4)}</b>`;
      $('#stLatency').textContent = t.requests ? fmtMs(t.avg_latency_ms) : '—';
      $('#stLatencyFoot').innerHTML = `平均首字 <b>${t.avg_ttft_ms ? fmtMs(t.avg_ttft_ms) : '—'}</b>`;
      $('#stSuccess').textContent = t.requests ? t.success_rate + '%' : '—';
      $('#stSuccessFoot').innerHTML = `成功 <b>${fmtNum(t.success)}</b> / 共 <b>${fmtNum(t.requests)}</b> 次`;
      $('#chart').innerHTML = renderChart(data.days || []);
      const rangeTotal = (data.days || []).reduce((s, d) => s + (d.requests || 0), 0);
      const rn = data.range || state.usageDays || 7;
      $('#chartTotal').textContent = `${rn} 日合计 ${fmtNum(rangeTotal)} 次`;
      const ut = $('#usageChartTitle'); if (ut) ut.textContent = `近 ${rn} 日请求`;
      $$('.range-seg .js-range').forEach((b) => b.classList.toggle('active', Number(b.dataset.days) === rn));
      renderUsageModels(data.by_model || [], rn);
      await loadLogs();
    } catch (e) { if (e.name !== 'AuthError') toast('用量加载失败：' + e.message, 'err'); }
  }

  function renderUsageModels(models, days) {
    const wrap = $('#usageModels');
    const sub = $('#usageModelsSub');
    if (!wrap) return;
    if (sub) sub.textContent = `近 ${days} 天按模型统计`;
    if (!models.length) {
      wrap.innerHTML = `<div class="empty"><em>暂无数据</em>还没有调用记录。</div>`;
      return;
    }
    const maxReq = Math.max(1, ...models.map((m) => m.requests));
    wrap.innerHTML = `<table>
      <thead><tr><th>模型</th><th>请求</th><th>Tokens</th><th class="td-right">估算费用</th></tr></thead>
      <tbody>${models.map((m) => `<tr>
        <td class="td-mono">${esc(m.model)}</td>
        <td><div class="bar-cell"><span class="bar"><i style="width:${Math.round((m.requests / maxReq) * 100)}%"></i></span><b>${fmtNum(m.requests)}</b></div></td>
        <td class="td-num">${fmtCompact(m.tokens)}</td>
        <td class="td-num td-right">¥${Number(m.cost || 0).toFixed(4)}</td>
      </tr>`).join('')}</tbody></table>`;
  }

  async function loadLogs(page) {
    const L = state.logs;
    if (page != null) L.page = Math.max(1, page);
    const p = new URLSearchParams();
    p.set('page', String(L.page)); p.set('pageSize', '15');
    if (L.status && L.status !== 'all') p.set('status', L.status);
    const wrap = $('#logTable'), pager = $('#logPager');
    try {
      const data = await api('/api/student/logs?' + p.toString());
      const items = data.items || [];
      if (!items.length) {
        wrap.innerHTML = `<div class="empty"><em>还没有调用记录</em>去对话里试一句吧。</div>`;
      } else {
        wrap.innerHTML = `<table>
          <thead><tr><th>时间</th><th>模型</th><th>状态</th><th class="td-right">耗时</th><th class="td-right">首字</th><th class="td-right">Tokens</th></tr></thead>
          <tbody>${items.map((r) => `
            <tr>
              <td class="td-num">${fmtTime(r.ts)}<span class="td-sub">${r.source === 'portal' ? '门户对话' : esc(r.source || '')}${r.persona ? ' · ' + esc(r.persona) : ''}${r.request_id ? ' · ' + esc(r.request_id) : ''}</span></td>
              <td class="td-mono">${esc(r.model || '—')}</td>
              <td>${r.status === 200 ? '<span class="badge ok">200</span>' : `<span class="badge err">${esc(String(r.status))}</span>`} <span class="badge mono">${r.stream ? 'SSE' : 'JSON'}</span>${r.cache_hit ? ' <span class="badge gold">CACHE</span>' : ''}${r.error ? `<span class="log-error" title="${esc(r.error)}">${esc(r.error)}</span>` : ''}</td>
              <td class="td-num td-right">${fmtMs(r.latency_ms)}</td>
              <td class="td-num td-right">${r.ttft_ms != null ? fmtMs(r.ttft_ms) : '—'}</td>
              <td class="td-num td-right">${fmtNum(r.prompt_tokens)} / ${fmtNum(r.completion_tokens)}</td>
            </tr>`).join('')}</tbody>
        </table>`;
      }
      const pages = Math.max(1, Math.ceil((data.total || 0) / (data.pageSize || 15)));
      pager.innerHTML = `<span>共 ${fmtNum(data.total)} 条 · 第 ${data.page} / ${pages} 页</span>
        <div class="pager-btns"><button class="btn btn-ghost btn-sm" id="logPrev" type="button" ${data.page <= 1 ? 'disabled' : ''}>上一页</button><button class="btn btn-ghost btn-sm" id="logNext" type="button" ${data.page >= pages ? 'disabled' : ''}>下一页</button></div>`;
      const prev = $('#logPrev'); if (prev) prev.addEventListener('click', () => loadLogs(L.page - 1));
      const next = $('#logNext'); if (next) next.addEventListener('click', () => loadLogs(L.page + 1));
    } catch (e) { if (e.name !== 'AuthError') wrap.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`; }
  }

  function bindUsage() {
    $('#logStatus').addEventListener('change', () => { state.logs.status = $('#logStatus').value; state.logs.page = 1; loadLogs(); });
    $$('.range-seg .js-range').forEach((b) => b.addEventListener('click', () => {
      const d = Number(b.dataset.days) === 30 ? 30 : 7;
      if (state.usageDays === d) return;
      state.usageDays = d;
      loadUsage();
    }));
    const ex = $('#logExport');
    if (ex) ex.addEventListener('click', () => {
      const p = new URLSearchParams();
      if (state.logs.status && state.logs.status !== 'all') p.set('status', state.logs.status);
      window.location.href = '/api/student/logs/export' + (p.toString() ? '?' + p.toString() : '');
    });
  }

  /* ============================================================
     account
     ============================================================ */
  async function loadAccount() {
    try {
      const [me, tokens] = await Promise.all([api('/api/student/me'), api('/api/student/tokens')]);
      state.me = me;
      $('#acctSid').textContent = me.student_id;
      const cas = $('#acctCas');
      cas.textContent = me.cas_online ? '在线' : (me.auto_relogin && me.has_stored_password ? '已过期 · 下次调用自动续期' : '已过期 · 请重新验证');
      cas.className = me.cas_online ? 'ok' : 'off';
      const auto = $('#acctAuto');
      if (auto) {
        if (me.auto_relogin && me.has_stored_password) { auto.textContent = '已开启 · 已保存加密密码'; auto.className = 'ok'; }
        else if (me.auto_relogin) { auto.textContent = '已开启 · 下次登录验证后生效'; auto.className = 'ok'; }
        else { auto.textContent = '已关闭'; auto.className = 'off'; }
      }
      const autoToggle = $('#autoReloginToggle');
      if (autoToggle) autoToggle.checked = !!(me.auto_relogin && me.has_stored_password);
      $('#acctCreated').textContent = fmtTime(me.created_at);
      $('#acctLast').textContent = fmtTime(me.last_login_at);
      const casUpdated = $('#acctCasUpdated');
      if (casUpdated) casUpdated.textContent = me.cas_updated_at ? fmtTime(me.cas_updated_at) : '—';
      $('#acctReq').textContent = fmtNum(me.total_requests);
      $('#acctTok').textContent = fmtNum(me.total_tokens);
      $('#acctTokens').textContent = String((tokens.items || []).length);
    } catch (e) { if (e.name !== 'AuthError') toast('账户加载失败：' + e.message, 'err'); }
  }

  function bindAccount() {
    $('#reloginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = $('#reloginPassword'), err = $('#reloginError'), btn = $('#reloginBtn');
      err.textContent = '';
      if (!pw.value) { err.textContent = '请输入统一认证密码'; pw.focus(); return; }
      btn.disabled = true; btn.textContent = '验证中…';
      try {
        await api('/api/student/relogin', { method: 'POST', body: { password: pw.value } });
        pw.value = '';
        toast('统一认证会话已恢复');
        await loadAccount();
        refreshMe();
      } catch (er) {
        err.textContent = er.message || '验证失败';
      } finally {
        btn.disabled = false; btn.textContent = '重新验证';
      }
    });
    const autoToggle = $('#autoReloginToggle');
    if (autoToggle) autoToggle.addEventListener('change', async () => {
      const want = autoToggle.checked;
      const me = state.me || {};
      if (want) {
        if (!me.has_stored_password) {
          autoToggle.checked = false;
          const pw = $('#reloginPassword');
          if (pw) pw.focus();
          toast('请先输入统一认证密码并重新验证，再开启自动续期', 'err');
          return;
        }
        autoToggle.disabled = true;
        try {
          await api('/api/student/auto-relogin', { method: 'POST', body: { enabled: true } });
          toast('自动续期已开启');
          await loadAccount();
          await refreshMe();
        } catch (er) {
          autoToggle.checked = !want;
          if (er.name !== 'AuthError') toast('操作失败：' + er.message, 'err');
        } finally { autoToggle.disabled = false; }
        return;
      }
      autoToggle.checked = true;
      const reload = async () => { await loadAccount(); await refreshMe(); };
      openModal({
        title: '关闭自动续期',
        bodyHtml: '<p class="confirm-text">关闭后将清除服务器保存的加密密码；上游会话过期时需要手动重新验证。确定关闭吗？</p>',
        submitText: '关闭并清除', danger: true,
        onSubmit: async () => {
          await api('/api/student/auto-relogin', { method: 'POST', body: { enabled: false } });
          toast('已关闭自动续期并清除已保存密码');
          await reload();
        },
      });
    });
  }

  /* ============================================================
     notifications: critical banners + notification center
     ============================================================ */
  const LS_ANN_DISMISSED = 'senara_ann_dismissed';
  function dismissedAnns() {
    try { const a = JSON.parse(localStorage.getItem(LS_ANN_DISMISSED) || '[]'); return Array.isArray(a) ? a.map(Number).filter(Number.isFinite) : []; } catch { return []; }
  }
  function writeDismissedAnns(list) {
    try { localStorage.setItem(LS_ANN_DISMISSED, JSON.stringify([...new Set(list)].slice(-100))); } catch {}
  }
  function markAnnRead(id) {
    const list = dismissedAnns();
    if (!list.includes(Number(id))) { list.push(Number(id)); writeDismissedAnns(list); }
    renderAnnouncements();
  }
  function markAllAnnRead() {
    const list = dismissedAnns();
    for (const a of state.announcements || []) list.push(Number(a.id));
    writeDismissedAnns(list);
    renderAnnouncements();
  }
  function closeNotifPanel() {
    const panel = $('#notifPanel');
    const btn = $('#notifBtn');
    if (panel) panel.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  function bindNotifications() {
    const btn = $('#notifBtn');
    const panel = $('#notifPanel');
    const banner = $('#annBanner');
    if (banner) banner.addEventListener('click', (e) => {
      const b = e.target.closest('.js-ann-close');
      if (!b) return;
      const el = b.closest('.ann-banner');
      if (el) markAnnRead(Number(el.dataset.id));
    });
    if (panel) panel.addEventListener('click', (e) => {
      if (e.target.closest('#notifMarkAll')) { markAllAnnRead(); return; }
      const b = e.target.closest('.js-notif-read');
      if (b) markAnnRead(Number(b.dataset.id));
    });
    if (btn && panel) btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = panel.hidden;
      if (open) renderAnnouncements();
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', (e) => {
      if (!panel || panel.hidden) return;
      if (e.target.closest('#notifPanel') || e.target.closest('#notifBtn')) return;
      closeNotifPanel();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && panel && !panel.hidden) closeNotifPanel();
    });
  }

  function renderAnnouncements() {
    const banner = $('#annBanner');
    const panel = $('#notifPanel');
    const count = $('#notifCount');
    const items = (state.announcements || []).slice().sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0));
    const read = dismissedAnns();
    const unread = items.filter((a) => !read.includes(Number(a.id)));
    if (count) {
      count.hidden = unread.length === 0;
      count.textContent = unread.length > 99 ? '99+' : String(unread.length);
    }
    if (banner) {
      banner.innerHTML = items.filter((a) => a.level === 'warn' && !read.includes(Number(a.id))).map((a) => `
        <div class="ann-banner warn" data-id="${a.id}" role="status">
          <span class="ann-tag">警示</span>
          <div class="ann-text"><b>${esc(a.title)}</b>${a.content ? `<span>${esc(a.content).replace(/\n/g, ' ')}</span>` : ''}</div>
          <button type="button" class="ann-close js-ann-close" aria-label="关闭公告">×</button>
        </div>`).join('');
    }
    if (panel) {
      panel.innerHTML = `<div class="notif-head">
          <h3>通知中心</h3>
          ${unread.length ? '<button type="button" class="notif-read-btn" id="notifMarkAll">全部已读</button>' : ''}
        </div>
        <div class="notif-list">${items.length ? items.map((a) => {
          const isRead = read.includes(Number(a.id));
          return `<div class="notif-item ${a.level === 'warn' ? 'warn' : ''} ${isRead ? '' : 'unread'}" data-id="${a.id}">
            <div class="notif-item-title">${a.level === 'warn' ? '<span class="notif-warn">警示</span>' : ''}${esc(a.title)}<span class="notif-item-meta">${fmtTime(a.created_at)}</span></div>
            ${a.content ? `<div class="notif-item-body">${esc(a.content)}</div>` : ''}
            ${isRead ? '' : `<div class="notif-item-foot"><button type="button" class="notif-read-btn js-notif-read" data-id="${a.id}">标为已读</button></div>`}
          </div>`;
        }).join('') : '<div class="notif-empty">暂时没有通知</div>'}</div>`;
    }
  }

  async function loadAnnouncements() {
    try {
      const res = await fetch('/api/public/announcements', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      state.announcements = Array.isArray(data.items) ? data.items : [];
      renderAnnouncements();
    } catch {}
  }

  /* ============================================================
     boot
     ============================================================ */
  async function refreshMe() {
    try {
      const me = await api('/api/student/me');
      state.me = me;
      const autoOn = !!(me.auto_relogin && me.has_stored_password);
      $('#sideStudent').textContent = `${me.student_id}${me.cas_online ? '' : (autoOn ? ' · 上游自动续期' : ' · 会话过期')}`;
      const dot = $('#casDot');
      dot.className = 'dot ' + (me.cas_online ? 'ok' : (autoOn ? 'unknown' : 'off'));
      dot.title = me.cas_online ? '统一认证会话在线' : (autoOn ? '统一认证会话已过期，下次调用时自动重新登录续期' : '统一认证会话已过期，请重新验证');
      $('#studentBadge').textContent = me.student_id;
      return me;
    } catch (e) {
      return null;
    }
  }

  (async function boot() {
    try {
      const res = await fetch('/api/student/me', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) { location.replace('/login'); return; }
    } catch { location.replace('/login'); return; }

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    bindChat(); bindPersonas(); bindTokens(); bindUsage(); bindAccount();
    bindNotifications();
    startClock();
    setGreeting();
    startStatusPoll();
    loadAnnouncements();

    const me = await refreshMe();
    try {
      const saved = localStorage.getItem(LS.persona);
      if (saved) state.personas.activeId = Number(saved);
    } catch {}
    await loadPersonas();
    if (state.personas.activeId == null && me && me.prefs && me.prefs.persona_id) {
      const all = [...state.personas.presets, ...state.personas.mine];
      if (all.some((p) => String(p.id) === String(me.prefs.persona_id))) state.personas.activeId = Number(me.prefs.persona_id);
    }
    await ensureChatModels();
    renderPersonaSelect();
    loadChat();
    if (me && me.prefs) loadChatSettings(me.prefs);
    await loadConvs();
    await loadPresets();
    if (!state.chat.convId) {
      const lastId = localStorage.getItem(LS.conv);
      if (lastId && state.convs.some((c) => String(c.id) === String(lastId))) state.chat.convId = Number(lastId);
    }
    // migrate legacy local-only chat into server history on first upgrade
    if (!state.chat.convId && state.chat.messages.length) {
      await ensureConv();
      await persistConv();
    }
    renderConvList();

    const hash = (location.hash || '').replace('#', '');
    const init = VIEW_META[hash] ? hash : 'chat';
    await showView(init);
    if (init === 'chat') { restoreChatView(); }

    $('#sideNav').addEventListener('click', (e) => {
      const b = e.target.closest('.nav-item');
      if (b && b.dataset.view) showView(b.dataset.view);
    });
    $('#logoutBtn').addEventListener('click', async () => {
      try { await fetch('/api/student/logout', { method: 'POST', headers: { Accept: 'application/json' } }); } catch {}
      location.href = '/login';
    });
  })();
})();
