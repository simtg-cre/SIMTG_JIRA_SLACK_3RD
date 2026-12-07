import jwt from 'jsonwebtoken';
import { db, now } from './db.js';
import { config } from './config.js';
import { effectivePermissions } from './permissions.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new HttpError(status, message); };

// Wrap route handlers so thrown errors reach the error middleware.
export const h = (fn) => (req, res, next) => {
  try {
    const r = fn(req, res, next);
    if (r && typeof r.catch === 'function') r.catch(next);
  } catch (e) { next(e); }
};

export function signToken(user) {
  return jwt.sign({ sub: user.id, v: user.token_version }, config.jwtSecret, { expiresIn: config.tokenTtl });
}

export function userFromToken(token) {
  if (!token) return null;
  try {
    const p = jwt.verify(token, config.jwtSecret);
    const u = db.get('SELECT * FROM users WHERE id = ?', p.sub);
    if (!u || !u.active || u.token_version !== p.v) return null;
    return u;
  } catch { return null; }
}

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, display_name: u.display_name, email: u.email,
    role: u.role, title: u.title, color: u.color, status_text: u.status_text, status_emoji: u.status_emoji || '',
    avatar_file_id: u.avatar_file_id || null,
    active: !!u.active, last_seen_at: u.last_seen_at, created_at: u.created_at,
  };
}

export function selfUser(u) {
  let presets = [];
  try { presets = JSON.parse(u.status_presets || '[]'); } catch {}
  return { ...publicUser(u), status_presets: presets, must_change_password: !!u.must_change_password, permissions: [...effectivePermissions(u)] };
}

export function requireAuth(req, res, next) {
  const hdr = req.headers.authorization || '';
  const token = hdr.startsWith('Bearer ') ? hdr.slice(7) : (req.query.token || null);
  const user = userFromToken(token);
  if (!user) return res.status(401).json({ error: '로그인이 필요합니다.' });
  req.user = user;
  req.perms = effectivePermissions(user);
  next();
}

export const requirePerm = (...perms) => (req, res, next) => {
  if (perms.some(p => req.perms.has(p))) return next();
  res.status(403).json({ error: '이 작업을 수행할 권한이 없습니다.' });
};

export function audit(req, action, target = '', detail = '') {
  db.run('INSERT INTO audit_log(user_id, action, target, detail, ip, created_at) VALUES(?, ?, ?, ?, ?, ?)',
    req.user?.id ?? null, action, String(target), typeof detail === 'string' ? detail : JSON.stringify(detail), req.ip || '', now());
}

// Simple in-memory rate limiter for login/registration.
const hits = new Map();
export const rateLimit = (max, windowMs) => (req, res, next) => {
  const key = `${req.path}:${req.ip}`;
  const t = Date.now();
  const arr = (hits.get(key) || []).filter(x => t - x < windowMs);
  if (arr.length >= max) return res.status(429).json({ error: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.' });
  arr.push(t); hits.set(key, arr);
  next();
};
