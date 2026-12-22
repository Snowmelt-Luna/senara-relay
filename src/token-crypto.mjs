import crypto from 'node:crypto';
import { env } from './env.mjs';

// Encrypts recoverable token keys at rest (AES-256-GCM).
// Secret comes from TOKEN_ENC_SECRET in .env; never stored in the database.
const SECRET = String(env.TOKEN_ENC_SECRET || env.SESSION_SECRET || 'senara-local-token-key').trim();
const KEY = crypto.createHash('sha256').update('senara:token-enc:' + SECRET).digest();

export function encryptTokenKey(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'v1:' + iv.toString('base64url') + ':' + tag.toString('base64url') + ':' + ct.toString('base64url');
}

export function decryptTokenKey(enc) {
  if (!enc || typeof enc !== 'string') return null;
  const m = /^v1:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/.exec(enc);
  if (!m) return null;
  try {
    const iv = Buffer.from(m[1], 'base64url');
    const tag = Buffer.from(m[2], 'base64url');
    const ct = Buffer.from(m[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

// 通用密文字段（如学生统一认证密码：仅用于上游会话过期时自动重登）
export function encryptSecret(plain) {
  return encryptTokenKey(plain);
}
export function decryptSecret(enc) {
  return decryptTokenKey(enc);
}
