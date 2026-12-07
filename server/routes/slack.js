// "나와 관련된 글": threads in imported Slack channels that the signed-in user wrote, replied in, mentioned someone in or was mentioned in.
import { Router } from 'express';
import { db, now, getSetting, setSetting } from '../db.js';
import { notify } from '../realtime.js';
import { h, fail } from '../auth.js';
import { channelAccess } from '../permissions.js';
import { serializeMessages } from '../services.js';
import { slackUserOf, relatedThreads, slackTeamId, workspacePeople, person } from '../slack.js';

const r = Router();
// This user's CRE engineer marks: slack user id -> true / false (over the Slack profile title guess).
const creMarks = (uid) => new Map(db.all('SELECT slack_user, cre FROM slack_cre WHERE user_id = ?', uid).map(x => [x.slack_user, !!x.cre]));

// Settings > CRE 엔지니어: workspace people with their effective CRE mark.
r.get('/cre', h(async (req, res) => {
  const marks = creMarks(req.user.id);
  const list = await workspacePeople();
  res.json({ people: list.map(p => ({ id: p.id, name: p.name, avatar: p.avatar, title: p.title, auto: p.cre, cre: marks.has(p.id) ? marks.get(p.id) : p.cre })) });
}));
r.put('/cre/:sid', h(async (req, res) => {
  const sid = String(req.params.sid);
  if (!/^[UW][A-Z0-9]+$/.test(sid)) fail(400, '잘못된 요청 형식입니다.');
  const on = !!req.body?.cre;
  const auto = (await workspacePeople()).find(p => p.id === sid)?.cre ?? false;
  if (on === auto) db.run('DELETE FROM slack_cre WHERE user_id = ? AND slack_user = ?', req.user.id, sid);
  else db.run('INSERT INTO slack_cre(user_id, slack_user, cre) VALUES(?, ?, ?) ON CONFLICT(user_id, slack_user) DO UPDATE SET cre = excluded.cre', req.user.id, sid, on ? 1 : 0);
  res.json({ id: sid, cre: on });
}));

// ---------------------------------------------------------------- notes + reminders on cards
const noteList = (uid) => db.all('SELECT message_id, body, remind_at, reminded, updated_at FROM message_notes WHERE user_id = ?', uid)
  .map(n => ({ ...n, reminded: !!n.reminded }));
r.get('/notes', (req, res) => res.json({ notes: noteList(req.user.id) }));
// Cards I removed from the list.
const hiddenList = (uid) => ({ messages: db.all('SELECT message_id FROM hidden_messages WHERE user_id = ?', uid).map(x => x.message_id) });
r.get('/hidden', (req, res) => res.json(hiddenList(req.user.id)));
r.put('/hidden/:id', h((req, res) => {
  const id = Number(req.params.id);
  if (!db.get('SELECT 1 FROM messages WHERE id = ?', id)) fail(404, '메시지를 찾을 수 없습니다.');
  db.run('INSERT OR IGNORE INTO hidden_messages(user_id, message_id, created_at) VALUES(?, ?, ?)', req.user.id, id, now());
  res.json(hiddenList(req.user.id));
}));
r.delete('/hidden/:id', h((req, res) => {
  db.run('DELETE FROM hidden_messages WHERE user_id = ? AND message_id = ?', req.user.id, Number(req.params.id));
  res.json(hiddenList(req.user.id));
}));

// 알림 목록: every note of mine that has a reminder, with its message and channel.
r.get('/reminders', h(async (req, res) => {
  const rows = db.all(`SELECT n.message_id, n.body, n.remind_at, n.reminded, n.updated_at, c.id channel_id, c.name channel_name, c.slack_id
    FROM message_notes n JOIN messages m ON m.id = n.message_id JOIN channels c ON c.id = m.channel_id
    WHERE n.user_id = ? AND n.remind_at IS NOT NULL`, req.user.id)
    .filter(x => channelAccess(req.user, db.get('SELECT * FROM channels WHERE id = ?', x.channel_id)).read);
  const msgs = new Map(rows.length ? serializeMessages(db.all(`SELECT * FROM messages WHERE id IN (${rows.map(() => '?').join(',')})`, ...rows.map(x => x.message_id))).map(m => [m.id, m]) : []);
  res.json({
    team_id: await slackTeamId(),
    reminders: rows.map(x => ({ ...x, reminded: !!x.reminded, message: msgs.get(x.message_id) || null })),
  });
}));

