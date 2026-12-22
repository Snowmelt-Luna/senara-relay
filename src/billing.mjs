import { db } from './db.mjs';
import { nowSec } from './env.mjs';

export function getPrice(model) {
  if (!model) return null;
  try {
    return db.prepare('SELECT * FROM model_prices WHERE model = ?').get(String(model)) || null;
  } catch { return null; }
}

export function calcCost(model, usage) {
  if (!usage) return 0;
  const p = getPrice(model);
  if (!p) return 0;
  const input = Number(p.input_per_million) || 0;
  const output = Number(p.output_per_million) || 0;
  if (!input && !output) return 0;
  const c = (Number(usage.prompt_tokens || 0) / 1e6) * input + (Number(usage.completion_tokens || 0) / 1e6) * output;
  return Math.round(c * 1e6) / 1e6;
}

export function listPrices() {
  return db.prepare('SELECT * FROM model_prices ORDER BY model').all();
}

export function setPrice(model, inputPerMillion, outputPerMillion, currency = 'CNY') {
  const m = String(model || '').trim().slice(0, 100);
  if (!m) throw new Error('模型名不能为空');
  const i = Math.max(0, Number(inputPerMillion) || 0);
  const o = Math.max(0, Number(outputPerMillion) || 0);
  const cur = ['CNY', 'USD'].includes(currency) ? currency : 'CNY';
  db.prepare(
    `INSERT INTO model_prices (model, input_per_million, output_per_million, currency, updated_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(model) DO UPDATE SET input_per_million = excluded.input_per_million,
       output_per_million = excluded.output_per_million, currency = excluded.currency, updated_at = excluded.updated_at`
  ).run(m, i, o, cur, nowSec());
  return db.prepare('SELECT * FROM model_prices WHERE model = ?').get(m);
}

export function deletePrice(model) {
  db.prepare('DELETE FROM model_prices WHERE model = ?').run(String(model || ''));
}
