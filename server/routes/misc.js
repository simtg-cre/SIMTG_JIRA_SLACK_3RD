// Users directory, notifications, global search, file uploads, dashboard.
import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { h, fail, publicUser, requirePerm } from '../auth.js';
import { projectAccess, channelAccess, PERMISSIONS } from '../permissions.js';
import { queryIssues, serializeMessages, STATUSES, STATUS_LABEL, TYPES, TYPE_LABEL, PRIORITIES, PRIORITY_LABEL } from '../services.js';
import { online } from '../realtime.js';

const r = Router();

r.get('/meta', (req, res) => res.json({ STATUSES, STATUS_LABEL, TYPES, TYPE_LABEL, PRIORITIES, PRIORITY_LABEL, PERMISSIONS }));

// ---------------------------------------------------------------- users
r.get('/users', (req, res) => {
  const detail = req.perms.has('user.view_directory') || req.perms.has('user.manage');
  res.json(db.all('SELECT * FROM users ORDER BY display_name').map(u => {
    const p = publicUser(u);
    if (!detail) { delete p.email; delete p.last_seen_at; }
    p.online = online.has(u.id);
    return p;
  }));
});

// ---------------------------------------------------------------- favorites (per user)
const favList = (uid) => {
  const rows = db.all('SELECT channel_id, project_id FROM favorites WHERE user_id = ? ORDER BY id', uid);
  return { channels: rows.filter(x => x.channel_id).map(x => x.channel_id), projects: rows.filter(x => x.project_id).map(x => x.project_id) };
};
const favTarget = (req) => {
  const kind = req.params.kind, id = Number(req.params.id);
  if (kind === 'channel') {
    const ch = db.get('SELECT * FROM channels WHERE id = ?', id);
    if (!ch || !channelAccess(req.user, ch).read) fail(404, '채널을 찾을 수 없습니다.');
    return ['channel_id', id];
  }
  if (kind === 'project') {
    const p = db.get('SELECT * FROM projects WHERE id = ?', id);
    if (!p || !projectAccess(req.user, p).read) fail(404, '프로젝트를 찾을 수 없습니다.');
    return ['project_id', id];
  }
  fail(400, '잘못된 요청 형식입니다.');
};
// ---------------------------------------------------------------- starred messages (per user)
const starList = (uid) => ({ messages: db.all('SELECT message_id FROM starred_messages WHERE user_id = ? ORDER BY created_at', uid).map(x => x.message_id) });
r.get('/stars', (req, res) => res.json(starList(req.user.id)));
r.put('/stars/:id', h((req, res) => {
  const id = Number(req.params.id);
  const m = db.get('SELECT channel_id FROM messages WHERE id = ?', id);
  const ch = m && db.get('SELECT * FROM channels WHERE id = ?', m.channel_id);
  if (!ch || !channelAccess(req.user, ch).read) fail(404, '메시지를 찾을 수 없습니다.');
  db.run('INSERT OR IGNORE INTO starred_messages(user_id, message_id, created_at) VALUES(?, ?, ?)', req.user.id, id, now());
  res.json(starList(req.user.id));
}));
r.delete('/stars/:id', h((req, res) => {
  db.run('DELETE FROM starred_messages WHERE user_id = ? AND message_id = ?', req.user.id, Number(req.params.id));
  res.json(starList(req.user.id));
}));
r.get('/favorites', (req, res) => res.json(favList(req.user.id)));
r.put('/favorites/:kind/:id', h((req, res) => {
  const [col, id] = favTarget(req);
  db.run(`INSERT OR IGNORE INTO favorites(user_id, ${col}, created_at) VALUES(?, ?, ?)`, req.user.id, id, now());
  res.json(favList(req.user.id));
}));
r.delete('/favorites/:kind/:id', h((req, res) => {
  const col = req.params.kind === 'project' ? 'project_id' : req.params.kind === 'channel' ? 'channel_id' : null;
  if (!col) fail(400, '잘못된 요청 형식입니다.');
  db.run(`DELETE FROM favorites WHERE user_id = ? AND ${col} = ?`, req.user.id, Number(req.params.id));
  res.json(favList(req.user.id));
}));

