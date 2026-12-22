(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  function fmtUptime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '—';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d} 天 ${String(h).padStart(2, '0')} 时`;
    if (h > 0) return `${h} 时 ${String(m).padStart(2, '0')} 分`;
    return `${m} 分钟`;
  }

  function updateNavState() {
    const nav = $('homeNav');
    if (!nav) return;
    nav.classList.toggle('is-scrolled', window.scrollY > 8);
  }

  async function loadStatus() {
    const dot = $('navStatusDot');
    const text = $('navStatusText');
    try {
      const res = await fetch('/api/public/status', {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error('status ' + res.status);
      const data = await res.json();
      const models = Array.isArray(data.models) ? data.models : [];
      const online = !!data.online;

      if (dot) dot.className = 'dot ' + (online ? 'ok' : 'off');
      if (text) text.textContent = online ? '服务在线' : '渠道离线';

      $('statModels').textContent = models.length ? String(models.length).padStart(2, '0') : '—';
      const lats = models.map((m) => m.latency_ms).filter((v) => typeof v === 'number' && Number.isFinite(v));
      $('statLatency').textContent = lats.length ? Math.min(...lats) + ' ms' : '—';
      $('statUptime').textContent = fmtUptime(data.uptime_s);
    } catch {
      if (dot) dot.className = 'dot unknown';
      if (text) text.textContent = '状态未知';
    }
  }

  let tick = false;
  window.addEventListener('scroll', () => {
    if (tick) return;
    tick = true;
    requestAnimationFrame(() => { tick = false; updateNavState(); });
  }, { passive: true });

  updateNavState();
  loadStatus();
  setInterval(loadStatus, 30000);
})();
