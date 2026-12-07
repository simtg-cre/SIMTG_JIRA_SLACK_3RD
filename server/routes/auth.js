import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, now, getSetting } from '../db.js';
import { h, fail, signToken, selfUser, requireAuth, audit, rateLimit } from '../auth.js';
import { disconnectUser } from '../realtime.js';

const r = Router();
const COLORS = ['#4f46e5', '#0891b2', '#059669', '#d97706', '#db2777', '#7c3aed', '#2563eb', '#65a30d', '#ea580c'];

export function validateUsername(u) {
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(u || '')) fail(400, '아이디는 영문/숫자/._- 3~32자여야 합니다.');
}
export function validatePassword(p) {
  if (typeof p !== 'string' || p.length < 8) fail(400, '비밀번호는 8자 이상이어야 합니다.');
}

// Every new user automatically joins public channel #general.
export function onUserCreated(userId) {
  const general = db.get(`SELECT id FROM channels WHERE name = 'general' AND type = 'public' AND archived = 0`);
  if (general) db.run('INSERT OR IGNORE INTO channel_members(channel_id, user_id, joined_at) VALUES(?, ?, ?)', general.id, userId, now());
}

export function createUser({ username, password, display_name, email, role, title, mustChange = false }) {
  validateUsername(username);
  validatePassword(password);
  if (db.get('SELECT 1 FROM users WHERE username = ?', username)) fail(409, '이미 사용 중인 아이디입니다.');
  if (email && db.get('SELECT 1 FROM users WHERE email = ?', email)) fail(409, '이미 사용 중인 이메일입니다.');
  const res = db.run(`INSERT INTO users(username, email, display_name, password_hash, role, title, color, must_change_password, created_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    username, email || null, (display_name || username).slice(0, 50), bcrypt.hashSync(password, 10), role,
    (title || '').slice(0, 60), COLORS[Math.floor(Math.random() * COLORS.length)], mustChange, now());
  onUserCreated(res.id);
  return db.get('SELECT * FROM users WHERE id = ?', res.id);
}

// Requests made on this machine itself (direct loopback, not via a proxy) skip the login screen.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const isLocalRequest = (req) => process.env.AUTO_LOGIN_LOCAL !== '0'
  && LOOPBACK.has(req.socket.remoteAddress) && !req.headers['x-forwarded-for'];

r.get('/config', (req, res) => {
  res.json({ site_name: getSetting('site_name', 'TeamHub'), auto_login: isLocalRequest(req) });
});

r.post('/local', h((req, res) => {
  if (!isLocalRequest(req)) fail(403, '이 PC에서 접속할 때만 사용할 수 있습니다.');
  const u = db.get(`SELECT * FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1`);
  if (!u) fail(404, '사용할 수 있는 관리자 계정이 없습니다.');
  req.user = u; audit(req, 'auth.login', u.username);
  res.json({ token: signToken(u), user: selfUser(u) });
}));

r.post('/login', rateLimit(10, 60_000), h((req, res) => {
  const { username, password } = req.body || {};
  const u = db.get('SELECT * FROM users WHERE username = ? OR email = ?', String(username || ''), String(username || ''));
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) {
    req.user = null; audit(req, 'auth.login_failed', username || '');
    fail(401, '아이디 또는 비밀번호가 올바르지 않습니다.');
  }
  if (!u.active) fail(403, '비활성화된 계정입니다. 관리자에게 문의하세요.');
  req.user = u; audit(req, 'auth.login', u.username);
  res.json({ token: signToken(u), user: selfUser(u) });
}));

r.get('/me', requireAuth, (req, res) => res.json({ user: selfUser(req.user) }));

r.patch('/me', requireAuth, h((req, res) => {
  const { display_name, email, title, color, status_text } = req.body || {};
  if (email && db.get('SELECT 1 FROM users WHERE email = ? AND id <> ?', email, req.user.id)) fail(409, '이미 사용 중인 이메일입니다.');
  db.run(`UPDATE users SET display_name = COALESCE(?, display_name), email = COALESCE(?, email), title = COALESCE(?, title),
          color = COALESCE(?, color), status_text = COALESCE(?, status_text) WHERE id = ?`,
    display_name?.trim()?.slice(0, 50) || null, email === undefined ? null : (email || null), title?.slice(0, 60) ?? null,
    /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : null, status_text?.slice(0, 80) ?? null, req.user.id);
  const body = req.body || {};
  if (body.status_emoji !== undefined) db.run('UPDATE users SET status_emoji = ? WHERE id = ?', String(body.status_emoji || '').slice(0, 16), req.user.id);
  if (Array.isArray(body.status_presets)) {
    const presets = body.status_presets.slice(0, 12).map(p => ({ emoji: String(p?.emoji || '').slice(0, 16), text: String(p?.text || '').trim().slice(0, 80) })).filter(p => p.text);
    db.run('UPDATE users SET status_presets = ? WHERE id = ?', JSON.stringify(presets), req.user.id);
  }
  if (body.avatar_file_id !== undefined) {
    let fid = null;
    if (body.avatar_file_id) {
      const a = db.get('SELECT * FROM attachments WHERE id = ?', Number(body.avatar_file_id));
      if (!a || a.user_id !== req.user.id || !/^image\/(png|jpeg|gif|webp)$/.test(a.mime || '')) fail(400, '프로필 사진으로 쓸 수 없는 파일입니다.');
      fid = a.id;
    }
    db.run('UPDATE users SET avatar_file_id = ? WHERE id = ?', fid, req.user.id);
  }
  res.json({ user: selfUser(db.get('SELECT * FROM users WHERE id = ?', req.user.id)) });
}));

r.post('/me/password', requireAuth, h(async (req, res) => {
  const { current, next: nextPw } = req.body || {};
  if (!bcrypt.compareSync(String(current || ''), req.user.password_hash)) fail(400, '현재 비밀번호가 올바르지 않습니다.');
  validatePassword(nextPw);
  db.run('UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ?',
    bcrypt.hashSync(nextPw, 10), req.user.id);
  audit(req, 'auth.password_changed', req.user.username);
  const u = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
  await disconnectUser(u.id); // other sessions are logged out
  res.json({ token: signToken(u), user: selfUser(u) });
}));

export default r;
