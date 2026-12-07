import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { db, now, getSetting, setSetting } from '../db.js';
import { h, fail, requirePerm, publicUser, audit } from '../auth.js';
import { PERMISSIONS, ROLES, effectivePermissions } from '../permissions.js';
import { createUser, validatePassword } from './auth.js';
import { disconnectUser, toUser, online } from '../realtime.js';
import { selfUser } from '../auth.js';
import { listSlackChannels, setSlackImport, setSlackScope, setPollMinutes, syncAll, lastRunAt, pollMinutes } from '../slack.js';

const r = Router();

const activeAdmins = () => db.get(`SELECT COUNT(*) c FROM users WHERE role = 'admin' AND active = 1`).c;

function loadUser(id) {
  const u = db.get('SELECT * FROM users WHERE id = ?', Number(id));
  if (!u) fail(404, '사용자를 찾을 수 없습니다.');
  return u;
}
function pushSelf(userId) {
  const u = db.get('SELECT * FROM users WHERE id = ?', userId);
  if (u) toUser(userId, 'me:updated', selfUser(u));
}
// A non-admin holder of role.manage may only touch non-admins and only hand out permissions they hold themselves.
function guardManager(req, target, perms = []) {
  if (req.user.role === 'admin') return;
  if (target.role === 'admin') fail(403, '관리자 계정은 관리자만 변경할 수 있습니다.');
  for (const p of perms) if (!req.perms.has(p)) fail(403, `본인이 가지지 않은 권한(${p})은 부여할 수 없습니다.`);
}

// ---------------------------------------------------------------- meta
r.get('/meta', requirePerm('user.manage', 'role.manage', 'settings.manage', 'audit.view'), (req, res) => {
  res.json({ permissions: PERMISSIONS, roles: ROLES });
});

r.get('/stats', requirePerm('user.manage', 'settings.manage', 'audit.view'), (req, res) => {
  const c = (sql, ...p) => db.get(sql, ...p).c;
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  res.json({
    users: c('SELECT COUNT(*) c FROM users'),
    active_users: c('SELECT COUNT(*) c FROM users WHERE active = 1'),
    online: online.size,
    projects: c('SELECT COUNT(*) c FROM projects WHERE archived = 0'),
    issues: c('SELECT COUNT(*) c FROM issues'),
    open_issues: c(`SELECT COUNT(*) c FROM issues WHERE status NOT IN ('done','drop')`),
    channels: c(`SELECT COUNT(*) c FROM channels WHERE type <> 'dm' AND archived = 0`),
    messages_7d: c('SELECT COUNT(*) c FROM messages WHERE created_at >= ?', since),
    issues_created_7d: c('SELECT COUNT(*) c FROM issues WHERE created_at >= ?', since),
    issues_resolved_7d: c('SELECT COUNT(*) c FROM issues WHERE resolved_at >= ?', since),
    by_role: db.all('SELECT role, COUNT(*) c FROM users GROUP BY role'),
  });
});

// ---------------------------------------------------------------- users
r.get('/users', requirePerm('user.manage', 'role.manage'), (req, res) => {
  const overrides = db.all('SELECT user_id, permission, granted FROM user_permissions');
  res.json(db.all('SELECT * FROM users ORDER BY active DESC, role, display_name').map(u => ({
    ...publicUser(u), must_change_password: !!u.must_change_password, online: online.has(u.id),
    overrides: overrides.filter(o => o.user_id === u.id).map(o => ({ permission: o.permission, granted: !!o.granted })),
    effective: [...effectivePermissions(u)],
  })));
});

r.post('/users', requirePerm('user.manage'), h((req, res) => {
  const { username, display_name, email, role = 'member', title, password } = req.body || {};
  if (!ROLES[role]) fail(400, '알 수 없는 역할입니다.');
  if (role === 'admin' && req.user.role !== 'admin') fail(403, '관리자 역할은 관리자만 부여할 수 있습니다.');
  const pw = password || crypto.randomBytes(9).toString('base64url');
  const u = createUser({ username, password: pw, display_name, email, role, title });
  audit(req, 'user.create', u.username, { role });
  res.status(201).json({ user: publicUser(u), temp_password: password ? undefined : pw });
}));

