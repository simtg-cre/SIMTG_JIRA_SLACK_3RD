// Shared domain helpers: serialisation, system messages, Jira <-> Slack integration glue.
import { db, now } from './db.js';
import { toChannel, notify } from './realtime.js';

export const STATUSES = ['todo', 'in_progress', 'review', 'done', 'drop'];
export const STATUS_LABEL = { todo: '할 일', in_progress: '진행 중', review: '검토 중', done: '완료', drop: 'DROP' };
export const TYPES = ['epic', 'story', 'task', 'bug', 'subtask'];
export const TYPE_LABEL = { epic: '에픽', story: '스토리', task: '작업', bug: '버그', subtask: '하위 작업' };
export const PRIORITIES = ['highest', 'high', 'medium', 'low', 'lowest'];
export const PRIORITY_LABEL = { highest: '긴급', high: '높음', medium: '보통', low: '낮음', lowest: '매우 낮음' };

// ---------------------------------------------------------------- issues
const ISSUE_SELECT = `SELECT i.*, p.key AS project_key, p.name AS project_name,
  (SELECT COUNT(*) FROM issue_comments c WHERE c.issue_id = i.id) AS comment_count,
  (SELECT COUNT(*) FROM issues s WHERE s.parent_id = i.id) AS child_count,
  (SELECT COUNT(*) FROM issues s WHERE s.parent_id = i.id AND s.status = 'done') AS child_done
  FROM issues i JOIN projects p ON p.id = i.project_id`;

export function serializeIssue(i) {
  if (!i) return null;
  return {
    ...i, key: `${i.project_key}-${i.number}`,
    labels: i.labels ? i.labels.split(',').filter(Boolean) : [],
  };
}
export function getIssue(id) {
  return serializeIssue(db.get(`${ISSUE_SELECT} WHERE i.id = ?`, Number(id)));
}
export function getIssueByKey(key) {
  const m = String(key).toUpperCase().match(/^([A-Z][A-Z0-9]{1,9})-(\d+)$/);
  if (!m) return null;
  return serializeIssue(db.get(`${ISSUE_SELECT} WHERE p.key = ? AND i.number = ?`, m[1], Number(m[2])));
}
export function queryIssues(where, params, order = 'i.sort_order, i.id', limit = 500) {
  return db.all(`${ISSUE_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ${Number(limit)}`, ...params).map(serializeIssue);
}

// ---------------------------------------------------------------- messages
export function serializeMessages(rows) {
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const ph = ids.map(() => '?').join(',');
  const reactions = db.all(`SELECT message_id, emoji, user_id FROM reactions WHERE message_id IN (${ph}) ORDER BY rowid`, ...ids);
  const replies = db.all(`SELECT parent_id, COUNT(*) c, MAX(created_at) last, GROUP_CONCAT(DISTINCT user_id) users
    FROM messages WHERE parent_id IN (${ph}) AND deleted = 0 GROUP BY parent_id`, ...ids);
  const files = db.all(`SELECT id, message_id, original_name, mime, size FROM attachments WHERE message_id IN (${ph})`, ...ids);
  // Replies imported from Slack have no TeamHub author: collect their Slack name / avatar for the thread link.
  const slackRepliers = new Map();
  for (const x of db.all(`SELECT parent_id, meta FROM messages WHERE parent_id IN (${ph}) AND user_id IS NULL AND slack_ts IS NOT NULL AND deleted = 0 ORDER BY id`, ...ids)) {
    const s = x.meta ? JSON.parse(x.meta).slack : null;
    if (!s) continue;
    const list = slackRepliers.get(x.parent_id) || [];
    if (list.length < 5 && !list.some(p => p.user === s.user)) list.push({ user: s.user, name: s.name, avatar: s.avatar });
    slackRepliers.set(x.parent_id, list);
  }
  return rows.map(m => {
    const rx = {};
    for (const r of reactions) if (r.message_id === m.id) (rx[r.emoji] ||= []).push(r.user_id);
    const rep = replies.find(r => r.parent_id === m.id);
    return {
      id: m.id, channel_id: m.channel_id, user_id: m.user_id, parent_id: m.parent_id,
      body: m.deleted ? '' : m.body, kind: m.kind, meta: m.meta ? JSON.parse(m.meta) : null,
      edited_at: m.edited_at, deleted: !!m.deleted, pinned: !!m.pinned, created_at: m.created_at,
      reactions: Object.entries(rx).map(([emoji, users]) => ({ emoji, users })),
      reply_count: rep?.c || 0, last_reply_at: rep?.last || null,
      reply_users: rep?.users ? rep.users.split(',').map(Number).filter(Boolean).slice(0, 5) : [],
      reply_slack: slackRepliers.get(m.id) || [],
      files: m.deleted ? [] : files.filter(f => f.message_id === m.id).map(f => ({ id: f.id, name: f.original_name, mime: f.mime, size: f.size })),
    };
  });
}
export const getMessage = (id) => serializeMessages(db.all('SELECT * FROM messages WHERE id = ?', id))[0] || null;

