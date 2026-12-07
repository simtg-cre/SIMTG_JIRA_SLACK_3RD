import { Router } from 'express';
import { db, now } from '../db.js';
import { h, fail, audit } from '../auth.js';
import { projectAccess, channelAccess } from '../permissions.js';
import {
  STATUSES, TYPES, PRIORITIES, STATUS_LABEL, PRIORITY_LABEL, TYPE_LABEL,
  getIssue, getIssueByKey, queryIssues, announceIssue, notifyIssueFollowers, mentionedUsers, systemMessage, getMessage, broadcastMessage,
} from '../services.js';
import { toProject, notify } from '../realtime.js';
import { loadProject } from './projects.js';

const r = Router();

function needPerm(req, perm) { if (!req.perms.has(perm)) fail(403, '이 작업을 수행할 권한이 없습니다.'); }

export function loadIssue(req, idOrKey, need = 'read') {
  const issue = /^\d+$/.test(String(idOrKey)) ? getIssue(idOrKey) : getIssueByKey(idOrKey);
  if (!issue) fail(404, '이슈를 찾을 수 없습니다.');
  const p = db.get('SELECT * FROM projects WHERE id = ?', issue.project_id);
  const acc = projectAccess(req.user, p);
  if (!acc.read) fail(404, '이슈를 찾을 수 없습니다.');
  if (need === 'write' && !acc.write) fail(403, '이 프로젝트에 쓰기 권한이 없습니다.');
  issue.access = acc;
  return issue;
}

function readableProjectIds(user) {
  return db.all('SELECT * FROM projects').filter(p => projectAccess(user, p).read).map(p => p.id);
}

const cleanLabels = (l) => (Array.isArray(l) ? l : String(l || '').split(','))
  .map(s => s.trim().replace(/,/g, '')).filter(Boolean).slice(0, 10).join(',');

function emitIssue(issue, event = 'issue:updated') {
  toProject(issue.project_id, event, getIssue(issue.id) || issue);
}

function notifyMentions(text, issue, actor) {
  const p = db.get('SELECT * FROM projects WHERE id = ?', issue.project_id);
  for (const u of mentionedUsers(text)) {
    const full = db.get('SELECT * FROM users WHERE id = ?', u.id);
    if (projectAccess(full, p).read) {
      notify(u.id, { actorId: actor.id, type: 'mention', title: `${actor.display_name}님이 ${issue.key}에서 회원님을 언급했습니다`, body: text, link: `#/issue/${issue.key}` });
    }
  }
}

