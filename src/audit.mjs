import { db } from './db.mjs';
import { nowSec } from './env.mjs';
import { clientIp } from './http-util.mjs';

// 记录管理员/管理 API 令牌的写操作
export function audit(req, action, target = '', detail = '') {
  try {
    const ip = req ? clientIp(req) : '';
    const actor = (req && req.__auditActor) || 'admin';
    const dt = typeof detail === 'string' ? detail : (() => { try { return JSON.stringify(detail); } catch { return String(detail); } })();
    db.prepare('INSERT INTO audit_logs (ts, actor, action, target, detail, ip) VALUES (?,?,?,?,?,?)').run(
      nowSec(), actor, String(action).slice(0, 60), String(target || '').slice(0, 160), String(dt || '').slice(0, 600), ip
    );
  } catch {}
}

export function auditPublic(r) {
  return {
    id: r.id, ts: r.ts, actor: r.actor, action: r.action,
    target: r.target || '', detail: r.detail || '', ip: r.ip || '',
  };
}
