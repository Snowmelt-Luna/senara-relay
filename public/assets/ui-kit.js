/* ============================================================
   senara UI kit — bespoke controls (ivory & brass)
   - custom select menu (replaces native OS dropdown)
   - custom date-time picker (replaces native calendar popup)
   - number stepper, range fill, textarea shell, tooltip
   Exposes window.SenaraUI.enhance(root)
   ============================================================ */
(() => {
  'use strict';

  const pad = (n) => String(n).padStart(2, '0');
  const MONTHS = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
  const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

  const ICON_CAL = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3.2" width="12" height="10.6" rx="2.2" stroke="currentColor" stroke-width="1.25"/><path d="M2 6.4h12M5.4 1.8v2.4M10.6 1.8v2.4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/><circle cx="5.6" cy="9.4" r=".9" fill="currentColor"/><circle cx="8" cy="9.4" r=".9" fill="currentColor" opacity=".55"/></svg>`;
  const ICON_CHECK = `<svg class="selx-check" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.2 6.3l2.4 2.4 5.2-5.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const ICON_CHEV = (up) => `<svg viewBox="0 0 12 12" fill="none" aria-hidden="true" style="width:10px;height:10px;transform:rotate(${up ? 180 : 0}deg)"><path d="M2.4 4.4 6 8l3.6-3.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ------------------------------------------------------------
     global popover manager: only one open at a time
     ------------------------------------------------------------ */
  let activePopover = null;

  function closePopover() {
    if (activePopover) {
      const p = activePopover;
      activePopover = null;
      p.close();
    }
  }

  document.addEventListener('mousedown', (e) => {
    if (!activePopover) return;
    if (activePopover.contains && activePopover.contains(e.target)) return;
    closePopover();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activePopover) {
      e.stopPropagation();
      closePopover();
    }
  }, true);

  window.addEventListener('resize', closePopover);

  /* ------------------------------------------------------------
     custom select
     ------------------------------------------------------------ */
  function openSelect(sel) {
    if (sel.disabled || !sel.options || !sel.options.length) return;
    closePopover();
    sel.dataset.uiOpen = '1';
    sel.classList.add('sel-open');
    sel.setAttribute('aria-expanded', 'true');

    const menu = document.createElement('div');
    menu.className = 'selx-menu';
    menu.setAttribute('role', 'listbox');

    const opts = Array.from(sel.options).map((o) => ({
      value: o.value,
      label: (o.textContent || '').trim() || '—',
      disabled: o.disabled,
      selected: o.value === sel.value,
    }));

    let active = opts.findIndex((o) => o.selected);
    if (active < 0) active = 0;

    const items = opts.map((o, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'selx-item' + (o.selected ? ' selected' : '');
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', o.selected ? 'true' : 'false');
      b.disabled = o.disabled;
      b.innerHTML = `<span>${escapeHtml(o.label)}</span>${o.selected ? ICON_CHECK : ''}`;
      b.addEventListener('mouseenter', () => setActive(i));
      b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); pick(i); });
      menu.appendChild(b);
      return b;
    });

    function setActive(i) {
      if (active === i) return;
      active = i;
      items.forEach((el, k) => el.classList.toggle('active', k === i));
    }
    function scrollActive() {
      const el = items[active];
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    }

    function pick(i) {
      const o = opts[i];
      if (!o || o.disabled) return;
      const changed = sel.value !== o.value;
      cleanup();
      if (changed) {
        sel.value = o.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      sel.focus({ preventScroll: true });
    }

    function position() {
      const r = sel.getBoundingClientRect();
      menu.style.width = Math.max(r.width, 140) + 'px';
      menu.style.left = '0px';
      menu.style.top = '0px';
      const mw = menu.offsetWidth;
      const mh = menu.offsetHeight;
      let left = r.left;
      if (left + mw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - mw - 8);
      let top = r.bottom + 6;
      if (top + mh > window.innerHeight - 8 && r.top - mh - 6 > 8) top = r.top - mh - 6;
      menu.style.left = left + 'px';
      menu.style.top = Math.max(8, top) + 'px';
    }

    function onKey(e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopImmediatePropagation();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        let n = active;
        for (let k = 0; k < opts.length; k++) {
          n = (n + dir + opts.length) % opts.length;
          if (!opts[n].disabled) break;
        }
        setActive(n);
        scrollActive();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopImmediatePropagation();
        pick(active);
      } else if (e.key === 'Tab') {
        cleanup();
      }
    }

    function cleanup() {
      if (!menu.isConnected) return;
      menu.remove();
      sel.dataset.uiOpen = '';
      sel.classList.remove('sel-open');
      sel.setAttribute('aria-expanded', 'false');
      sel.removeEventListener('keydown', onKey, true);
      if (activePopover && activePopover.sel === sel) activePopover = null;
    }

    document.body.appendChild(menu);
    setActive(active);
    position();
    scrollActive();
    sel.addEventListener('keydown', onKey, true);

    activePopover = {
      sel,
      panel: menu,
      contains: (t) => t === sel || sel.contains(t) || menu.contains(t),
      reposition: position,
      close: cleanup,
    };
  }

  function enhanceSelect(sel) {
    if (sel.dataset.uiSel) return;
    sel.dataset.uiSel = '1';
    sel.setAttribute('aria-haspopup', 'listbox');
    sel.setAttribute('aria-expanded', 'false');
    const onDown = (e) => {
      if (e.type === 'touchstart') e.preventDefault();
      if (e.type === 'mousedown' && e.button !== 0) return;
      e.preventDefault();
      if (sel.dataset.uiOpen === '1') { closePopover(); sel.focus({ preventScroll: true }); return; }
      sel.focus({ preventScroll: true });
      openSelect(sel);
    };
    sel.addEventListener('mousedown', onDown);
    sel.addEventListener('touchstart', onDown, { passive: false });
    sel.addEventListener('keydown', (e) => {
      if (sel.dataset.uiOpen === '1') { e.preventDefault(); return; }
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        openSelect(sel);
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const ch = e.key.toLowerCase();
        const idx = Array.from(sel.options).findIndex((o) => !o.disabled && (o.textContent || '').trim().toLowerCase().startsWith(ch));
        if (idx >= 0) {
          sel.selectedIndex = idx;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    });
  }

  /* ------------------------------------------------------------
     datetime picker
     ------------------------------------------------------------ */
  function fmtDisplay(d) {
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function toInputValue(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function parseInputValue(v) {
    if (!v) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
    return isNaN(d.getTime()) ? null : d;
  }

  function openDateTime(ctx) {
    closePopover();
    const hidden = ctx.hidden;
    const trigger = ctx.trigger;
    const now = new Date();
    let sel = parseInputValue(hidden.value);
    let hour = sel ? sel.getHours() : 23;
    let minute = sel ? sel.getMinutes() : 59;
    let viewY = sel ? sel.getFullYear() : now.getFullYear();
    let viewM = sel ? sel.getMonth() : now.getMonth();

    trigger.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');

    const panel = document.createElement('div');
    panel.className = 'dtx-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '选择日期与时间');

    function applyResult(d) {
      if (d) {
        hidden.value = toInputValue(d);
        trigger.classList.remove('is-empty');
        trigger.querySelector('.dtx-text').textContent = fmtDisplay(d);
      } else {
        hidden.value = '';
        trigger.classList.add('is-empty');
        trigger.querySelector('.dtx-text').textContent = ctx.placeholder;
      }
      hidden.dispatchEvent(new Event('change', { bubbles: true }));
      cleanup();
    }

    function render() {
      const first = new Date(viewY, viewM, 1);
      const startOffset = (first.getDay() + 6) % 7;
      const daysInMonth = new Date(viewY, viewM + 1, 0).getDate();
      const prevDays = new Date(viewY, viewM, 0).getDate();
      const today = new Date();

      const cells = [];
      for (let i = startOffset; i > 0; i--) cells.push({ d: new Date(viewY, viewM - 1, prevDays - i + 1), other: true });
      for (let d = 1; d <= daysInMonth; d++) cells.push({ d: new Date(viewY, viewM, d), other: false });
      let nextD = 1;
      while (cells.length % 7 !== 0) cells.push({ d: new Date(viewY, viewM + 1, nextD++), other: true });
      if (cells.length === 28) {
        for (let k = 0; k < 7; k++) cells.push({ d: new Date(viewY, viewM + 1, nextD++), other: true });
      }

      const isSel = (d) => sel && d.getFullYear() === sel.getFullYear() && d.getMonth() === sel.getMonth() && d.getDate() === sel.getDate();
      const isToday = (d) => d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();

      panel.innerHTML = `
        <div class="dtx-head">
          <div class="dtx-title">
            <span class="dtx-month">${MONTHS[viewM]}</span>
            <span class="dtx-year">${viewY}</span>
          </div>
          <div class="dtx-navs">
            <button type="button" class="dtx-nav" data-nav="py" title="上一年" aria-label="上一年">«</button>
            <button type="button" class="dtx-nav" data-nav="pm" title="上一月" aria-label="上一月">‹</button>
            <button type="button" class="dtx-nav" data-nav="nm" title="下一月" aria-label="下一月">›</button>
            <button type="button" class="dtx-nav" data-nav="ny" title="下一年" aria-label="下一年">»</button>
          </div>
        </div>
        <div class="dtx-weekdays">${WEEKDAYS.map((w) => `<span>${w}</span>`).join('')}</div>
        <div class="dtx-grid">
          ${cells.map((c) => {
            const d = c.d;
            const cls = ['dtx-day'];
            if (c.other) cls.push('other');
            if (isToday(d)) cls.push('today');
            if (isSel(d)) cls.push('selected');
            return `<button type="button" class="${cls.join(' ')}" data-day="${d.getFullYear()}-${d.getMonth()}-${d.getDate()}">${d.getDate()}</button>`;
          }).join('')}
        </div>
        <div class="dtx-time">
          <span class="dtx-time-label">时间</span>
          <div class="dtx-time-fields">
            <input type="number" data-t="h" min="0" max="23" value="${pad(hour)}" aria-label="小时" data-no-ui />
            <i>:</i>
            <input type="number" data-t="m" min="0" max="59" value="${pad(minute)}" aria-label="分钟" data-no-ui />
          </div>
        </div>
        <div class="dtx-chips">
          <button type="button" class="dtx-chip" data-chip="today">今天 23:59</button>
          <button type="button" class="dtx-chip" data-chip="tomorrow">明天 23:59</button>
          <button type="button" class="dtx-chip" data-chip="7d">7 天后</button>
          <button type="button" class="dtx-chip" data-chip="30d">30 天后</button>
          <button type="button" class="dtx-chip" data-chip="1y">1 年后</button>
        </div>
        <div class="dtx-foot">
          <button type="button" class="dtx-link" data-act="clear">清除</button>
          <div class="dtx-foot-right">
            <button type="button" class="dtx-link" data-act="now">此刻</button>
            <button type="button" class="dtx-ok" data-act="ok" ${sel ? '' : 'style="opacity:.45"'}>确认</button>
          </div>
        </div>`;

      panel.querySelectorAll('[data-nav]').forEach((b) => {
        b.addEventListener('click', () => {
          const n = b.dataset.nav;
          if (n === 'pm') { viewM--; if (viewM < 0) { viewM = 11; viewY--; } }
          if (n === 'nm') { viewM++; if (viewM > 11) { viewM = 0; viewY++; } }
          if (n === 'py') viewY--;
          if (n === 'ny') viewY++;
          render();
        });
      });
      panel.querySelectorAll('.dtx-day').forEach((b) => {
        b.addEventListener('click', () => {
          const [y, m, d] = b.dataset.day.split('-').map(Number);
          sel = new Date(y, m, d);
          viewY = y; viewM = m;
          render();
        });
        b.addEventListener('dblclick', () => {
          const [y, m, d] = b.dataset.day.split('-').map(Number);
          applyResult(new Date(y, m, d, hour, minute));
        });
      });
      panel.querySelectorAll('.dtx-chip').forEach((b) => {
        b.addEventListener('click', () => {
          const base = new Date();
          const kind = b.dataset.chip;
          let d;
          if (kind === 'today') d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 23, 59);
          else if (kind === 'tomorrow') d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1, 23, 59);
          else if (kind === '7d') d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 7, 23, 59);
          else if (kind === '30d') d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 30, 23, 59);
          else d = new Date(base.getFullYear() + 1, base.getMonth(), base.getDate(), 23, 59);
          applyResult(d);
        });
      });

      const hEl = panel.querySelector('[data-t="h"]');
      const mEl = panel.querySelector('[data-t="m"]');
      const syncTime = () => {
        let h = parseInt(hEl.value, 10); if (isNaN(h)) h = 0; h = Math.min(23, Math.max(0, h));
        let mi = parseInt(mEl.value, 10); if (isNaN(mi)) mi = 0; mi = Math.min(59, Math.max(0, mi));
        hour = h; minute = mi;
      };
      hEl.addEventListener('change', () => { syncTime(); hEl.value = pad(hour); });
      mEl.addEventListener('change', () => { syncTime(); mEl.value = pad(minute); });
      hEl.addEventListener('input', syncTime);
      mEl.addEventListener('input', syncTime);
      const enterPick = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); syncTime(); if (sel) applyResult(new Date(sel.getFullYear(), sel.getMonth(), sel.getDate(), hour, minute)); }
      };
      hEl.addEventListener('keydown', enterPick);
      mEl.addEventListener('keydown', enterPick);

      panel.querySelector('[data-act="clear"]').addEventListener('click', () => applyResult(null));
      panel.querySelector('[data-act="now"]').addEventListener('click', () => {
        const d = new Date();
        d.setSeconds(0, 0);
        applyResult(d);
      });
      panel.querySelector('[data-act="ok"]').addEventListener('click', () => {
        syncTime();
        if (sel) applyResult(new Date(sel.getFullYear(), sel.getMonth(), sel.getDate(), hour, minute));
      });

      position();
    }

    function position() {
      const r = trigger.getBoundingClientRect();
      panel.style.left = '0px';
      panel.style.top = '0px';
      const pw = panel.offsetWidth;
      const ph = panel.offsetHeight;
      let left = r.left;
      if (left + pw > window.innerWidth - 10) left = Math.max(10, window.innerWidth - pw - 10);
      let top = r.bottom + 8;
      if (top + ph > window.innerHeight - 10 && r.top - ph - 8 > 10) top = r.top - ph - 8;
      panel.style.left = left + 'px';
      panel.style.top = Math.max(10, top) + 'px';
    }

    function cleanup() {
      if (!panel.isConnected) return;
      panel.remove();
      trigger.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
      if (activePopover && activePopover.panel === panel) activePopover = null;
    }

    document.body.appendChild(panel);
    render();

    activePopover = {
      panel,
      contains: (t) => trigger.contains(t) || panel.contains(t),
      reposition: position,
      close: cleanup,
    };
  }

  function enhanceDateTime(input) {
    if (input.dataset.uiDt) return;
    input.dataset.uiDt = '1';
    const placeholder = input.dataset.placeholder || '选择日期与时间';
    const wrap = document.createElement('div');
    wrap.className = 'dtx';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'dtx-trigger is-empty';
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.innerHTML = `<span class="dtx-text">${escapeHtml(placeholder)}</span>${ICON_CAL}`;

    input.type = 'hidden';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(trigger);
    wrap.appendChild(input);

    const d0 = parseInputValue(input.value);
    if (d0) {
      trigger.classList.remove('is-empty');
      trigger.querySelector('.dtx-text').textContent = fmtDisplay(d0);
    }

    const ctx = { hidden: input, trigger, placeholder };
    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (activePopover && activePopover.trigger === trigger) { closePopover(); return; }
      openDateTime(ctx);
      if (activePopover) activePopover.trigger = trigger;
    });
    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        trigger.click();
      }
    });
  }

  /* ------------------------------------------------------------
     number stepper
     ------------------------------------------------------------ */
  function enhanceNumber(input) {
    if (input.dataset.uiNum || input.hasAttribute('data-no-ui')) return;
    input.dataset.uiNum = '1';
    const wrap = document.createElement('span');
    wrap.className = 'numx';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    const btns = document.createElement('span');
    btns.className = 'numx-btns';
    btns.innerHTML = `<button type="button" tabindex="-1" aria-label="增加">${ICON_CHEV(true)}</button><button type="button" tabindex="-1" aria-label="减少">${ICON_CHEV(false)}</button>`;
    wrap.appendChild(btns);

    const [up, down] = btns.querySelectorAll('button');
    const stepSize = () => {
      const s = parseFloat(input.step);
      return Number.isFinite(s) && s > 0 ? s : 1;
    };
    const clamp = (v) => {
      const min = input.min !== '' ? parseFloat(input.min) : -Infinity;
      const max = input.max !== '' ? parseFloat(input.max) : Infinity;
      if (Number.isFinite(min)) v = Math.max(min, v);
      if (Number.isFinite(max)) v = Math.min(max, v);
      return v;
    };
    const bump = (dir) => {
      const cur = input.value === '' ? 0 : parseFloat(input.value);
      const base = Number.isFinite(cur) ? cur : 0;
      input.value = String(clamp(base + dir * stepSize()));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    up.addEventListener('click', (e) => { e.preventDefault(); bump(1); });
    down.addEventListener('click', (e) => { e.preventDefault(); bump(-1); });
  }

  /* ------------------------------------------------------------
     range fill
     ------------------------------------------------------------ */
  function paintRange(input) {
    const min = parseFloat(input.min || '0');
    const max = parseFloat(input.max || '100');
    const v = parseFloat(input.value || '0');
    const pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--pct', pct + '%');
  }
  function enhanceRange(input) {
    if (input.dataset.uiRange) return;
    input.dataset.uiRange = '1';
    paintRange(input);
    input.addEventListener('input', () => paintRange(input));
    input.addEventListener('change', () => paintRange(input));
    const proto = Object.getPrototypeOf(input);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set && desc.get && !input.__uiValPatched) {
      input.__uiValPatched = true;
      Object.defineProperty(input, 'value', {
        configurable: true,
        get() { return desc.get.call(this); },
        set(v) { desc.set.call(this, v); paintRange(this); },
      });
    }
  }

  /* ------------------------------------------------------------
     scroll-state keeping: reposition open popovers on scroll
     ------------------------------------------------------------ */
  let rafReposition = 0;
  document.addEventListener('scroll', (e) => {
    if (!activePopover || !activePopover.reposition) return;
    const t = e.target;
    if (activePopover.panel && t && t.nodeType === 1 && activePopover.panel.contains(t)) return;
    if (activePopover.contains && t && t.nodeType === 1 && activePopover.contains(t)) return;
    if (rafReposition) return;
    rafReposition = requestAnimationFrame(() => {
      rafReposition = 0;
      if (activePopover && activePopover.reposition) activePopover.reposition();
    });
  }, true);

  /* ------------------------------------------------------------
     bespoke tooltip layer (replaces native title bubbles)
     ------------------------------------------------------------ */
  let tipEl = null;
  let tipTimer = 0;
  let tipTarget = null;

  function hideTip() {
    clearTimeout(tipTimer);
    if (tipEl) { tipEl.remove(); tipEl = null; }
    if (tipTarget) {
      const t = tipTarget.getAttribute('data-tip-text');
      if (t != null && !tipTarget.getAttribute('title')) tipTarget.setAttribute('title', t);
      tipTarget = null;
    }
  }

  function showTip(el) {
    const text = el.getAttribute('title');
    if (!text) return;
    el.setAttribute('data-tip-text', text);
    el.removeAttribute('title');
    tipTarget = el;
    tipEl = document.createElement('div');
    tipEl.className = 'tipx';
    tipEl.setAttribute('role', 'tooltip');
    tipEl.textContent = text;
    document.body.appendChild(tipEl);
    const r = el.getBoundingClientRect();
    const tw = tipEl.offsetWidth;
    const th = tipEl.offsetHeight;
    let left = r.left + r.width / 2 - tw / 2;
    left = Math.max(8, Math.min(window.innerWidth - tw - 8, left));
    let top = r.top - th - 9;
    if (top < 8) top = r.bottom + 9;
    tipEl.style.left = left + 'px';
    tipEl.style.top = top + 'px';
  }

  document.addEventListener('mouseover', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('[title]') : null;
    if (!el || el === tipTarget) return;
    hideTip();
    tipTimer = setTimeout(() => { if (document.body.contains(el)) showTip(el); }, 380);
  }, true);
  document.addEventListener('mouseout', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('[title], [data-tip-text]') : null;
    if (el && (!e.relatedTarget || !el.contains(e.relatedTarget))) hideTip();
  }, true);
  document.addEventListener('mousedown', hideTip, true);
  document.addEventListener('keydown', hideTip, true);
  window.addEventListener('scroll', hideTip, true);

  /* ------------------------------------------------------------
     mobile navigation drawer
     ------------------------------------------------------------ */
  const mobileNavMq = window.matchMedia('(max-width: 860px)');
  let mobileNav = null;

  function initMobileNav() {
    const sidebar = document.querySelector('.app-shell > .sidebar');
    if (!sidebar) return null;
    const main = document.querySelector('.app-shell > .main');
    const scrim = document.getElementById('sidebarScrim');
    const toggles = Array.from(document.querySelectorAll('[data-sidebar-toggle]'));
    const closeBtn = sidebar.querySelector('[data-sidebar-close]');
    let returnFocus = null;

    const isOpen = () => document.body.classList.contains('sidebar-open');
    const setInert = (el, on) => {
      if (!el) return;
      if (on) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    };

    function sync() {
      const mobile = mobileNavMq.matches;
      if (!mobile && isOpen()) document.body.classList.remove('sidebar-open');
      const open = mobile && isOpen();
      toggles.forEach((t) => t.setAttribute('aria-expanded', open ? 'true' : 'false'));
      if (scrim) scrim.hidden = !open;
      setInert(sidebar, mobile && !open);
      setInert(main, open);
    }

    function openSidebar(trigger) {
      if (!mobileNavMq.matches) return;
      closePopover();
      hideTip();
      returnFocus = trigger || document.activeElement;
      document.body.classList.add('sidebar-open');
      sync();
      requestAnimationFrame(() => {
        if (closeBtn) closeBtn.focus({ preventScroll: true });
      });
    }

    function closeSidebar(opts) {
      if (!isOpen()) return;
      document.body.classList.remove('sidebar-open');
      sync();
      const restore = !opts || opts.restore !== false;
      if (restore && returnFocus && document.contains(returnFocus)) {
        returnFocus.focus({ preventScroll: true });
      }
      returnFocus = null;
    }

    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || !target.closest) return;
      const toggle = target.closest('[data-sidebar-toggle]');
      if (toggle) {
        e.preventDefault();
        openSidebar(toggle);
        return;
      }
      if (target.closest('[data-sidebar-close]')) {
        e.preventDefault();
        closeSidebar();
        return;
      }
      if (scrim && target === scrim) {
        closeSidebar();
        return;
      }
      if (isOpen() && target.closest('.sidebar .nav-item, .sidebar .new-chat-btn, .sidebar .conv-item')) {
        closeSidebar({ restore: false });
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen()) {
        e.preventDefault();
        closeSidebar();
      }
    });

    const onMediaChange = () => sync();
    if (mobileNavMq.addEventListener) mobileNavMq.addEventListener('change', onMediaChange);
    else if (mobileNavMq.addListener) mobileNavMq.addListener(onMediaChange);
    window.addEventListener('resize', onMediaChange);

    sync();
    return { openSidebar, closeSidebar, sync };
  }

  function openSidebar(trigger) {
    if (mobileNav) mobileNav.openSidebar(trigger);
  }

  function closeSidebar(opts) {
    if (mobileNav) mobileNav.closeSidebar(opts);
  }

  /* Shorten composer placeholders on small screens to avoid clipped hints. */
  function initResponsivePlaceholders() {
    const apply = () => {
      document.querySelectorAll('[data-placeholder-mobile]').forEach((el) => {
        if (!('placeholderDesktop' in el.dataset)) {
          el.dataset.placeholderDesktop = el.getAttribute('placeholder') || '';
        }
        el.setAttribute('placeholder', mobileNavMq.matches ? (el.dataset.placeholderMobile || '') : el.dataset.placeholderDesktop);
      });
    };
    apply();
    if (mobileNavMq.addEventListener) mobileNavMq.addEventListener('change', apply);
    else if (mobileNavMq.addListener) mobileNavMq.addListener(apply);
  }

  /* ------------------------------------------------------------
     public API
     ------------------------------------------------------------ */
  function wrapTextarea(ta) {
    if (ta.dataset.uiTa || ta.closest('.tax') || !ta.parentNode || ta.parentNode.nodeType !== 1) return;
    ta.dataset.uiTa = '1';
    const wrap = document.createElement('div');
    wrap.className = 'tax';
    ta.parentNode.insertBefore(wrap, ta);
    wrap.appendChild(ta);
  }

  function enhance(root) {
    const scope = root && root.querySelectorAll ? root : document;
    if (scope !== document && scope.matches) {
      if (scope.matches('select')) enhanceSelect(scope);
      if (scope.matches('input[type="datetime-local"]')) enhanceDateTime(scope);
      if (scope.matches('input[type="number"]')) enhanceNumber(scope);
      if (scope.matches('input[type="range"]')) enhanceRange(scope);
      if (scope.matches('.pg-advanced textarea, .pg-sys textarea')) wrapTextarea(scope);
    }
    scope.querySelectorAll('.pg-sys summary, .pg-advanced summary').forEach((sm) => {
      if (sm.dataset.uiSum) return;
      sm.dataset.uiSum = '1';
      sm.setAttribute('role', 'button');
      sm.setAttribute('tabindex', '0');
      sm.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sm.parentElement.open = !sm.parentElement.open; }
      });
    });
    scope.querySelectorAll('select:not([data-ui-sel])').forEach(enhanceSelect);
    scope.querySelectorAll('input[type="datetime-local"]:not([data-ui-dt])').forEach(enhanceDateTime);
    scope.querySelectorAll('input[type="number"]:not([data-ui-num])').forEach(enhanceNumber);
    scope.querySelectorAll('input[type="range"]:not([data-ui-range])').forEach(enhanceRange);
    scope.querySelectorAll('.pg-advanced textarea, .pg-sys textarea').forEach(wrapTextarea);
  }

  function toLocalInput(sec) {
    if (!sec) return '';
    return toInputValue(new Date(sec * 1000));
  }

  window.SenaraUI = {
    enhance,
    closePopover,
    toLocalInput,
    openSidebar,
    closeSidebar,
    refresh(root) {
      enhance(root || document);
      if (root && root.querySelectorAll) {
        root.querySelectorAll('input[type="range"]').forEach(paintRange);
      }
    },
  };

  function bootUi() {
    enhance(document);
    document.querySelectorAll('input[type="range"]').forEach(paintRange);
    mobileNav = initMobileNav();
    initResponsivePlaceholders();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootUi);
  } else {
    bootUi();
  }

  try {
    let pending = false;
    const queue = new Set();
    const run = () => {
      pending = false;
      const nodes = Array.from(queue);
      queue.clear();
      for (const n of nodes) {
        if (!n.isConnected) continue;
        enhance(n);
        n.querySelectorAll && n.querySelectorAll('input[type="range"]').forEach((r) => { if (r.dataset.uiRange) paintRange(r); });
      }
      document.querySelectorAll('input[type="range"]').forEach((r) => { if (r.dataset.uiRange) paintRange(r); });
    };
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (!m.addedNodes || !m.addedNodes.length) continue;
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.hasAttribute && n.hasAttribute('data-ui-sel')) continue;
          if (n.closest && n.closest('.selx-menu, .dtx-panel, .tipx')) continue;
          queue.add(n);
        }
      }
      if (!queue.size || pending) return;
      pending = true;
      requestAnimationFrame(run);
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  } catch {}
})();