// Create an issue (also used by chat slash command / "create issue from message").
export function createIssue(user, perms, data) {
  if (!perms.has('issue.create')) fail(403, '이슈 생성 권한이 없습니다.');
  const p = db.get('SELECT * FROM projects WHERE id = ?', Number(data.project_id));
  if (!p) fail(404, '프로젝트를 찾을 수 없습니다.');
  const acc = projectAccess(user, p);
  if (!acc.write) fail(403, '이 프로젝트에 쓰기 권한이 없습니다.');
  if (p.archived) fail(400, '보관된 프로젝트입니다.');
  const title = String(data.title || '').trim();
  if (!title) fail(400, '제목을 입력하세요.');
  const type = TYPES.includes(data.type) ? data.type : 'task';
  const status = STATUSES.includes(data.status) ? data.status : 'todo';
  const priority = PRIORITIES.includes(data.priority) ? data.priority : 'medium';
  const assignee = data.assignee_id ? db.get('SELECT id FROM users WHERE id = ? AND active = 1', data.assignee_id)?.id ?? null : null;
  const parent = data.parent_id ? db.get('SELECT id FROM issues WHERE id = ? AND project_id = ?', data.parent_id, p.id)?.id ?? null : null;
  const sprint = data.sprint_id ? db.get(`SELECT id FROM sprints WHERE id = ? AND project_id = ? AND state <> 'closed'`, data.sprint_id, p.id)?.id ?? null : null;
  const t = now();
  const id = db.tx(() => {
    db.run('UPDATE projects SET issue_seq = issue_seq + 1 WHERE id = ?', p.id);
    const num = db.get('SELECT issue_seq FROM projects WHERE id = ?', p.id).issue_seq;
    const maxOrder = db.get('SELECT MAX(sort_order) m FROM issues WHERE project_id = ? AND status = ?', p.id, status).m || 0;
    return db.run(`INSERT INTO issues(project_id, number, type, title, description, status, priority, assignee_id, reporter_id, parent_id,
      sprint_id, labels, story_points, due_date, sort_order, source_message_id, created_at, updated_at, resolved_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id, num, type, title.slice(0, 255), String(data.description || ''), status, priority, assignee, user.id, parent,
      sprint, cleanLabels(data.labels), data.story_points === '' || data.story_points == null ? null : Number(data.story_points) || 0,
      data.due_date || null, maxOrder + 1000, data.source_message_id || null, t, t, status === 'done' ? t : null).id;
  });
  db.run('INSERT OR IGNORE INTO issue_watchers(issue_id, user_id) VALUES(?, ?)', id, user.id);
  const issue = getIssue(id);
  announceIssue(issue, 'created', user);
  if (assignee) notify(assignee, { actorId: user.id, type: 'assign', title: `${user.display_name}님이 ${issue.key}을(를) 회원님에게 할당했습니다`, body: issue.title, link: `#/issue/${issue.key}` });
  notifyMentions(issue.description, issue, user);
  emitIssue(issue, 'issue:created');
  return issue;
}

// ---------------------------------------------------------------- list / search
r.get('/', h((req, res) => {
  const q = req.query;
  const where = [];
  const params = [];
  const readable = readableProjectIds(req.user);
  if (!readable.length) return res.json([]);
  where.push(`i.project_id IN (${readable.join(',')})`);
  if (q.project_id) { where.push('i.project_id = ?'); params.push(Number(q.project_id)); }
  if (q.assignee === 'me') { where.push('i.assignee_id = ?'); params.push(req.user.id); }
  else if (q.assignee === 'none') where.push('i.assignee_id IS NULL');
  else if (q.assignee) { where.push('i.assignee_id = ?'); params.push(Number(q.assignee)); }
  if (q.reporter === 'me') { where.push('i.reporter_id = ?'); params.push(req.user.id); }
  if (q.status === 'open') where.push(`i.status NOT IN ('done','drop')`);
  else if (q.status) { const s = String(q.status).split(',').filter(x => STATUSES.includes(x)); if (s.length) where.push(`i.status IN (${s.map(x => `'${x}'`).join(',')})`); }
  if (q.type && TYPES.includes(q.type)) { where.push('i.type = ?'); params.push(q.type); }
  if (q.priority && PRIORITIES.includes(q.priority)) { where.push('i.priority = ?'); params.push(q.priority); }
  if (q.sprint_id === 'backlog') where.push('i.sprint_id IS NULL');
  else if (q.sprint_id === 'active') where.push(`i.sprint_id IN (SELECT id FROM sprints WHERE state = 'active')`);
  else if (q.sprint_id) { where.push('i.sprint_id = ?'); params.push(Number(q.sprint_id)); }
  if (q.label) { where.push(`(',' || i.labels || ',') LIKE ?`); params.push(`%,${q.label},%`); }
  if (q.parent_id) { where.push('i.parent_id = ?'); params.push(Number(q.parent_id)); }
  if (q.q) {
    const m = String(q.q).trim().toUpperCase().match(/^([A-Z][A-Z0-9]{1,9})-(\d+)$/);
    if (m) { where.push('p.key = ? AND i.number = ?'); params.push(m[1], Number(m[2])); }
    else { where.push('(i.title LIKE ? OR i.description LIKE ? OR i.labels LIKE ?)'); const like = `%${q.q}%`; params.push(like, like, like); }
  }
  const order = q.sort === 'updated' ? 'i.updated_at DESC' : q.sort === 'created' ? 'i.created_at DESC'
    : q.sort === 'priority' ? `CASE i.priority WHEN 'highest' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, i.updated_at DESC`
    : q.sort === 'due' ? `i.due_date IS NULL, i.due_date` : 'i.sort_order, i.id';
  res.json(queryIssues(where.join(' AND '), params, order, Math.min(Number(q.limit) || 500, 2000)));
}));

r.get('/key/:key', h((req, res) => res.json(loadIssue(req, req.params.key))));

r.get('/:id', h((req, res) => {
  const issue = loadIssue(req, req.params.id);
  res.json({
    ...issue,
    reactions: issueReactions(issue.id, 0),
    comments: db.all('SELECT * FROM issue_comments WHERE issue_id = ? ORDER BY id', issue.id).map(c => ({ ...c, reactions: issueReactions(issue.id, c.id) })),
    activity: db.all('SELECT * FROM issue_activity WHERE issue_id = ? ORDER BY id DESC LIMIT 100', issue.id),
    watchers: db.all('SELECT user_id FROM issue_watchers WHERE issue_id = ?', issue.id).map(w => w.user_id),
    attachments: db.all('SELECT id, original_name AS name, mime, size, user_id, created_at FROM attachments WHERE issue_id = ?', issue.id),
    children: queryIssues('i.parent_id = ?', [issue.id], 'i.id'),
    parent: issue.parent_id ? getIssue(issue.parent_id) : null,
    source_message: issue.source_message_id ? getMessage(issue.source_message_id) : null,
    source_channel: issue.source_message_id ? db.get('SELECT c.id, c.name, c.type FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = ?', issue.source_message_id) : null,
  });
}));

r.post('/', h((req, res) => {
  const issue = createIssue(req.user, req.perms, req.body || {});
  res.status(201).json(issue);
}));

// ---------------------------------------------------------------- update
const FIELDS = ['title', 'description', 'status', 'priority', 'type', 'assignee_id', 'labels', 'due_date', 'story_points', 'parent_id', 'sprint_id', 'sort_order'];

r.patch('/:id', h((req, res) => res.json(updateIssue(req, req.params.id, req.body || {}))));

// ctx = { user, perms } (an express req works). Shared with chat slash commands.
export function updateIssue(ctx, idOrKey, body) {
  const req = ctx;
  needPerm(req, 'issue.edit');
  const issue = loadIssue(req, idOrKey, 'write');
  const changes = {};
  for (const f of FIELDS) if (body[f] !== undefined) changes[f] = body[f];
  if (changes.status !== undefined && !STATUSES.includes(changes.status)) fail(400, '잘못된 상태입니다.');
  if (changes.priority !== undefined && !PRIORITIES.includes(changes.priority)) fail(400, '잘못된 우선순위입니다.');
  if (changes.type !== undefined && !TYPES.includes(changes.type)) fail(400, '잘못된 유형입니다.');
  if (changes.title !== undefined && !String(changes.title).trim()) fail(400, '제목을 입력하세요.');
  if (changes.labels !== undefined) changes.labels = cleanLabels(changes.labels);
  if (changes.assignee_id) { if (!db.get('SELECT 1 FROM users WHERE id = ? AND active = 1', changes.assignee_id)) fail(400, '담당자를 찾을 수 없습니다.'); }
  if (changes.parent_id) {
    if (Number(changes.parent_id) === issue.id) fail(400, '자기 자신을 상위 이슈로 지정할 수 없습니다.');
    if (!db.get('SELECT 1 FROM issues WHERE id = ? AND project_id = ?', changes.parent_id, issue.project_id)) fail(400, '상위 이슈를 찾을 수 없습니다.');
  }
  if (changes.sprint_id) { if (!db.get(`SELECT 1 FROM sprints WHERE id = ? AND project_id = ? AND state <> 'closed'`, changes.sprint_id, issue.project_id)) fail(400, '스프린트를 찾을 수 없습니다.'); }
  if (changes.story_points !== undefined) changes.story_points = changes.story_points === '' || changes.story_points === null ? null : Number(changes.story_points) || 0;
  for (const k of ['assignee_id', 'parent_id', 'sprint_id', 'due_date']) if (changes[k] === '' || changes[k] === 0) changes[k] = null;

  const t = now();
  const sets = [];
  const vals = [];
  const logged = [];
  for (const [k, v] of Object.entries(changes)) {
    const old = k === 'labels' ? issue.labels.join(',') : issue[k];
    if (String(old ?? '') === String(v ?? '')) continue;
    sets.push(`${k} = ?`); vals.push(v);
    if (k !== 'sort_order') logged.push([k, old, v]);
  }
  if (!sets.length) return issue;
  if (changes.status !== undefined && changes.status !== issue.status) {
    sets.push('resolved_at = ?'); vals.push(changes.status === 'done' ? t : null);
  }
  sets.push('updated_at = ?'); vals.push(t);
  db.run(`UPDATE issues SET ${sets.join(', ')} WHERE id = ?`, ...vals, issue.id);
  for (const [f, o, n] of logged) {
    db.run('INSERT INTO issue_activity(issue_id, user_id, field, old_value, new_value, created_at) VALUES(?, ?, ?, ?, ?, ?)',
      issue.id, req.user.id, f, o == null ? null : String(o).slice(0, 500), n == null ? null : String(n).slice(0, 500), t);
  }
  const updated = getIssue(issue.id);
  const fieldNames = logged.map(l => l[0]);
  if (fieldNames.includes('status')) {
    announceIssue(updated, 'status', req.user, { from: issue.status, to: updated.status });
    notifyIssueFollowers(updated, req.user.id, { type: 'issue', title: `${updated.key} 상태: ${STATUS_LABEL[updated.status]}`, body: updated.title });
  }
  if (fieldNames.includes('assignee_id') && updated.assignee_id) {
    announceIssue(updated, 'assigned', req.user);
    notify(updated.assignee_id, { actorId: req.user.id, type: 'assign', title: `${req.user.display_name}님이 ${updated.key}을(를) 회원님에게 할당했습니다`, body: updated.title, link: `#/issue/${updated.key}` });
  }
  if (fieldNames.includes('priority') && ['highest', 'high'].includes(updated.priority)) {
    notifyIssueFollowers(updated, req.user.id, { type: 'issue', title: `${updated.key} 우선순위: ${PRIORITY_LABEL[updated.priority]}`, body: updated.title });
  }
  if (fieldNames.includes('description')) notifyMentions(updated.description, updated, req.user);
  emitIssue(updated);
  return updated;
}

r.delete('/:id', h((req, res) => {
  needPerm(req, 'issue.delete');
  const issue = loadIssue(req, req.params.id, 'write');
  db.run('DELETE FROM issues WHERE id = ?', issue.id);
  audit(req, 'issue.delete', issue.key, issue.title);
  announceIssue(issue, 'deleted', req.user);
  toProject(issue.project_id, 'issue:deleted', { id: issue.id, project_id: issue.project_id });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- emoji reactions (issue body or a comment)
function issueReactions(issueId, commentId) {
  const rx = {};
  for (const r of db.all('SELECT emoji, user_id FROM issue_reactions WHERE issue_id = ? AND comment_id = ? ORDER BY rowid', issueId, commentId)) (rx[r.emoji] ||= []).push(r.user_id);
  return Object.entries(rx).map(([emoji, users]) => ({ emoji, users }));
}
r.post('/:id/reactions', h((req, res) => {
  const issue = loadIssue(req, req.params.id);
  const emoji = String(req.body?.emoji || '').slice(0, 16);
  if (!emoji) fail(400, '이모지를 선택하세요.');
  const cid = Number(req.body?.comment_id) || 0;
  if (cid && !db.get('SELECT 1 FROM issue_comments WHERE id = ? AND issue_id = ?', cid, issue.id)) fail(404, '댓글을 찾을 수 없습니다.');
  const key = [issue.id, cid, req.user.id, emoji];
  if (db.get('SELECT 1 FROM issue_reactions WHERE issue_id = ? AND comment_id = ? AND user_id = ? AND emoji = ?', ...key)) db.run('DELETE FROM issue_reactions WHERE issue_id = ? AND comment_id = ? AND user_id = ? AND emoji = ?', ...key);
  else db.run('INSERT INTO issue_reactions(issue_id, comment_id, user_id, emoji) VALUES(?, ?, ?, ?)', ...key);
  const reactions = issueReactions(issue.id, cid);
  toProject(issue.project_id, 'issue:reaction', { issue_id: issue.id, comment_id: cid, reactions, by: req.user.id });
  res.json({ comment_id: cid, reactions });
}));

// ---------------------------------------------------------------- comments
r.post('/:id/comments', h((req, res) => {
  needPerm(req, 'comment.create');
  const issue = loadIssue(req, req.params.id);
  const body = String(req.body?.body || '').trim();
  if (!body) fail(400, '내용을 입력하세요.');
  const id = db.run('INSERT INTO issue_comments(issue_id, user_id, body, created_at) VALUES(?, ?, ?, ?)', issue.id, req.user.id, body, now()).id;
  db.run('UPDATE issues SET updated_at = ? WHERE id = ?', now(), issue.id);
  db.run('INSERT OR IGNORE INTO issue_watchers(issue_id, user_id) VALUES(?, ?)', issue.id, req.user.id);
  notifyIssueFollowers(issue, req.user.id, { type: 'comment', title: `${req.user.display_name}님이 ${issue.key}에 댓글을 남겼습니다`, body });
  notifyMentions(body, issue, req.user);
  const c = db.get('SELECT * FROM issue_comments WHERE id = ?', id);
  toProject(issue.project_id, 'issue:comment', { issue_id: issue.id, comment: c });
  emitIssue(issue);
  res.status(201).json(c);
}));

r.patch('/:id/comments/:cid', h((req, res) => {
  const issue = loadIssue(req, req.params.id);
  const c = db.get('SELECT * FROM issue_comments WHERE id = ? AND issue_id = ?', Number(req.params.cid), issue.id);
  if (!c) fail(404, '댓글을 찾을 수 없습니다.');
  if (c.user_id !== req.user.id) fail(403, '본인 댓글만 수정할 수 있습니다.');
  db.run('UPDATE issue_comments SET body = ?, edited_at = ? WHERE id = ?', String(req.body?.body || '').trim() || c.body, now(), c.id);
  const nc = db.get('SELECT * FROM issue_comments WHERE id = ?', c.id);
  toProject(issue.project_id, 'issue:comment', { issue_id: issue.id, comment: nc });
  res.json(nc);
}));

r.delete('/:id/comments/:cid', h((req, res) => {
  const issue = loadIssue(req, req.params.id);
  const c = db.get('SELECT * FROM issue_comments WHERE id = ? AND issue_id = ?', Number(req.params.cid), issue.id);
  if (!c) fail(404, '댓글을 찾을 수 없습니다.');
  if (c.user_id !== req.user.id && !issue.access.manage) fail(403, '삭제 권한이 없습니다.');
  db.run('DELETE FROM issue_comments WHERE id = ?', c.id);
  db.run('DELETE FROM issue_reactions WHERE issue_id = ? AND comment_id = ?', issue.id, c.id);
  toProject(issue.project_id, 'issue:comment', { issue_id: issue.id, deleted: c.id });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- watch / share
r.post('/:id/watch', h((req, res) => {
  const issue = loadIssue(req, req.params.id);
  const on = req.body?.watch !== false;
  if (on) db.run('INSERT OR IGNORE INTO issue_watchers(issue_id, user_id) VALUES(?, ?)', issue.id, req.user.id);
  else db.run('DELETE FROM issue_watchers WHERE issue_id = ? AND user_id = ?', issue.id, req.user.id);
  res.json({ watching: on });
}));

// Share an issue card into a chat channel (Jira -> Slack).
r.post('/:id/share', h((req, res) => {
  const issue = loadIssue(req, req.params.id);
  const ch = db.get('SELECT * FROM channels WHERE id = ?', Number(req.body?.channel_id));
  if (!ch || !channelAccess(req.user, ch).write) fail(403, '이 채널에 메시지를 보낼 수 없습니다.');
  const note = String(req.body?.note || '').trim();
  const mid = db.run(`INSERT INTO messages(channel_id, user_id, body, kind, meta, created_at) VALUES(?, ?, ?, 'user', ?, ?)`,
    ch.id, req.user.id, note || `${issue.key} 공유`, { type: 'issue_share', issue_id: issue.id, issue_key: issue.key }, now()).id;
  broadcastMessage(mid);
  res.json({ ok: true, message_id: mid });
}));

export const ISSUE_META = { STATUSES, STATUS_LABEL, TYPES, TYPE_LABEL, PRIORITIES, PRIORITY_LABEL };
export default r;