// ---------------------------------------------------------------- notifications
r.get('/notifications', (req, res) => {
  const rows = db.all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100', req.user.id);
  const unread = db.get('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read = 0', req.user.id).c;
  res.json({ items: rows, unread });
});
r.post('/notifications/read', h((req, res) => {
  const ids = req.body?.ids;
  if (Array.isArray(ids) && ids.length) {
    for (const id of ids) db.run('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?', Number(id), req.user.id);
  } else db.run('UPDATE notifications SET read = 1 WHERE user_id = ?', req.user.id);
  res.json({ ok: true });
}));
r.delete('/notifications', (req, res) => {
  db.run('DELETE FROM notifications WHERE user_id = ? AND read = 1', req.user.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- dashboard
// 7-day trend for the four stat tiles (one point per day, the last point is "now"). Each issue's status on a
// given day is rebuilt from its status-change history, so the last point matches the current numbers.
function dashboardTrend(uid, inP, weekAgo) {
  const points = [];
  for (let k = 6; k >= 1; k--) { const d = new Date(); d.setHours(23, 59, 59, 999); d.setDate(d.getDate() - k); points.push(d.toISOString()); }
  points.push(new Date().toISOString());
  const issues = db.all(`SELECT i.id, i.status, i.due_date, i.created_at FROM issues i WHERE i.assignee_id = ? AND ${inP}`, uid);
  const hist = new Map();
  if (issues.length) {
    for (const a of db.all(`SELECT issue_id, old_value, new_value, created_at FROM issue_activity WHERE field = 'status' AND issue_id IN (${issues.map(i => i.id).join(',')}) ORDER BY id`)) {
      if (!hist.has(a.issue_id)) hist.set(a.issue_id, []);
      hist.get(a.issue_id).push(a);
    }
  }
  const statusAt = (i, t) => {
    const h = hist.get(i.id);
    if (!h) return i.status;
    let s = h[0].old_value ?? i.status;
    for (const a of h) { if (a.created_at <= t) s = a.new_value; else break; }
    return s;
  };
  const resolved = db.all('SELECT resolved_at FROM issues WHERE assignee_id = ? AND resolved_at >= ?', uid, weekAgo).map(r => r.resolved_at);
  const out = { assigned_open: [], in_progress: [], overdue: [], done_7d: [] };
  for (const t of points) {
    const day = t.slice(0, 10);
    const open = issues.filter(i => i.created_at <= t && !['done', 'drop'].includes(statusAt(i, t)));
    out.assigned_open.push(open.length);
    out.in_progress.push(open.filter(i => statusAt(i, t) === 'in_progress').length);
    out.overdue.push(open.filter(i => i.due_date && i.due_date < day).length);
    out.done_7d.push(resolved.filter(r => r <= t).length);
  }
  return out;
}

r.get('/dashboard', (req, res) => {
  const projects = db.all('SELECT * FROM projects WHERE archived = 0').filter(p => projectAccess(req.user, p).read);
  const ids = projects.map(p => p.id);
  const inP = ids.length ? `i.project_id IN (${ids.join(',')})` : '0';
  const mine = queryIssues(`i.assignee_id = ? AND i.status NOT IN ('done','drop') AND ${inP}`, [req.user.id],
    `CASE i.priority WHEN 'highest' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, i.due_date IS NULL, i.due_date`, 50);
  const reported = queryIssues(`i.reporter_id = ? AND i.status NOT IN ('done','drop') AND ${inP}`, [req.user.id], 'i.updated_at DESC', 10);
  const recent = queryIssues(inP, [], 'i.updated_at DESC', 15);
  const today = now().slice(0, 10);
  const overdue = mine.filter(i => i.due_date && i.due_date < today).length;
  const activity = ids.length ? db.all(`SELECT a.*, i.number, i.title, p.key FROM issue_activity a JOIN issues i ON i.id = a.issue_id
    JOIN projects p ON p.id = i.project_id WHERE ${inP} ORDER BY a.id DESC LIMIT 20`) : [];
  const watching = queryIssues(`i.id IN (SELECT issue_id FROM issue_watchers WHERE user_id = ?) AND i.status NOT IN ('done','drop') AND ${inP}`, [req.user.id], 'i.updated_at DESC', 20);
  // Projects I lead (the creator becomes lead) and their open issues
  const ownedIds = projects.filter(p => p.lead_id === req.user.id
    || db.get(`SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ? AND role = 'lead'`, p.id, req.user.id)).map(p => p.id);
  const owned = ownedIds.length ? queryIssues(`i.project_id IN (${ownedIds.join(',')}) AND i.status NOT IN ('done','drop')`, [], 'i.updated_at DESC', 30) : [];
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  // Replies to me: someone else commented on an issue after I did, or answered my chat message in a thread.
  const me = req.user.id;
  const issueReplies = ids.length ? db.all(`SELECT c.id, c.user_id, c.body, c.created_at, p.key, i.number, i.title,
      (SELECT m.body FROM issue_comments m WHERE m.issue_id = c.issue_id AND m.user_id = ? AND m.created_at < c.created_at ORDER BY m.created_at DESC LIMIT 1) AS mine
    FROM issue_comments c JOIN issues i ON i.id = c.issue_id JOIN projects p ON p.id = i.project_id
    WHERE ${inP} AND c.user_id IS NOT NULL AND c.user_id <> ?
      AND EXISTS (SELECT 1 FROM issue_comments m WHERE m.issue_id = c.issue_id AND m.user_id = ? AND m.created_at < c.created_at)
    ORDER BY c.created_at DESC LIMIT 15`, me, me, me) : [];
  const readable = db.all('SELECT * FROM channels').filter(c => channelAccess(req.user, c).read).map(c => c.id);
  const threadReplies = readable.length ? db.all(`SELECT r.id, r.user_id, r.body, r.created_at, r.channel_id, r.parent_id, par.body AS mine, ch.name AS channel_name, ch.type AS channel_type
    FROM messages r JOIN messages par ON par.id = r.parent_id JOIN channels ch ON ch.id = r.channel_id
    WHERE par.user_id = ? AND r.user_id IS NOT NULL AND r.user_id <> ? AND r.deleted = 0 AND r.kind = 'user' AND r.channel_id IN (${readable.join(',')})
    ORDER BY r.id DESC LIMIT 15`, me, me) : [];
  const replies = [
    ...issueReplies.map(r => ({ kind: 'issue', id: `c${r.id}`, user_id: r.user_id, body: r.body, mine: r.mine, created_at: r.created_at, key: `${r.key}-${r.number}`, title: r.title, link: `#/issue/${r.key}-${r.number}` })),
    ...threadReplies.map(r => ({ kind: 'thread', id: `m${r.id}`, user_id: r.user_id, body: r.body, mine: r.mine, created_at: r.created_at, channel: r.channel_type === 'dm' ? null : r.channel_name, link: `#/channel/${r.channel_id}/${r.parent_id}` })),
  ].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 15);
  res.json({
    mine, reported, watching, owned, owned_projects: ownedIds, recent, activity, replies,
    stats: {
      assigned_open: mine.length, overdue,
      in_progress: mine.filter(i => i.status === 'in_progress').length,
      done_7d: db.get(`SELECT COUNT(*) c FROM issues WHERE assignee_id = ? AND resolved_at >= ?`, req.user.id, weekAgo).c,
    },
    trend: dashboardTrend(req.user.id, inP, weekAgo),
  });
});

// ---------------------------------------------------------------- search
// Free text plus GitHub-style filters inside q:
//   is:open|done|todo|progress|review   assignee:@me|@user|none   project:KEY   in:#channel   from:@user
// Issue filters (is/assignee/project) return issues only; message filters (in/from) return messages only.
const STATUS_FILTER = { open: "i.status NOT IN ('done','drop')", drop: "i.status = 'drop'", done: "i.status = 'done'", todo: "i.status IN ('todo','backlog')", backlog: "i.status = 'backlog'", progress: "i.status = 'in_progress'", in_progress: "i.status = 'in_progress'", review: "i.status = 'review'" };
const EMPTY_SEARCH = { issues: [], messages: [], comments: [], channels: [], users: [], projects: [] };
r.get('/search', (req, res) => {
  const raw = String(req.query.q || '').trim();
  const f = {};
  const q = raw.replace(/(^|\s)(is|assignee|project|in|from):(\S+)/gi, (_, sp, k, v) => { f[k.toLowerCase()] = v; return sp; }).replace(/\s+/g, ' ').trim();
  const hasFilter = Object.keys(f).length > 0;
  if (!q && !hasFilter) return res.json(EMPTY_SEARCH);
  const like = `%${q}%`;
  const userRef = (v) => {
    const name = String(v).replace(/^@/, '');
    if (name.toLowerCase() === 'me') return req.user.id;
    return db.get('SELECT id FROM users WHERE username = ? COLLATE NOCASE', name)?.id ?? -1;
  };

  let projects = db.all('SELECT * FROM projects').filter(p => projectAccess(req.user, p).read);
  if (f.project) projects = projects.filter(p => p.key.toUpperCase() === f.project.toUpperCase());
  const pids = projects.map(p => p.id);
  const issueOnly = f.is || f.assignee || f.project;
  const msgOnly = f.in || f.from;

  let issues = [];
  if (pids.length && !msgOnly) {
    const where = [`i.project_id IN (${pids.join(',')})`], params = [];
    const key = q.toUpperCase().match(/^([A-Z][A-Z0-9]{1,9})-(\d+)$/);
    if (key) { where.push('p.key = ? AND i.number = ?'); params.push(key[1], Number(key[2])); }
    else if (q) { where.push('(i.title LIKE ? OR i.description LIKE ? OR i.labels LIKE ?)'); params.push(like, like, like); }
    if (f.is) where.push(STATUS_FILTER[f.is.toLowerCase()] || '1 = 0');
    if (f.assignee) {
      if (f.assignee.toLowerCase() === 'none') where.push('i.assignee_id IS NULL');
      else { where.push('i.assignee_id = ?'); params.push(userRef(f.assignee)); }
    }
    issues = queryIssues(where.join(' AND '), params, 'i.updated_at DESC', 30);
  }

  let chans = db.all(`SELECT * FROM channels`).filter(c => channelAccess(req.user, c).read);
  let messages = [];
  if (!issueOnly) {
    let mchans = chans;
    if (f.in) mchans = chans.filter(c => c.name && c.name.toLowerCase() === f.in.replace(/^#/, '').toLowerCase());
    const cids = mchans.map(c => c.id);
    if (cids.length) {
      const where = [`deleted = 0 AND kind = 'user' AND channel_id IN (${cids.join(',')})`], params = [];
      if (q) { where.push('body LIKE ?'); params.push(like); }
      if (f.from) { where.push('user_id = ?'); params.push(userRef(f.from)); }
      messages = serializeMessages(db.all(`SELECT * FROM messages WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 30`, ...params));
    }
  }
  // Unified search needs to know where each message lives (DMs: who is in them).
  const chById = new Map(chans.map(c => [c.id, c]));
  const dmMembers = (cid) => db.all('SELECT user_id FROM channel_members WHERE channel_id = ?', cid).map(x => x.user_id);
  const place = (m) => { const c = chById.get(m.channel_id); return { ...m, channel_name: c?.name || '', channel_type: c?.type || '', dm_members: c?.type === 'dm' ? dmMembers(c.id) : undefined }; };
  if (hasFilter || !q) return res.json({ ...EMPTY_SEARCH, issues, messages: messages.map(place) });

  // Searching a person's name also brings up everything around them: what they said, DMs with them,
  // their comments, and issues assigned to / reported by them.
  const users = db.all('SELECT * FROM users WHERE active = 1 AND (username LIKE ? OR display_name LIKE ? OR email LIKE ? OR title LIKE ?) LIMIT 20', like, like, like, like);
  const people = db.all('SELECT id FROM users WHERE active = 1 AND (username LIKE ? OR display_name LIKE ?) LIMIT 10', like, like).map(u => u.id);
  const ph = people.join(',');
  const byId = (a, b) => b.id - a.id;
  const merge = (base, extra, n) => { const seen = new Set(base.map(x => x.id)); return [...base, ...extra.filter(x => !seen.has(x.id))].sort(byId).slice(0, n); };
  if (people.length) {
    const cids = chans.map(c => c.id);
    const dmIds = chans.filter(c => c.type === 'dm' && dmMembers(c.id).some(id => people.includes(id))).map(c => c.id);
    if (cids.length) {
      const extra = serializeMessages(db.all(`SELECT * FROM messages WHERE deleted = 0 AND kind = 'user' AND channel_id IN (${cids.join(',')})
        AND (user_id IN (${ph})${dmIds.length ? ` OR channel_id IN (${dmIds.join(',')})` : ''}) ORDER BY id DESC LIMIT 50`));
      messages = merge(messages, extra, 50);
    }
    if (pids.length) {
      const extra = queryIssues(`i.project_id IN (${pids.join(',')}) AND (i.assignee_id IN (${ph}) OR i.reporter_id IN (${ph}))`, [], 'i.updated_at DESC', 50);
      issues = merge(issues, extra, 50).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    }
  }
  // Issue comments in projects the user can read (matching text, or written by a matching person).
  const comments = pids.length ? db.all(`SELECT c.id, c.body, c.user_id, c.created_at, i.number, i.title issue_title, p.key project_key, p.name project_name
      FROM issue_comments c JOIN issues i ON i.id = c.issue_id JOIN projects p ON p.id = i.project_id
      WHERE i.project_id IN (${pids.join(',')}) AND (c.body LIKE ?${people.length ? ` OR c.user_id IN (${ph})` : ''}) ORDER BY c.id DESC LIMIT 50`, like)
    .map(c => ({ id: c.id, body: c.body, user_id: c.user_id, created_at: c.created_at, issue_key: `${c.project_key}-${c.number}`, issue_title: c.issue_title, project_name: c.project_name })) : [];
  const ql = q.toLowerCase();
  res.json({
    issues, messages: messages.map(place), comments,
    channels: chans.filter(c => c.type !== 'dm' && (c.name.includes(ql) || (c.topic || '').toLowerCase().includes(ql))).slice(0, 20).map(c => ({ id: c.id, name: c.name, type: c.type, topic: c.topic, archived: !!c.archived })),
    users: users.map(publicUser),
    projects: projects.filter(p => p.name.toLowerCase().includes(ql) || p.key.includes(q.toUpperCase()) || (p.description || '').toLowerCase().includes(ql))
      .map(p => ({ id: p.id, key: p.key, name: p.name, description: p.description || '', visibility: p.visibility, archived: !!p.archived })),
  });
});

// ---------------------------------------------------------------- files
const storage = multer.diskStorage({
  destination: config.uploadDir,
  filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase().slice(0, 10)),
});
const upload = multer({ storage, limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 10 } });

r.post('/files', requirePerm('file.upload'), upload.array('files', 10), h((req, res) => {
  const issueId = req.body?.issue_id ? Number(req.body.issue_id) : null;
  if (issueId) {
    const i = db.get('SELECT i.*, p.visibility, p.lead_id FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ?', issueId);
    const p = i && db.get('SELECT * FROM projects WHERE id = ?', i.project_id);
    if (!p || !projectAccess(req.user, p).write) {
      for (const f of req.files || []) fs.unlink(f.path, () => {});
      fail(403, '이 이슈에 파일을 첨부할 권한이 없습니다.');
    }
  }
  const out = (req.files || []).map(f => {
    // multer gives latin1 names; restore UTF-8 (Korean filenames).
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    const id = db.run('INSERT INTO attachments(user_id, issue_id, stored_name, original_name, mime, size, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
      req.user.id, issueId, f.filename, name, f.mimetype, f.size, now()).id;
    return { id, name, mime: f.mimetype, size: f.size };
  });
  res.status(201).json(out);
}));

r.get('/files/:id', h((req, res) => {
  const a = db.get('SELECT * FROM attachments WHERE id = ?', Number(req.params.id));
  if (!a) fail(404, '파일을 찾을 수 없습니다.');
  let ok = a.user_id === req.user.id;
  if (!ok && a.message_id) {
    const ch = db.get('SELECT c.* FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = ?', a.message_id);
    ok = channelAccess(req.user, ch).read;
  }
  if (!ok) ok = !!db.get('SELECT 1 FROM users WHERE avatar_file_id = ?', a.id); // profile pictures are visible to everyone
  if (!ok && a.issue_id) {
    const p = db.get('SELECT p.* FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ?', a.issue_id);
    ok = projectAccess(req.user, p).read;
  }
  if (!ok) fail(404, '파일을 찾을 수 없습니다.');
  const inline = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain)$/.test(a.mime || '');
  res.setHeader('Content-Type', a.mime || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.original_name)}`);
  res.sendFile(path.join(config.uploadDir, a.stored_name));
}));

r.delete('/files/:id', h((req, res) => {
  const a = db.get('SELECT * FROM attachments WHERE id = ?', Number(req.params.id));
  if (!a) fail(404, '파일을 찾을 수 없습니다.');
  if (a.user_id !== req.user.id && !req.perms.has('message.delete_any')) fail(403, '삭제 권한이 없습니다.');
  db.run('DELETE FROM attachments WHERE id = ?', a.id);
  fs.unlink(path.join(config.uploadDir, a.stored_name), () => {});
  res.json({ ok: true });
}));

export default r;
