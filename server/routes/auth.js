import { Router } from 'express';
import { db, now, getSetting } from '../db.js';
import { h, fail, signToken, selfUser, requireAuth, audit } from '../auth.js';

const r = Router();
// Single-user app: requests made on this machine itself (direct loopback, not via a proxy) are signed in as the local user.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const isLocalRequest = (req) => process.env.AUTO_LOGIN_LOCAL !== '0'
  && LOOPBACK.has(req.socket.remoteAddress) && !req.headers['x-forwarded-for'];

r.get('/config', (req, res) => {
  res.json({ site_name: getSetting('site_name', 'TeamHub'), auto_login: isLocalRequest(req) });
});

r.post('/local', h((req, res) => {
  if (!isLocalRequest(req)) fail(403, '이 PC에서 접속할 때만 사용할 수 있습니다.');
  const u = db.get('SELECT * FROM users WHERE active = 1 ORDER BY id LIMIT 1');
  if (!u) fail(404, '사용자 정보가 없습니다.');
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

export default r;