r.patch('/users/:id', requirePerm('user.manage', 'role.manage'), h(async (req, res) => {
  const u = loadUser(req.params.id);
  const { role, active, display_name, title, email } = req.body || {};
  guardManager(req, u);
  if (role !== undefined && role !== u.role) {
    if (!req.perms.has('role.manage')) fail(403, '역할 변경 권한이 없습니다.');
    if (!ROLES[role]) fail(400, '알 수 없는 역할입니다.');
    if (role === 'admin' && req.user.role !== 'admin') fail(403, '관리자 역할은 관리자만 부여할 수 있습니다.');
    if (u.role === 'admin' && activeAdmins() <= 1) fail(400, '마지막 관리자의 역할은 변경할 수 없습니다.');
    db.run('UPDATE users SET role = ? WHERE id = ?', role, u.id);
    audit(req, 'user.role', u.username, { from: u.role, to: role });
  }
  if (active !== undefined && !!active !== !!u.active) {
    if (!req.perms.has('user.manage')) fail(403, '권한이 없습니다.');
    if (u.id === req.user.id) fail(400, '자기 자신은 비활성화할 수 없습니다.');
    if (!active && u.role === 'admin' && activeAdmins() <= 1) fail(400, '마지막 관리자는 비활성화할 수 없습니다.');
    db.run('UPDATE users SET active = ?, token_version = token_version + 1 WHERE id = ?', !!active, u.id);
    audit(req, active ? 'user.activate' : 'user.deactivate', u.username);
    if (!active) await disconnectUser(u.id);
  }
  if (display_name !== undefined || title !== undefined || email !== undefined) {
    if (!req.perms.has('user.manage')) fail(403, '권한이 없습니다.');
    if (email && db.get('SELECT 1 FROM users WHERE email = ? AND id <> ?', email, u.id)) fail(409, '이미 사용 중인 이메일입니다.');
    db.run(`UPDATE users SET display_name = COALESCE(?, display_name), title = COALESCE(?, title), email = CASE WHEN ? THEN ? ELSE email END WHERE id = ?`,
      display_name?.trim() || null, title ?? null, email !== undefined, email || null, u.id);
    audit(req, 'user.update', u.username);
  }
  pushSelf(u.id);
  res.json({ user: publicUser(db.get('SELECT * FROM users WHERE id = ?', u.id)) });
}));

r.post('/users/:id/reset-password', requirePerm('user.manage'), h(async (req, res) => {
  const u = loadUser(req.params.id);
  guardManager(req, u);
  const pw = req.body?.password || crypto.randomBytes(9).toString('base64url');
  validatePassword(pw);
  db.run('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', bcrypt.hashSync(pw, 10), u.id);
  audit(req, 'user.reset_password', u.username);
  await disconnectUser(u.id);
  res.json({ temp_password: pw });
}));

r.delete('/users/:id', requirePerm('user.manage'), h(async (req, res) => {
  const u = loadUser(req.params.id);
  guardManager(req, u);
  if (u.id === req.user.id) fail(400, '자기 자신은 삭제할 수 없습니다.');
  if (u.role === 'admin' && activeAdmins() <= 1) fail(400, '마지막 관리자는 삭제할 수 없습니다.');
  await disconnectUser(u.id);
  db.run('DELETE FROM users WHERE id = ?', u.id);
  audit(req, 'user.delete', u.username);
  res.json({ ok: true });
}));

// Per-user permission overrides: body { permission, state: 'grant' | 'revoke' | 'inherit' }
r.put('/users/:id/permissions', requirePerm('role.manage'), h((req, res) => {
  const u = loadUser(req.params.id);
  const { permission, state } = req.body || {};
  if (!PERMISSIONS[permission]) fail(400, '알 수 없는 권한입니다.');
  if (u.role === 'admin') fail(400, '관리자는 항상 모든 권한을 가집니다.');
  guardManager(req, u, [permission]);
  if (state === 'inherit') db.run('DELETE FROM user_permissions WHERE user_id = ? AND permission = ?', u.id, permission);
  else if (state === 'grant' || state === 'revoke') {
    db.run(`INSERT INTO user_permissions(user_id, permission, granted, granted_by, created_at) VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(user_id, permission) DO UPDATE SET granted = excluded.granted, granted_by = excluded.granted_by, created_at = excluded.created_at`,
      u.id, permission, state === 'grant', req.user.id, now());
  } else fail(400, 'state는 grant / revoke / inherit 중 하나여야 합니다.');
  audit(req, 'permission.user', u.username, { permission, state });
  pushSelf(u.id);
  res.json({ effective: [...effectivePermissions(db.get('SELECT * FROM users WHERE id = ?', u.id))] });
}));