export function broadcastMessage(id, event = 'message:new') {
  const m = getMessage(id);
  if (!m) return null;
  toChannel(m.channel_id, event, m);
  if (m.parent_id && event === 'message:new') {
    const parent = getMessage(m.parent_id);
    if (parent) toChannel(m.channel_id, 'message:updated', parent); // refresh reply count
  }
  return m;
}

export function systemMessage(channelId, body, meta = null, parentId = null) {
  if (!channelId) return null;
  const ch = db.get('SELECT archived FROM channels WHERE id = ?', channelId);
  if (!ch || ch.archived) return null;
  const r = db.run(`INSERT INTO messages(channel_id, user_id, parent_id, body, kind, meta, created_at) VALUES(?, NULL, ?, ?, 'system', ?, ?)`,
    channelId, parentId, body, meta, now());
  return broadcastMessage(r.id);
}

// ---------------------------------------------------------------- mentions
export function mentionedUsers(text) {
  const names = [...new Set([...String(text || '').matchAll(/(?:^|[^\w])@([a-zA-Z0-9._-]{3,32})/g)].map(m => m[1].toLowerCase()))];
  if (!names.length) return [];
  return db.all(`SELECT id, username FROM users WHERE active = 1 AND lower(username) IN (${names.map(() => '?').join(',')})`, ...names);
}

// ---------------------------------------------------------------- integration: issue events -> project channel
export function announceIssue(issue, event, actor, extra = {}) {
  const project = db.get('SELECT channel_id FROM projects WHERE id = ?', issue.project_id);
  if (!project?.channel_id) return;
  const who = actor?.display_name || '시스템';
  const userName = (id) => db.get('SELECT display_name FROM users WHERE id = ?', id)?.display_name || '미지정';
  let text;
  switch (event) {
    case 'created': text = `${who}님이 ${TYPE_LABEL[issue.type]} ${issue.key}을(를) 만들었습니다: ${issue.title}`; break;
    case 'status': text = `${who}님이 ${issue.key}의 상태를 ${STATUS_LABEL[extra.from]} → ${STATUS_LABEL[extra.to]}(으)로 변경했습니다.`; break;
    case 'assigned': text = `${who}님이 ${issue.key}의 담당자를 ${userName(issue.assignee_id)}(으)로 지정했습니다.`; break;
    case 'deleted': text = `${who}님이 ${issue.key} "${issue.title}"을(를) 삭제했습니다.`; break;
    default: return;
  }
  systemMessage(project.channel_id, text, { type: 'issue_event', event, issue_id: event === 'deleted' ? null : issue.id, issue_key: issue.key });
}

// Watchers + assignee + reporter get notified about changes to an issue.
export function notifyIssueFollowers(issue, actorId, { type, title, body }) {
  const ids = new Set([issue.assignee_id, issue.reporter_id,
    ...db.all('SELECT user_id FROM issue_watchers WHERE issue_id = ?', issue.id).map(r => r.user_id)]);
  for (const id of ids) if (id) notify(id, { actorId, type, title, body, link: `#/issue/${issue.key}` });
}
