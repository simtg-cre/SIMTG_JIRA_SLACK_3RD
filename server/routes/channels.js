import { Router } from 'express';
import { db, now } from '../db.js';
import { h, fail, requirePerm, audit } from '../auth.js';
import { channelAccess, projectAccess } from '../permissions.js';
import {
  serializeMessages, getMessage, broadcastMessage, systemMessage, mentionedUsers,
  getIssueByKey, STATUSES, STATUS_LABEL,
} from '../services.js';
import { joinRoom, leaveRoom, toChannel, toUser, notify } from '../realtime.js';
import { createIssue, updateIssue } from './issues.js';

const r = Router();

function loadChannel(req, id, need = 'read') {
  const ch = db.get('SELECT * FROM channels WHERE id = ?', Number(id));
  if (!ch) fail(404, '채널을 찾을 수 없습니다.');
  const acc = channelAccess(req.user, ch);
  if (!acc.read) fail(404, '채널을 찾을 수 없습니다.');
  if (need === 'write' && !acc.write) fail(403, ch.archived ? '보관된 채널입니다.' : '이 채널에 메시지를 보낼 권한이 없습니다.');
  if (need === 'manage' && !acc.manage) fail(403, '채널 관리 권한이 없습니다.');
  return { ...ch, access: acc };
}

function channelSummary(ch, userId) {
  const m = db.get('SELECT last_read_id, role FROM channel_members WHERE channel_id = ? AND user_id = ?', ch.id, userId);
  const members = db.all('SELECT user_id FROM channel_members WHERE channel_id = ?', ch.id).map(x => x.user_id);
  const last = db.get('SELECT MAX(id) id, MAX(created_at) at FROM messages WHERE channel_id = ? AND parent_id IS NULL AND deleted = 0', ch.id);
  const unread = m ? db.get(`SELECT COUNT(*) c FROM messages WHERE channel_id = ? AND id > ? AND parent_id IS NULL AND deleted = 0
    AND IFNULL(user_id, 0) <> ?`, ch.id, m.last_read_id, userId).c : 0;
  const mentions = m ? db.get(`SELECT COUNT(*) c FROM messages WHERE channel_id = ? AND id > ? AND deleted = 0 AND body LIKE ?`,
    ch.id, m.last_read_id, `%@${db.get('SELECT username FROM users WHERE id = ?', userId).username}%`).c : 0;
  const project = db.get('SELECT id, key, name FROM projects WHERE channel_id = ?', ch.id);
  return {
    id: ch.id, name: ch.name, type: ch.type, topic: ch.topic, slack_scope: ch.slack_id ? ch.slack_scope : null, archived: !!ch.archived, created_by: ch.created_by, created_at: ch.created_at,
    is_member: !!m, my_role: m?.role || null, last_read_id: m?.last_read_id || 0,
    members: ch.type === 'dm' || members.length <= 200 ? members : members.slice(0, 200), member_count: members.length,
    unread, mentions: ch.type === 'dm' ? unread : mentions, last_message_id: last.id, last_message_at: last.at, project,
  };
}

// ---------------------------------------------------------------- channels
r.get('/', (req, res) => {
  const mine = db.all(`SELECT c.* FROM channels c JOIN channel_members m ON m.channel_id = c.id WHERE m.user_id = ?`, req.user.id);
  res.json(mine.map(c => channelSummary(c, req.user.id)));
});

// Browse public channels (and every non-DM channel for channel managers).
r.get('/browse', (req, res) => {
  const rows = db.all(`SELECT * FROM channels WHERE type <> 'dm' ORDER BY archived, name`);
  // Last 7 days as day buckets (oldest first, today last) plus the latest top-level message for the activity view.
  const DAY = 86400000, today0 = new Date(); today0.setHours(0, 0, 0, 0);
  const edges = Array.from({ length: 8 }, (_, i) => new Date(today0.getTime() - (6 - i) * DAY).toISOString());
  edges[7] = new Date(today0.getTime() + DAY).toISOString();
  res.json(rows.filter(c => channelAccess(req.user, c).read).map(c => {
    const s = channelSummary(c, req.user.id);
    const recent = db.all(`SELECT created_at FROM messages WHERE channel_id = ? AND deleted = 0 AND created_at >= ?`, c.id, edges[0]);
    s.activity = edges.slice(0, 7).map((from, i) => recent.filter(m => m.created_at >= from && m.created_at < edges[i + 1]).length);
    const last = db.get(`SELECT user_id, body, meta, created_at FROM messages WHERE channel_id = ? AND parent_id IS NULL AND deleted = 0 ORDER BY id DESC LIMIT 1`, c.id);
    s.last = last ? { user_id: last.user_id, body: String(last.body || '').slice(0, 140), created_at: last.created_at } : null;
    return s;
  }));
});