// ---------------------------------------------------------------- roles
r.get('/roles', requirePerm('role.manage'), (req, res) => {
  const rows = db.all('SELECT role, permission FROM role_permissions');
  res.json(Object.keys(ROLES).map(role => ({
    role, ...ROLES[role],
    permissions: role === 'admin' ? Object.keys(PERMISSIONS) : rows.filter(x => x.role === role).map(x => x.permission),
    users: db.get('SELECT COUNT(*) c FROM users WHERE role = ?', role).c,
  })));
});

r.put('/roles/:role', requirePerm('role.manage'), h((req, res) => {
  const role = req.params.role;
  if (!ROLES[role]) fail(404, '알 수 없는 역할입니다.');
  if (role === 'admin') fail(400, '관리자 역할의 권한은 변경할 수 없습니다.');
  const { permission, enabled } = req.body || {};
  if (!PERMISSIONS[permission]) fail(400, '알 수 없는 권한입니다.');
  guardManager(req, { role }, [permission]);
  if (enabled) db.run('INSERT OR IGNORE INTO role_permissions(role, permission) VALUES(?, ?)', role, permission);
  else db.run('DELETE FROM role_permissions WHERE role = ? AND permission = ?', role, permission);
  audit(req, 'permission.role', role, { permission, enabled: !!enabled });
  for (const u of db.all('SELECT id FROM users WHERE role = ?', role)) pushSelf(u.id);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- settings
r.get('/settings', requirePerm('settings.manage'), (req, res) => {
  res.json({
    site_name: getSetting('site_name', 'TeamHub'),
  });
});

r.put('/settings', requirePerm('settings.manage'), h((req, res) => {
  const { site_name } = req.body || {};
  if (site_name !== undefined) setSetting('site_name', String(site_name).trim().slice(0, 40) || 'TeamHub');
  audit(req, 'settings.update', '', req.body);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- Slack channel import (Settings > Slack 채널)
r.get('/slack/channels', requirePerm('settings.manage'), h(async (req, res) => {
  res.json(await listSlackChannels());
}));

r.put('/slack/channels/:sid', requirePerm('settings.manage'), h(async (req, res) => {
  const sid = String(req.params.sid);
  if (!/^[CG][A-Z0-9]+$/.test(sid)) fail(400, '잘못된 Slack 채널입니다.');
  if (req.body?.scope !== undefined) {
    const out = setSlackScope(sid, String(req.body.scope));
    audit(req, 'slack.scope', sid, out);
    return res.json(out);
  }
  const enabled = !!req.body?.enabled;
  const out = await setSlackImport(sid, enabled, req.user.id);
  audit(req, enabled ? 'slack.import_on' : 'slack.import_off', sid, out);
  res.json(out);
}));

r.put('/slack/settings', requirePerm('settings.manage'), h((req, res) => {
  setPollMinutes(Number(req.body?.poll_minutes));
  audit(req, 'slack.poll', '', { poll_minutes: pollMinutes() });
  res.json({ poll_minutes: pollMinutes() });
}));

r.post('/slack/sync', requirePerm('settings.manage'), h(async (req, res) => {
  const added = await syncAll();
  res.json({ added, last_run_at: lastRunAt() });
}));

// ---------------------------------------------------------------- audit
r.get('/audit', requirePerm('audit.view'), (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const before = Number(req.query.before) || 1e15;
  const q = `%${req.query.q || ''}%`;
  res.json(db.all(`SELECT a.*, u.username, u.display_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.id < ? AND (a.action LIKE ? OR a.target LIKE ? OR IFNULL(u.username,'') LIKE ?) ORDER BY a.id DESC LIMIT ?`, before, q, q, q, limit));
});

export default r;
