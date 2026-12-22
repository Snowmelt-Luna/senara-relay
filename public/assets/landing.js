(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const canAutoFocus = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  function fmtUptime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '—';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d} 天 ${String(h).padStart(2, '0')} 时`;
    if (h > 0) return `${h} 时 ${String(m).padStart(2, '0')} 分`;
    return `${m} 分钟`;
  }

  async function loadStatus() {
    const dot = $('statusDot'), pill = $('statusPill'), text = $('statusText'), meta = $('statusMeta');
    if (!dot) return;
    try {
      const res = await fetch('/api/public/status', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) throw new Error('status ' + res.status);
      const data = await res.json();
      const models = Array.isArray(data.models) ? data.models : [];
      const online = !!data.online;
      pill.classList.toggle('is-online', online);
      pill.classList.toggle('is-offline', !online);
      dot.className = 'dot ' + (online ? 'ok' : 'off');
      text.textContent = online ? '服务在线 · 正在等待请求' : '渠道离线 · 正在恢复中';
      meta.textContent = models.length ? `${models.length} 个模型已接入` : '暂无可用模型';
      $('statModels').textContent = models.length ? String(models.length).padStart(2, '0') : '—';
      const lats = models.map((m) => m.latency_ms).filter((v) => typeof v === 'number');
      $('statLatency').textContent = lats.length ? Math.min(...lats) + ' ms' : '—';
      $('statUptime').textContent = fmtUptime(data.uptime_s);
    } catch {
      pill.classList.remove('is-online');
      pill.classList.add('is-offline');
      dot.className = 'dot off';
      text.textContent = '暂时无法连接服务';
    }
  }

  function showPane(which) {
    const isAdmin = which === 'admin';
    $('studentPane').hidden = isAdmin;
    $('adminPane').hidden = !isAdmin;
    $('toAdminBtn').hidden = isAdmin;
    $('toStudentBtn').hidden = !isAdmin;
    const card = $('authCard');
    card.classList.remove('paneIn'); void card.offsetWidth; card.classList.add('paneIn');
    if (canAutoFocus()) {
      if (isAdmin) setTimeout(() => $('adminPassword').focus(), 60);
      else setTimeout(() => $('studentId').focus(), 60);
    }
  }

  function shakeCard() {
    const card = $('authCard');
    card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
  }

  async function checkSessions() {
    try {
      const r1 = await fetch('/api/student/me', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (r1.ok) { location.replace('/portal'); return true; }
    } catch {}
    try {
      const r2 = await fetch('/api/auth/me', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (r2.ok) { location.replace('/app'); return true; }
    } catch {}
    return false;
  }

  const STUDENT_BTN = '<span>登录并进入门户</span><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 8h11M9 3.5 13.5 8 9 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ADMIN_BTN = '<span>进入管理控制台</span><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 8h11M9 3.5 13.5 8 9 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function bindStudent() {
    const form = $('studentForm'), sid = $('studentId'), pw = $('studentPassword'), err = $('studentError'), btn = $('studentBtn');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const student_id = sid.value.trim();
      const password = pw.value;
      if (!student_id || !password) { err.textContent = '请输入学号与统一认证密码'; (student_id ? pw : sid).focus(); return; }
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span><span>正在向统一认证求证…</span>';
      try {
        const res = await fetch('/api/student/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ student_id, password }),
        });
        let data = null; try { data = await res.json(); } catch {}
        if (res.ok && data && data.ok) {
          btn.innerHTML = '<span>验证通过 · 正在进入门户</span>';
          location.href = '/portal';
          return;
        }
        err.textContent = (data && data.error) || '登录失败，请稍后重试';
        shakeCard();
        if (canAutoFocus()) pw.select();
      } catch {
        err.textContent = '网络异常，无法连接服务';
      } finally {
        btn.disabled = false;
        btn.innerHTML = STUDENT_BTN;
      }
    });
  }

  function bindAdmin() {
    const form = $('adminForm'), input = $('adminPassword'), err = $('adminError'), btn = $('adminBtn');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const password = input.value;
      if (!password) { err.textContent = '请输入控制台密码'; input.focus(); return; }
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span><span>正在验证…</span>';
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ password }),
        });
        let data = null; try { data = await res.json(); } catch {}
        if (res.ok && data && data.ok) {
          btn.innerHTML = '<span>验证通过 · 正在进入</span>';
          location.href = '/app';
          return;
        }
        err.textContent = (data && data.error) || '登录失败，请重试';
        shakeCard();
        if (canAutoFocus()) input.select();
      } catch {
        err.textContent = '网络异常，无法连接服务';
      } finally {
        btn.disabled = false;
        btn.innerHTML = ADMIN_BTN;
      }
    });
  }

  (async () => {
    const inApp = await checkSessions();
    if (inApp) return;
    bindStudent();
    bindAdmin();
    $('toAdminBtn').addEventListener('click', () => showPane('admin'));
    $('toStudentBtn').addEventListener('click', () => showPane('student'));
    if (location.hash === '#admin' || /[?&]admin=1/.test(location.search)) showPane('admin');
    loadStatus();
    setInterval(loadStatus, 30000);
    if (canAutoFocus()) {
      setTimeout(() => { const a = $('adminPane'); if (a && !a.hidden) $('adminPassword').focus(); else $('studentId').focus(); }, 450);
    }
  })();
})();