r.put('/notes/:id', h((req, res) => {
  const id = Number(req.params.id);
  const m = db.get('SELECT channel_id FROM messages WHERE id = ?', id);
  const ch = m && db.get('SELECT * FROM channels WHERE id = ?', m.channel_id);
  if (!ch || !channelAccess(req.user, ch).read) fail(404, '메시지를 찾을 수 없습니다.');
  const body = String(req.body?.body || '').trim().slice(0, 2000);
  let at = req.body?.remind_at ? new Date(req.body.remind_at) : null;
  if (at && isNaN(at)) fail(400, '알림 시각이 올바르지 않습니다.');
  at = at ? at.toISOString() : null;
  if (!body && !at) db.run('DELETE FROM message_notes WHERE user_id = ? AND message_id = ?', req.user.id, id);
  else db.run(`INSERT INTO message_notes(user_id, message_id, body, remind_at, reminded, updated_at) VALUES(?, ?, ?, ?, 0, ?)
    ON CONFLICT(user_id, message_id) DO UPDATE SET body = excluded.body, remind_at = excluded.remind_at,
      reminded = CASE WHEN excluded.remind_at IS message_notes.remind_at THEN message_notes.reminded ELSE 0 END, updated_at = excluded.updated_at`,
    req.user.id, id, body, at, now());
  res.json({ notes: noteList(req.user.id) });
}));

// Fire due reminders as notifications (checked every 20 s).
function fireReminders() {
  const due = db.all(`SELECT n.*, m.channel_id, m.body mbody, c.name cname FROM message_notes n
    JOIN messages m ON m.id = n.message_id JOIN channels c ON c.id = m.channel_id
    WHERE n.reminded = 0 AND n.remind_at IS NOT NULL AND n.remind_at <= ?`, new Date().toISOString());
  for (const n of due) {
    db.run('UPDATE message_notes SET reminded = 1 WHERE user_id = ? AND message_id = ?', n.user_id, n.message_id);
    const text = (n.body || n.mbody || '').replace(/\s+/g, ' ').slice(0, 200);
    notify(n.user_id, { type: 'reminder', title: `⏰ 알림 #${n.cname}`, body: text, link: '#/slack/reminders?f=done' });
  }
}
setInterval(() => { try { fireReminders(); } catch (e) { console.warn('[reminder]', e.message); } }, 20_000).unref?.();

