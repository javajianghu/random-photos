import crypto from 'node:crypto';
import { PASSWORD } from './config.js';

const COOKIE = 'rp_session';
const TTL_MS = 30 * 24 * 3600 * 1000;

function sign(exp) {
  return crypto.createHmac('sha256', PASSWORD).update(String(exp)).digest('hex');
}

export function createToken() {
  const exp = Date.now() + TTL_MS;
  return `${exp}.${sign(exp)}`;
}

export function verifyToken(token) {
  if (!PASSWORD || typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot < 1) return false;
  const exp = Number(token.slice(0, dot));
  const sig = token.slice(dot + 1);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = sign(exp);
  if (sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function checkPassword(input) {
  if (typeof input !== 'string' || !PASSWORD) return false;
  const a = Buffer.from(input);
  const b = Buffer.from(PASSWORD);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// 未设置 RP_PASSWORD 时不启用鉴权（本机模式）
export function authMiddleware(req, res, next) {
  if (!PASSWORD) return next();
  if (req.path === '/login' || req.path === '/auth-state') return next();
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (verifyToken(token)) return next();
  res.status(401).json({ error: '未登录或登录已过期' });
}

export const SESSION_COOKIE = COOKIE;
export const SESSION_TTL_MS = TTL_MS;