r.post('/', requirePerm('channel.create'), h(async (req, res) => {
  let { name, type = 'public', topic = '', members = [] } = req.body || {};
  name = String(name || '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!/^[a-z0-9가-힣._-]{2,40}$/.test(name)) fail(400, '채널 이름은 2~40자의 소문자/숫자/한글/-_. 만 사용할 수 있습니다.');
  if (!['public', 'private'].includes(type)) fail(400, '잘못된 채널 유형입니다.');
  if (db.get(`SELECT 1 FROM channels WHERE name = ? AND type <> 'dm'`, name)) fail(409, '이미 존재하는 채널 이름입니다.');
  const t = now();
  const id = db.run('INSERT INTO channels(name, type, topic, created_by, created_at) VALUES(?, ?, ?, ?, ?)', name, type, topic.slice(0, 250), req.user.id, t).id;
  db.run(`INSERT INTO channel_members(channel_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)`, id, req.user.id, t);
  const ids = [...new Set((members || []).map(Number))].filter(x => x && x !== req.user.id);
  for (const uid of ids) {
    if (!db.get('SELECT 1 FROM users WHERE id = ? AND active = 1', uid)) continue;
    db.run('INSERT OR IGNORE INTO channel_members(channel_id, user_id, joined_at) VALUES(?, ?, ?)', id, uid, t);
  }
  for (const uid of [req.user.id, ...ids]) {
    await joinRoom(uid, `channel:${id}`);
    toUser(uid, 'channel:joined', channelSummary(db.get('SELECT * FROM channels WHERE id = ?', id), uid));
  }
  systemMessage(id, `${req.user.display_name}님이 #${name} 채널을 만들었습니다.`);
  audit(req, 'channel.create', name, { type });
  res.status(201).json(channelSummary(db.get('SELECT * FROM channels WHERE id = ?', id), req.user.id));
}));

// Open (or reuse) a DM / group DM with the given users.
r.post('/dm', requirePerm('dm.start'), h(async (req, res) => {
  const ids = [...new Set([req.user.id, ...(req.body?.user_ids || []).map(Number)])].filter(Boolean).sort((a, b) => a - b);
  if (ids.length < 1 || ids.length > 9) fail(400, 'DM은 최대 8명까지 가능합니다.');
  for (const id of ids) if (!db.get('SELECT 1 FROM users WHERE id = ? AND active = 1', id)) fail(400, '사용자를 찾을 수 없습니다.');
  const key = ids.join(':');
  let ch = db.get('SELECT * FROM channels WHERE dm_key = ?', key);
  if (!ch) {
    const t = now();
    const id = db.run(`INSERT INTO channels(name, type, dm_key, created_by, created_at) VALUES(NULL, 'dm', ?, ?, ?)`, key, req.user.id, t).id;
    for (const uid of ids) db.run('INSERT INTO channel_members(channel_id, user_id, joined_at) VALUES(?, ?, ?)', id, uid, t);
    ch = db.get('SELECT * FROM channels WHERE id = ?', id);
    for (const uid of ids) { await joinRoom(uid, `channel:${id}`); toUser(uid, 'channel:joined', channelSummary(ch, uid)); }
  }
  res.json(channelSummary(ch, req.user.id));
}));

r.get('/:id', h((req, res) => {
  const ch = loadChannel(req, req.params.id);
  res.json({
    ...channelSummary(ch, req.user.id), access: ch.access,
    member_roles: db.all('SELECT user_id, role FROM channel_members WHERE channel_id = ?', ch.id),
    pinned: serializeMessages(db.all('SELECT * FROM messages WHERE channel_id = ? AND pinned = 1 AND deleted = 0 ORDER BY id DESC', ch.id)),
  });
}));

r.patch('/:id', h((req, res) => {
  const ch = loadChannel(req, req.params.id, 'manage');
  const { name, topic, archived, type } = req.body || {};
  let newName = null;
  if (name !== undefined) {
    newName = String(name).trim().toLowerCase().replace(/\s+/g, '-');
    if (!/^[a-z0-9가-힣._-]{2,40}$/.test(newName)) fail(400, '잘못된 채널 이름입니다.');
    if (db.get(`SELECT 1 FROM channels WHERE name = ? AND type <> 'dm' AND id <> ?`, newName, ch.id)) fail(409, '이미 존재하는 채널 이름입니다.');
    if (ch.name === 'general') fail(400, '#general 채널은 이름을 변경할 수 없습니다.');
  }
  if (archived && ch.name === 'general') fail(400, '#general 채널은 보관할 수 없습니다.');
  db.run(`UPDATE channels SET name = COALESCE(?, name), topic = COALESCE(?, topic), archived = COALESCE(?, archived), type = COALESCE(?, type) WHERE id = ?`,
    newName, topic?.slice(0, 250) ?? null, archived === undefined ? null : !!archived, ['public', 'private'].includes(type) ? type : null, ch.id);
  if (topic !== undefined && topic !== ch.topic) systemMessage(ch.id, `${req.user.display_name}님이 채널 주제를 변경했습니다: ${topic}`);
  if (archived !== undefined) {
    if (!archived) systemMessage(ch.id, `${req.user.display_name}님이 채널 보관을 해제했습니다.`);
    audit(req, archived ? 'channel.archive' : 'channel.unarchive', ch.name);
  }
  if (archived) { // post before archiving would be blocked; insert directly
    db.run(`INSERT INTO messages(channel_id, user_id, body, kind, created_at) VALUES(?, NULL, ?, 'system', ?)`, ch.id, `${req.user.display_name}님이 채널을 보관했습니다.`, now());
  }
  toChannel(ch.id, 'channel:updated', { id: ch.id });
  res.json(channelSummary(db.get('SELECT * FROM channels WHERE id = ?', ch.id), req.user.id));
}));

r.delete('/:id', requirePerm('channel.manage_all'), h((req, res) => {
  const ch = loadChannel(req, req.params.id, 'manage');
  if (ch.name === 'general') fail(400, '#general 채널은 삭제할 수 없습니다.');
  toChannel(ch.id, 'channel:removed', { id: ch.id });
  db.run('DELETE FROM channels WHERE id = ?', ch.id);
  audit(req, 'channel.delete', ch.name);
  res.json({ ok: true });
}));

r.post('/:id/join', h(async (req, res) => {
  const ch = loadChannel(req, req.params.id);
  if (ch.type === 'dm') fail(400, 'DM에는 참여할 수 없습니다.');
  if (ch.type === 'private' && !ch.access.manage) fail(403, '비공개 채널은 초대를 받아야 참여할 수 있습니다.');
  if (!ch.access.member) {
    db.run('INSERT INTO channel_members(channel_id, user_id, joined_at) VALUES(?, ?, ?)', ch.id, req.user.id, now());
    await joinRoom(req.user.id, `channel:${ch.id}`);
    systemMessage(ch.id, `${req.user.display_name}님이 채널에 참여했습니다.`);
  }
  const s = channelSummary(ch, req.user.id);
  toUser(req.user.id, 'channel:joined', s);
  res.json(s);
}));

r.post('/:id/leave', h(async (req, res) => {
  const ch = loadChannel(req, req.params.id);
  if (ch.name === 'general') fail(400, '#general 채널은 나갈 수 없습니다.');
  db.run('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?', ch.id, req.user.id);
  await leaveRoom(req.user.id, `channel:${ch.id}`);
  if (ch.type !== 'dm') systemMessage(ch.id, `${req.user.display_name}님이 채널을 나갔습니다.`);
  res.json({ ok: true });
}));

r.post('/:id/members', h(async (req, res) => {
  const ch = loadChannel(req, req.params.id);
  if (ch.type === 'dm') fail(400, 'DM에는 멤버를 추가할 수 없습니다.');
  if (!ch.access.member && !ch.access.manage) fail(403, '채널 멤버만 초대할 수 있습니다.');
  const added = [];
  for (const uid of (req.body?.user_ids || []).map(Number)) {
    const u = db.get('SELECT id, display_name FROM users WHERE id = ? AND active = 1', uid);
    if (!u || db.get('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?', ch.id, uid)) continue;
    db.run('INSERT INTO channel_members(channel_id, user_id, joined_at) VALUES(?, ?, ?)', ch.id, uid, now());
    await joinRoom(uid, `channel:${ch.id}`);
    toUser(uid, 'channel:joined', channelSummary(ch, uid));
    notify(uid, { actorId: req.user.id, type: 'channel', title: `${req.user.display_name}님이 #${ch.name} 채널에 초대했습니다`, link: `#/channel/${ch.id}` });
    added.push(u.display_name);
  }
  if (added.length) systemMessage(ch.id, `${req.user.display_name}님이 ${added.join(', ')}님을 초대했습니다.`);
  toChannel(ch.id, 'channel:updated', { id: ch.id });
  res.json({ ok: true, added: added.length });
}));

r.delete('/:id/members/:uid', h(async (req, res) => {
  const ch = loadChannel(req, req.params.id, 'manage');
  const uid = Number(req.params.uid);
  if (ch.name === 'general') fail(400, '#general 채널에서는 멤버를 제거할 수 없습니다.');
  db.run('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?', ch.id, uid);
  await leaveRoom(uid, `channel:${ch.id}`);
  toUser(uid, 'channel:removed', { id: ch.id });
  const u = db.get('SELECT display_name FROM users WHERE id = ?', uid);
  systemMessage(ch.id, `${req.user.display_name}님이 ${u?.display_name || '사용자'}님을 채널에서 내보냈습니다.`);
  res.json({ ok: true });
}));

r.post('/:id/read', h((req, res) => {
  const ch = loadChannel(req, req.params.id);
  const last = Number(req.body?.message_id) || db.get('SELECT MAX(id) id FROM messages WHERE channel_id = ?', ch.id).id || 0;
  db.run('UPDATE channel_members SET last_read_id = MAX(last_read_id, ?) WHERE channel_id = ? AND user_id = ?', last, ch.id, req.user.id);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- messages
r.get('/:id/messages', h((req, res) => {
  const ch = loadChannel(req, req.params.id);
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const before = Number(req.query.before) || 1e15;
  const around = Number(req.query.around) || 0;
  let rows;
  if (around) {
    const older = db.all(`SELECT * FROM messages WHERE channel_id = ? AND (parent_id IS NULL OR meta LIKE '%also_channel%') AND id <= ? ORDER BY id DESC LIMIT ?`, ch.id, around, 25);
    const newer = db.all(`SELECT * FROM messages WHERE channel_id = ? AND (parent_id IS NULL OR meta LIKE '%also_channel%') AND id > ? ORDER BY id LIMIT ?`, ch.id, around, 25);
    rows = [...older.reverse(), ...newer];
  } else {
    rows = db.all(`SELECT * FROM messages WHERE channel_id = ? AND (parent_id IS NULL OR meta LIKE '%also_channel%') AND id < ? ORDER BY id DESC LIMIT ?`, ch.id, before, limit).reverse();
  }
  res.json({ messages: serializeMessages(rows), has_more: rows.length >= (around ? 25 : limit) });
}));

r.get('/:id/messages/:mid/thread', h((req, res) => {
  const ch = loadChannel(req, req.params.id);
  let parent = db.get('SELECT * FROM messages WHERE id = ? AND channel_id = ?', Number(req.params.mid), ch.id);
  if (parent?.parent_id) parent = db.get('SELECT * FROM messages WHERE id = ?', parent.parent_id);
  if (!parent) fail(404, '메시지를 찾을 수 없습니다.');
  const replies = db.all('SELECT * FROM messages WHERE parent_id = ? ORDER BY id', parent.id);
  res.json({ parent: serializeMessages([parent])[0], replies: serializeMessages(replies) });
}));

// Slash commands: the Jira <-> Slack bridge inside the composer.
function slashCommand(req, ch, text, parentId) {
  const [cmd, ...rest] = text.slice(1).split(/\s+/);
  const arg = rest.join(' ').trim();
  const project = db.get('SELECT * FROM projects WHERE channel_id = ?', ch.id);
  const reply = (msg) => ({ ephemeral: msg });
  switch (cmd.toLowerCase()) {
    case 'issue':
    case '이슈': {
      if (!arg) return reply('사용법: /issue [프로젝트키:] 제목  예) /issue 로그인 버튼 오류  또는 /issue WEB: 로그인 버튼 오류');
      let target = project, title = arg;
      const m = arg.match(/^([A-Za-z][A-Za-z0-9]{1,9}):\s*(.+)$/);
      if (m) { target = db.get('SELECT * FROM projects WHERE key = ?', m[1].toUpperCase()); title = m[2]; }
      if (!target) return reply('이 채널은 프로젝트와 연결되어 있지 않습니다. "/issue 프로젝트키: 제목" 형식으로 입력하세요.');
      const type = /버그|bug|오류|에러|error/i.test(title) ? 'bug' : 'task';
      const issue = createIssue(req.user, req.perms, { project_id: target.id, title, type });
      if (target.channel_id !== ch.id) systemMessage(ch.id, `${req.user.display_name}님이 이슈 ${issue.key}을(를) 만들었습니다: ${issue.title}`, { type: 'issue_event', event: 'created', issue_id: issue.id, issue_key: issue.key }, parentId);
      return { done: true };
    }
    case 'status':
    case '상태': {
      const [key, st] = arg.split(/\s+/);
      const map = { todo: 'todo', 할일: 'todo', progress: 'in_progress', in_progress: 'in_progress', 진행: 'in_progress', review: 'review', 검토: 'review', done: 'done', drop: 'drop', 드롭: 'drop', 완료: 'done' };
      const status = map[(st || '').toLowerCase()];
      if (!key || !status) return reply(`사용법: /status 이슈키 상태  (상태: ${STATUSES.join(', ')} / 할일, 진행, 검토, 완료, 드롭)`);
      return { patch: { key, changes: { status } } };
    }
    case 'assign':
    case '담당': {
      const [key, who] = arg.split(/\s+/);
      const u = who && db.get('SELECT id FROM users WHERE username = ? AND active = 1', who.replace(/^@/, ''));
      if (!key || !u) return reply('사용법: /assign 이슈키 @아이디');
      return { patch: { key, changes: { assignee_id: u.id } } };
    }
    case 'my':
    case '내이슈': {
      const rows = db.all(`SELECT i.number, i.title, i.status, p.key FROM issues i JOIN projects p ON p.id = i.project_id
        WHERE i.assignee_id = ? AND i.status NOT IN ('done','drop') ORDER BY i.updated_at DESC LIMIT 10`, req.user.id);
      return reply(rows.length ? '내 미완료 이슈:\n' + rows.map(x => `• ${x.key}-${x.number} [${STATUS_LABEL[x.status]}] ${x.title}`).join('\n') : '할당된 미완료 이슈가 없습니다. 🎉');
    }
    case 'help':
    case '도움말':
      return reply('사용 가능한 명령어:\n/issue [키:] 제목 — 이슈 생성\n/status 키 상태 — 상태 변경\n/assign 키 @아이디 — 담당자 지정\n/my — 내 미완료 이슈\n/topic 내용 — 채널 주제 변경');
    case 'topic':
    case '주제': {
      if (!ch.access.manage && !ch.access.member) return reply('권한이 없습니다.');
      db.run('UPDATE channels SET topic = ? WHERE id = ?', arg.slice(0, 250), ch.id);
      systemMessage(ch.id, `${req.user.display_name}님이 채널 주제를 변경했습니다: ${arg}`);
      toChannel(ch.id, 'channel:updated', { id: ch.id });
      return { done: true };
    }
    default:
      return reply(`알 수 없는 명령어입니다: /${cmd}  (/help 로 목록 보기)`);
  }
}

r.post('/:id/messages', h(async (req, res) => {
  const ch = loadChannel(req, req.params.id, 'write');
  let { body = '', parent_id = null, file_ids = [], also_channel = false } = req.body || {};
  body = String(body).replace(/\s+$/, '');
  if (body.length > 8000) fail(400, '메시지가 너무 깁니다.');
  if (parent_id) {
    const p = db.get('SELECT id, parent_id FROM messages WHERE id = ? AND channel_id = ?', Number(parent_id), ch.id);
    if (!p) fail(404, '원본 메시지를 찾을 수 없습니다.');
    parent_id = p.parent_id || p.id;
  }
  if (body.startsWith('/') && !file_ids.length) {
    const out = slashCommand(req, ch, body, parent_id);
    if (out.patch) {
      const issue = getIssueByKey(out.patch.key);
      if (!issue) return res.json({ ephemeral: `이슈 ${out.patch.key}을(를) 찾을 수 없습니다.` });
      const updated = updateIssue(req, issue.id, out.patch.changes);
      return res.json({ ephemeral: `${updated.key} 업데이트 완료` });
    }
    return res.json(out);
  }
  if (!body.trim() && !file_ids.length) fail(400, '내용을 입력하세요.');
  const t = now();
  const id = db.run('INSERT INTO messages(channel_id, user_id, parent_id, body, meta, created_at) VALUES(?, ?, ?, ?, ?, ?)',
    ch.id, req.user.id, parent_id, body, parent_id && also_channel ? { also_channel: true } : null, t).id;
  if (file_ids.length) {
    if (!req.perms.has('file.upload')) fail(403, '파일 업로드 권한이 없습니다.');
    for (const fid of file_ids.slice(0, 10)) {
      db.run('UPDATE attachments SET message_id = ? WHERE id = ? AND user_id = ? AND message_id IS NULL AND issue_id IS NULL', id, Number(fid), req.user.id);
    }
  }
  if (!ch.access.member && ch.type === 'public') { // posting into a public channel auto-joins
    db.run('INSERT OR IGNORE INTO channel_members(channel_id, user_id, joined_at) VALUES(?, ?, ?)', ch.id, req.user.id, t);
    await joinRoom(req.user.id, `channel:${ch.id}`);
  }
  db.run('UPDATE channel_members SET last_read_id = MAX(last_read_id, ?) WHERE channel_id = ? AND user_id = ?', id, ch.id, req.user.id);
  const msg = broadcastMessage(id);

  // Notifications: mentions, DMs, thread participants.
  const where = ch.type === 'dm' ? 'DM' : `#${ch.name}`;
  const link = `#/channel/${ch.id}/${parent_id || id}`;
  const notified = new Set([req.user.id]);
  const members = new Set(db.all('SELECT user_id FROM channel_members WHERE channel_id = ?', ch.id).map(x => x.user_id));
  for (const u of mentionedUsers(body)) {
    if (notified.has(u.id) || (ch.type !== 'public' && !members.has(u.id))) continue;
    notified.add(u.id);
    notify(u.id, { actorId: req.user.id, type: 'mention', title: `${req.user.display_name}님이 ${where}에서 회원님을 언급했습니다`, body, link });
  }
  if (/(^|\s)@(channel|here|everyone|전체)\b/.test(body) && ch.type !== 'dm') {
    for (const uid of members) if (!notified.has(uid)) { notified.add(uid); notify(uid, { actorId: req.user.id, type: 'mention', title: `${req.user.display_name}님의 ${where} 전체 알림`, body, link }); }
  }
  if (ch.type === 'dm') {
    for (const uid of members) if (!notified.has(uid)) notify(uid, { actorId: req.user.id, type: 'dm', title: `${req.user.display_name}님의 메시지`, body: body || '파일을 보냈습니다.', link });
  } else if (parent_id) {
    const participants = db.all('SELECT DISTINCT user_id FROM messages WHERE (id = ? OR parent_id = ?) AND user_id IS NOT NULL', parent_id, parent_id);
    for (const p of participants) if (!notified.has(p.user_id)) { notified.add(p.user_id); notify(p.user_id, { actorId: req.user.id, type: 'thread', title: `${req.user.display_name}님이 ${where} 스레드에 답글을 남겼습니다`, body, link }); }
  }
  // Unread badge refresh for everyone else in the channel.
  for (const uid of members) if (uid !== req.user.id) toUser(uid, 'channel:activity', { channel_id: ch.id, message_id: id, thread: !!parent_id });
  res.status(201).json(msg);
}));

function loadMessage(req, ch) {
  const m = db.get('SELECT * FROM messages WHERE id = ? AND channel_id = ?', Number(req.params.mid), ch.id);
  if (!m || m.deleted) fail(404, '메시지를 찾을 수 없습니다.');
  return m;
}

r.patch('/:id/messages/:mid', h((req, res) => {
  const ch = loadChannel(req, req.params.id);
  const m = loadMessage(req, ch);
  const { body, pinned } = req.body || {};
  if (body !== undefined) {
    if (m.user_id !== req.user.id) fail(403, '본인 메시지만 수정할 수 있습니다.');
    if (!String(body).trim()) fail(400, '내용을 입력하세요.');
    db.run('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?', String(body).slice(0, 8000), now(), m.id);
  }
  if (pinned !== undefined) {
    if (!ch.access.write && !req.perms.has('message.delete_any')) fail(403, '권한이 없습니다.');
    db.run('UPDATE messages SET pinned = ? WHERE id = ?', !!pinned, m.id);
    if (pinned) systemMessage(ch.id, `${req.user.display_name}님이 메시지를 고정했습니다.`);
    toChannel(ch.id, 'channel:updated', { id: ch.id });
  }
  res.json(broadcastMessage(m.id, 'message:updated'));
}));

r.delete('/:id/messages/:mid', h((req, res) => {
  const ch = loadChannel(req, req.params.id);
  const m = loadMessage(req, ch);
  if (m.user_id !== req.user.id && !req.perms.has('message.delete_any') && !ch.access.manage) fail(403, '삭제 권한이 없습니다.');
  db.run(`UPDATE messages SET deleted = 1, body = '', pinned = 0 WHERE id = ?`, m.id);
  db.run('DELETE FROM reactions WHERE message_id = ?', m.id);
  if (m.user_id !== req.user.id) audit(req, 'message.delete_other', `#${ch.name || 'dm'}`, { message_id: m.id });
  res.json(broadcastMessage(m.id, 'message:updated'));
}));

r.post('/:id/messages/:mid/reactions', h((req, res) => {
  const ch = loadChannel(req, req.params.id);
  const m = loadMessage(req, ch);
  const emoji = String(req.body?.emoji || '').slice(0, 16);
  if (!emoji) fail(400, '이모지를 선택하세요.');
  const exists = db.get('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', m.id, req.user.id, emoji);
  if (exists) db.run('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', m.id, req.user.id, emoji);
  else db.run('INSERT INTO reactions(message_id, user_id, emoji) VALUES(?, ?, ?)', m.id, req.user.id, emoji);
  res.json(broadcastMessage(m.id, 'message:updated'));
}));

// "Create issue from message" (Slack -> Jira).
r.post('/:id/messages/:mid/issue', h((req, res) => {
  const ch = loadChannel(req, req.params.id);
  const m = loadMessage(req, ch);
  const data = { ...req.body, source_message_id: m.id };
  if (!data.description) {
    const author = m.user_id ? db.get('SELECT display_name FROM users WHERE id = ?', m.user_id)?.display_name : '시스템';
    data.description = `> ${m.body.split('\n').join('\n> ')}\n\n— ${author}, ${ch.type === 'dm' ? 'DM' : '#' + ch.name}`;
  }
  const issue = createIssue(req.user, req.perms, data);
  systemMessage(ch.id, `${req.user.display_name}님이 이 메시지로 이슈 ${issue.key}을(를) 만들었습니다: ${issue.title}`,
    { type: 'issue_event', event: 'created', issue_id: issue.id, issue_key: issue.key }, m.parent_id || m.id);
  res.status(201).json(issue);
}));

export default r;