// ---------------------------------------------------------------- tracking: seen / resolved / tags / similar
const readableMessage = (req, mid) => {
  const m = db.get('SELECT * FROM messages WHERE id = ?', mid);
  const ch = m && db.get('SELECT * FROM channels WHERE id = ?', m.channel_id);
  if (!ch || !channelAccess(req.user, ch).read) fail(404, '메시지를 찾을 수 없습니다.');
  return m;
};
const upsertState = (uid, mid, set) => {
  db.run('INSERT OR IGNORE INTO thread_state(user_id, message_id, seen_at) VALUES(?, ?, ?)', uid, mid, now());
  const [col, val] = set; db.run(`UPDATE thread_state SET ${col} WHERE user_id = ? AND message_id = ?`, ...val, uid, mid);
};
r.post('/seen/:mid', h((req, res) => {
  const mid = Number(req.params.mid); readableMessage(req, mid);
  upsertState(req.user.id, mid, ['seen_at = ?', [now()]]);
  res.json({ ok: true });
}));
r.put('/resolved/:mid', h((req, res) => {
  const mid = Number(req.params.mid); readableMessage(req, mid);
  const on = !!req.body?.resolved;
  upsertState(req.user.id, mid, ['resolved = ?, resolved_at = ?', [on ? 1 : 0, on ? now() : null]]);
  res.json({ resolved: on });
}));
r.put('/tags/:mid', h((req, res) => {
  const mid = Number(req.params.mid); readableMessage(req, mid);
  const tags = [...new Set((Array.isArray(req.body?.tags) ? req.body.tags : []).map(t => String(t).trim().replace(/^#/, '').slice(0, 40)).filter(Boolean))].slice(0, 20);
  db.run('DELETE FROM thread_tags WHERE user_id = ? AND message_id = ?', req.user.id, mid);
  for (const t of tags) db.run('INSERT OR IGNORE INTO thread_tags(user_id, message_id, tag) VALUES(?, ?, ?)', req.user.id, mid, t);
  res.json({ tags });
}));
// Every tag I have used, most used first (suggestions in the tag editor).
r.get('/tags', (req, res) => res.json({ tags: db.all('SELECT tag, COUNT(*) n FROM thread_tags WHERE user_id = ? GROUP BY tag ORDER BY n DESC, tag', req.user.id) }));

// "비슷한 글 찾기": earlier root posts in imported Slack channels that share the most keywords.
const STOP = new Set(['있나요', '있으시면', '있습니다', '없습니다', '합니다', '입니다', '드립니다', '부탁드립니다', '문의드립니다', '확인', '관련', '혹시', '그리고', '그런데', '하는', '해서', '같습니다', '감사합니다', '안녕하세요', '않습니다', '하지', '해주세요', '주세요', '방법', '부탁', '문의', '질문', '요청', '안내', '공유', '보낸', '내용', '부분', '현재', '이번', '경우', '때문', 'the', 'and', 'for', 'with', 'https', 'http']);
const keywords = (text = '') => [...new Set(String(text).replace(/https?:\/\/\S+/g, ' ').replace(/@\S+/g, ' ').toLowerCase()
  .split(/[^0-9a-z\uac00-\ud7a3]+/).map(w => w.replace(/(에서|으로|에게|까지|부터|이나|이랑|하고|은|는|이|가|을|를|에|의|도|로|과|와|만)$/, ''))
  .filter(w => w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w)))];
r.get('/similar/:mid', h(async (req, res) => {
  const mid = Number(req.params.mid);
  const src = readableMessage(req, mid);
  const words = keywords(src.body).slice(0, 25);
  if (!words.length) return res.json({ keywords: [], team_id: await slackTeamId(), results: [] });
  const access = new Map();
  const readable = (cid) => { if (!access.has(cid)) access.set(cid, channelAccess(req.user, db.get('SELECT * FROM channels WHERE id = ?', cid)).read); return access.get(cid); };
  const cands = db.all(`SELECT m.id, m.channel_id, m.body FROM messages m JOIN channels c ON c.id = m.channel_id
    WHERE c.slack_id IS NOT NULL AND m.parent_id IS NULL AND m.deleted = 0 AND m.id <> ? AND m.slack_ts IS NOT NULL`, mid);
  const need = words.length <= 2 ? 1 : 2;
  const scored = cands.filter(c => readable(c.channel_id)).map(c => {
    const b = String(c.body || '').toLowerCase(); const hit = words.filter(w => b.includes(w));
    return { id: c.id, score: hit.length, hit };
  }).filter(x => x.score >= need).sort((a, b) => b.score - a.score || b.id - a.id).slice(0, 10);
  if (!scored.length) return res.json({ keywords: words, team_id: await slackTeamId(), results: [] });
  const msgs = new Map(serializeMessages(db.all(`SELECT * FROM messages WHERE id IN (${scored.map(() => '?').join(',')})`, ...scored.map(x => x.id))).map(m => [m.id, m]));
  const resolved = new Set(db.all('SELECT message_id FROM thread_state WHERE user_id = ? AND resolved = 1', req.user.id).map(x => x.message_id));
  const results = scored.map(x => {
    const m = msgs.get(x.id); if (!m) return null;
    const author = JSON.parse(db.get('SELECT meta FROM messages WHERE id = ?', x.id).meta || '{}').slack?.user;
    const ans = db.all('SELECT body, meta, created_at FROM messages WHERE parent_id = ? AND deleted = 0 ORDER BY id DESC LIMIT 20', x.id)
      .map(r => ({ ...r, s: JSON.parse(r.meta || '{}').slack || {} })).find(r => r.s.user !== author);
    const ch = db.get('SELECT name, slack_id FROM channels WHERE id = ?', m.channel_id);
    return { message: m, channel: ch, hit: x.hit, resolved: resolved.has(x.id), answer: ans ? { name: ans.s.name || '', avatar: ans.s.avatar || null, body: ans.body, created_at: ans.created_at } : null };
  }).filter(Boolean);
  res.json({ keywords: words, team_id: await slackTeamId(), results });
}));

// "방치된 글": once a day after 09:00, tell each linked user how many of their open threads had no activity for 7+ days.
const STALE_DAYS = 7;
async function staleNotice() {
  const d = new Date(); if (d.getHours() < 9) return;
  const today = d.toISOString().slice(0, 10);
  for (const u of db.all('SELECT * FROM users WHERE active = 1 AND slack_user_id IS NOT NULL')) {
    if (getSetting(`stale_notice:${u.id}`) === today) continue;
    setSetting(`stale_notice:${u.id}`, today);
    const access = new Map();
    const readable = (cid) => { if (!access.has(cid)) access.set(cid, channelAccess(u, db.get('SELECT * FROM channels WHERE id = ?', cid)).read); return access.get(cid); };
    const roots = (await relatedThreads(u.slack_user_id, readable)).filter(t => t.wrote || t.replied).map(t => t.root);
    if (!roots.length) continue;
    const ph = roots.map(() => '?').join(',');
    const done = new Set(db.all(`SELECT message_id FROM thread_state WHERE user_id = ? AND resolved = 1 AND message_id IN (${ph})`, u.id, ...roots).map(x => x.message_id));
    const hidden = new Set(db.all(`SELECT message_id FROM hidden_messages WHERE user_id = ? AND message_id IN (${ph})`, u.id, ...roots).map(x => x.message_id));
    const cut = new Date(Date.now() - STALE_DAYS * 86400e3).toISOString();
    const stale = db.all(`SELECT IFNULL(parent_id, id) root, MAX(created_at) at FROM messages WHERE (id IN (${ph}) OR parent_id IN (${ph})) AND deleted = 0 GROUP BY root`, ...roots, ...roots)
      .filter(x => x.at < cut && !done.has(x.root) && !hidden.has(x.root));
    if (stale.length) notify(u.id, { type: 'stale', title: `${STALE_DAYS}일 넘게 멈춘 내 글 ${stale.length}개`, body: '해결됨으로 표시하거나 다시 확인해 보세요.', link: '#/slack/mine?s=stale' });
  }
}
setInterval(() => { staleNotice().catch(e => console.warn('[stale]', e.message)); }, 10 * 60e3).unref?.();
setTimeout(() => { staleNotice().catch(e => console.warn('[stale]', e.message)); }, 15e3).unref?.();

r.get('/mine', h(async (req, res) => {
  const me = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
  const slackUser = await slackUserOf(me);
  if (!slackUser) return res.json({ linked: false, channels: [], threads: [] });
  const access = new Map();
  const readable = (cid) => {
    if (!access.has(cid)) access.set(cid, channelAccess(req.user, db.get('SELECT * FROM channels WHERE id = ?', cid)).read);
    return access.get(cid);
  };
  const threads = await relatedThreads(slackUser, readable);
  const cre = creMarks(req.user.id);
  for (const t of threads) for (const u of [...t.mentioned_users, ...t.mentioner_users]) if (cre.has(u.id)) u.cre = cre.get(u.id);
  if (!threads.length) return res.json({ linked: true, slack_user: slackUser, channels: [], threads: [] });

  const ids = threads.map(t => t.root);
  const ph = ids.map(() => '?').join(',');
  const roots = new Map(serializeMessages(db.all(`SELECT * FROM messages WHERE id IN (${ph})`, ...ids)).map(m => [m.id, m]));
  const lastAt = new Map(db.all(`SELECT IFNULL(parent_id, id) root, MAX(created_at) at FROM messages
    WHERE (id IN (${ph}) OR parent_id IN (${ph})) AND deleted = 0 GROUP BY root`, ...ids, ...ids).map(x => [x.root, x.at]));
  const mentionIds = threads.flatMap(t => t.mention_ids.slice(-2));
  const mentionMsgs = new Map(mentionIds.length
    ? serializeMessages(db.all(`SELECT * FROM messages WHERE id IN (${mentionIds.map(() => '?').join(',')})`, ...mentionIds)).map(m => [m.id, m]) : []);
  const chans = new Map(db.all(`SELECT id, name, type, slack_scope, slack_id FROM channels WHERE id IN (${[...new Set(threads.map(t => t.channel_id))].join(',')})`).map(c => [c.id, c]));

  // CRE reply status: which CRE engineers (other than me) replied, and when the first one did.
  const replyRows = db.all(`SELECT parent_id root, json_extract(meta, '$.slack.user') u, json_extract(meta, '$.slack.name') n, created_at
    FROM messages WHERE parent_id IN (${ph}) AND deleted = 0 ORDER BY created_at`, ...ids);
  const isCre = new Map();
  for (const u of new Set(replyRows.map(x => x.u).filter(Boolean))) isCre.set(u, cre.has(u) ? cre.get(u) : !!(await person(u)).cre);
  const creBy = new Map();
  for (const x of replyRows) {
    if (!x.u || x.u === slackUser || !isCre.get(x.u)) continue;
    const c = creBy.get(x.root) || { first_at: x.created_at, users: new Map() };
    if (!c.users.has(x.u)) c.users.set(x.u, x.n || (await person(x.u)).name);
    creBy.set(x.root, c);
  }

  // Tracking: when I last saw each thread (new replies after that), resolved flag, my tags.
  // A thread seen for the first time starts as "seen now", so nothing old shows up as new.
  const state = new Map(db.all(`SELECT message_id, seen_at, resolved FROM thread_state WHERE user_id = ? AND message_id IN (${ph})`, req.user.id, ...ids).map(x => [x.message_id, x]));
  const t0 = now();
  for (const id of ids) if (!state.has(id)) {
    db.run('INSERT OR IGNORE INTO thread_state(user_id, message_id, seen_at) VALUES(?, ?, ?)', req.user.id, id, t0);
    state.set(id, { message_id: id, seen_at: t0, resolved: 0 });
  }
  const newCount = new Map();
  for (const x of replyRows) if (x.u !== slackUser && x.created_at > state.get(x.root).seen_at) newCount.set(x.root, (newCount.get(x.root) || 0) + 1);
  const tagsOf = new Map();
  for (const x of db.all(`SELECT message_id, tag FROM thread_tags WHERE user_id = ? AND message_id IN (${ph}) ORDER BY tag`, req.user.id, ...ids)) tagsOf.set(x.message_id, [...(tagsOf.get(x.message_id) || []), x.tag]);

  // Latest reply of each thread (the card shows it unless I wrote it).
  const lastReply = new Map(db.all(`SELECT m.parent_id root, m.body, m.meta, m.created_at FROM messages m
    WHERE m.id IN (SELECT MAX(id) FROM messages WHERE parent_id IN (${ph}) AND deleted = 0 GROUP BY parent_id)`, ...ids)
    .map(x => { const s = JSON.parse(x.meta || '{}').slack || {}; return [x.root, { user: s.user || null, name: s.name || '', avatar: s.avatar || null, body: x.body, created_at: x.created_at }]; }));

  const out = threads.filter(t => roots.has(t.root)).map(t => ({
    last_reply: lastReply.get(t.root) || null,
    channel_id: t.channel_id, wrote: t.wrote, replied: t.replied, mentioned: t.mentioned, i_mentioned: t.i_mentioned, mentioned_users: t.mentioned_users, mentioner_users: t.mentioner_users,
    last_activity_at: lastAt.get(t.root) || roots.get(t.root).created_at,
    message: roots.get(t.root),
    mention_replies: t.mention_ids.slice(-2).map(id => mentionMsgs.get(id)).filter(Boolean),
    new_replies: newCount.get(t.root) || 0,
    resolved: !!state.get(t.root).resolved,
    tags: tagsOf.get(t.root) || [],
    cre_replied: creBy.has(t.root) ? { first_at: creBy.get(t.root).first_at, users: [...creBy.get(t.root).users].map(([id, name]) => ({ id, name })) } : null,
  })).sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at));
  const counts = new Map();
  for (const t of out) counts.set(t.channel_id, (counts.get(t.channel_id) || 0) + 1);
  res.json({
    linked: true, slack_user: slackUser, team_id: await slackTeamId(),
    channels: [...counts].map(([id, n]) => ({ id, name: chans.get(id)?.name, type: chans.get(id)?.type, slack_id: chans.get(id)?.slack_id, count: n })).sort((a, b) => a.name.localeCompare(b.name)),
    threads: out,
  });
}));

export default r;
