// Slack -> TeamHub channel import. The bot (SLACK_BOT_TOKEN) reads channels it has been added to;
// an admin picks which ones to import in Settings > Slack 채널. Enabled channels are mirrored into a
// TeamHub channel (channels.slack_id) and polled for new messages.
// Slack authors are not TeamHub users: their name / avatar travel in messages.meta.slack.
import { db, now, getSetting, setSetting } from './db.js';
import { broadcastMessage } from './services.js';
import { fail, HttpError } from './auth.js';
import { emojify } from './emoji.js';

const IMPORT_DAYS = Number(process.env.SLACK_IMPORT_DAYS || 30);
export const MAX_POLL_MINUTES = 1440;
const SKIP_SUBTYPES = new Set(['channel_join', 'channel_leave', 'channel_topic', 'channel_purpose', 'channel_name',
  'channel_archive', 'channel_unarchive', 'group_join', 'group_leave', 'group_topic', 'group_purpose', 'group_name', 'bot_add', 'bot_remove']);

const token = () => process.env.SLACK_BOT_TOKEN || '';
export const slackConfigured = () => !!token();

async function api(method, params = {}) {
  if (!token()) fail(400, 'SLACK_BOT_TOKEN이 설정되지 않았습니다.');
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== ''));
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://slack.com/api/${method}?${qs}`, { headers: { Authorization: `Bearer ${token()}` } });
    if (res.status === 429) { await new Promise(r => setTimeout(r, (Number(res.headers.get('retry-after')) || 2) * 1000)); continue; }
    const j = await res.json();
    if (!j.ok) {
      const e = new HttpError(502, j.error === 'missing_scope' ? `Slack 앱 권한이 부족합니다 (${j.needed}).` : `Slack API 오류: ${j.error}`);
      e.slack = j.error; throw e;
    }
    return j;
  }
  throw new HttpError(503, 'Slack API 호출 한도를 초과했습니다. 잠시 후 다시 시도하세요.');
}

// ---------------------------------------------------------------- people
const people = new Map(); // slack user id -> { name, avatar, cre }
export async function person(id) {
  if (!id) return { name: 'Slack', avatar: null };
  if (people.has(id)) return people.get(id);
  let p = { name: id, avatar: null };
  try {
    const { user } = await api('users.info', { user: id });
    // cre: the Slack profile title names the CRE team ("CRE / 엔지니어", "CRE팀 / 엔지니어").
    p = { name: user.profile?.display_name || user.real_name || user.name || id, avatar: user.profile?.image_72 || null, cre: isCreTitle(user.profile?.title) };
  } catch {}
  people.set(id, p);
  return p;
}

// Everyone in the workspace (people only, no bots), for the CRE engineer setting. Cached for 10 minutes.
const isCreTitle = (t) => /(^|[^a-z])cre($|[^a-z])/i.test(t || '');
let roster = null;
export async function workspacePeople() {
  if (roster && Date.now() - roster.at < 600e3) return roster.list;
  const list = [];
  let cursor = '';
  do {
    const r = await api('users.list', { limit: 200, ...(cursor ? { cursor } : {}) });
    for (const u of r.members || []) {
      if (u.deleted || u.is_bot || u.id === 'USLACKBOT') continue;
      const p = { name: u.profile?.display_name || u.real_name || u.name || u.id, avatar: u.profile?.image_72 || null, cre: isCreTitle(u.profile?.title) };
      people.set(u.id, p);
      list.push({ id: u.id, ...p, title: u.profile?.title || '' });
    }
    cursor = r.response_metadata?.next_cursor || '';
  } while (cursor);
  list.sort((a, b) => a.name.localeCompare(b.name));
  roster = { at: Date.now(), list };
  return list;
}

// Workspace id, for slack:// deep links that open a conversation straight in the Slack app.
export async function slackTeamId() {
  let id = getSetting('slack_team_id', null);
  if (!id && slackConfigured()) { try { id = (await api('auth.test')).team_id || null; if (id) setSetting('slack_team_id', id); } catch {} }
  return id;
}

// User groups (@team-cre). Needs the usergroups:read scope; without it a group shows as @group.
let groups = null;
async function groupHandles() {
  if (groups) return groups;
  groups = new Map();
  try { for (const g of (await api('usergroups.list')).usergroups) groups.set(g.id, g.handle); } catch {}
  return groups;
}

// Slack mrkdwn -> TeamHub markdown (mentions, links, bold, strike, emoji, entities).
async function convertText(text = '') {
  const gh = text.includes('<!subteam^') ? await groupHandles() : new Map();
  const ids = [...new Set([...text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map(m => m[1]))];
  const names = new Map(await Promise.all(ids.map(async id => [id, (await person(id)).name])));
  return emojify(text
    .replace(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id) => `@${names.get(id) || id}`)
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, (_, n) => `#${n}`)
    .replace(/<!subteam\^([A-Z0-9]+)(?:\|([^>]*))?>/g, (_, id, n) => n || (gh.get(id) ? `@${gh.get(id)}` : '@group'))
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, '@$1')
    // Markdown links written in Slack ([label](<url>), the label itself often auto-linked) -> one [label](url)
    .replace(/\[(?:<(?:https?|mailto):[^|>]+\|([^>\]]+)>|([^\]<\n]+))\]\(<?((?:https?|mailto):[^|>)\s]+)(?:\|[^>]*)?>?\)/g, (_, a, b, url) => `[${a || b}](${url})`)
    .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, '[$2]($1)')
    .replace(/<((?:https?|mailto):[^>]+)>/g, '$1')
    .replace(/<tel:[^|>]*\|([^>]+)>/g, '$1').replace(/<tel:([^>]+)>/g, '$1') // auto-linked phone numbers
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1**$2**')
    .replace(/(^|[\s(])~([^~\n]+)~(?=[\s).,!?]|$)/g, '$1~~$2~~')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
}

async function toRow(msg) {
  const bot = msg.bot_id && !msg.user;
  const who = bot
    ? { name: msg.username || msg.bot_profile?.name || 'Bot', avatar: msg.icons?.image_72 || msg.bot_profile?.icons?.image_72 || null }
    : await person(msg.user);
  let body = await convertText(msg.text || '');
  const files = (msg.files || []).map(f => `📎 ${f.name || f.title || '파일'}`);
  if (files.length) body = [body, ...files].filter(Boolean).join('\n');
  const mentions = [...new Set([...(msg.text || '').matchAll(/<@([UW][A-Z0-9]+)(?:|[^>]*)?>/g)].map(m => m[1]))];
  return {
    body: body || ' ',
    created_at: new Date(parseFloat(msg.ts) * 1000).toISOString(),
    meta: JSON.stringify({ slack: { ts: msg.ts, user: msg.user || msg.bot_id || null, name: who.name, avatar: who.avatar, bot: !!bot, ...(mentions.length ? { mentions } : {}) } }),
    edited_at: msg.edited ? new Date(parseFloat(msg.edited.ts) * 1000).toISOString() : null,
  };
}

// Insert one Slack message. One imported before is refreshed in place (Slack edits, improved conversion).
// Returns the new TeamHub message id, or null when nothing new was added.
async function insert(channelId, msg, parentId = null, live = false) {
  if (SKIP_SUBTYPES.has(msg.subtype)) return null;
  const r = await toRow(msg);
  const old = db.get('SELECT id, body, meta, edited_at FROM messages WHERE channel_id = ? AND slack_ts = ?', channelId, msg.ts);
  if (old) {
    if (old.body !== r.body || old.meta !== r.meta || old.edited_at !== r.edited_at) {
      db.run('UPDATE messages SET body = ?, meta = ?, edited_at = ? WHERE id = ?', r.body, r.meta, r.edited_at, old.id);
      if (live) broadcastMessage(old.id, 'message:updated');
    }
    return null;
  }
  return db.run(`INSERT INTO messages(channel_id, user_id, parent_id, body, kind, meta, edited_at, created_at, slack_ts)
    VALUES(?, NULL, ?, ?, 'user', ?, ?, ?, ?)`, channelId, parentId, r.body, r.meta, r.edited_at, r.created_at, msg.ts).id;
}

// ---------------------------------------------------------------- sync
const running = new Set();
async function syncChannel(ch, { live = false, full = false } = {}) {
  if (running.has(ch.id)) return 0;
  running.add(ch.id);
  let added = 0;
  try {
    const oldest = (!full && ch.slack_last_ts) || String(Math.floor(Date.now() / 1000 - IMPORT_DAYS * 86400));
    const batch = [];
    let cursor = '';
    do {
      const r = await api('conversations.history', { channel: ch.slack_id, oldest, limit: 200, cursor });
      batch.push(...r.messages);
      cursor = r.response_metadata?.next_cursor || '';
    } while (cursor);
    batch.sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));
    let last = ch.slack_last_ts;
    for (const msg of batch) {
      if (!full && msg.ts === ch.slack_last_ts) continue;
      const id = await insert(ch.id, msg, null, live);
      if (id) { added++; if (live) broadcastMessage(id); }
      const parentId = id || db.get('SELECT id FROM messages WHERE channel_id = ? AND slack_ts = ?', ch.id, msg.ts)?.id;
      if (parentId && msg.reply_count) {
        let rc = '';
        do {
          const r = await api('conversations.replies', { channel: ch.slack_id, ts: msg.ts, limit: 200, cursor: rc });
          for (const rep of r.messages) {
            if (rep.ts === msg.ts) continue;
            const rid = await insert(ch.id, rep, parentId, live);
            if (rid) { added++; if (live) broadcastMessage(rid); }
          }
          rc = r.response_metadata?.next_cursor || '';
        } while (rc);
      }
      if (!last || parseFloat(msg.ts) > parseFloat(last)) last = msg.ts;
    }
    db.run('UPDATE channels SET slack_last_ts = ?, slack_synced_at = ? WHERE id = ?', last || null, now(), ch.id);
  } finally { running.delete(ch.id); }
  return added;
}

// ---------------------------------------------------------------- admin API helpers
export async function listSlackChannels() {
  const team = await api('auth.test');
  const list = [];
  let cursor = '';
  do {
    const r = await api('users.conversations', { types: 'public_channel,private_channel', exclude_archived: 'true', limit: 200, cursor });
    list.push(...r.channels);
    cursor = r.response_metadata?.next_cursor || '';
  } while (cursor);
  const local = new Map(db.all('SELECT * FROM channels WHERE slack_id IS NOT NULL').map(c => [c.slack_id, c]));
  return {
    team: team.team,
    bot: team.user,
    poll_minutes: pollMinutes(),
    last_run_at: lastRunAt(),
    channels: list.sort((a, b) => a.name.localeCompare(b.name)).map(c => {
      const l = local.get(c.id);
      return {
        slack_id: c.id, name: c.name, is_private: !!c.is_private, purpose: c.purpose?.value || c.topic?.value || '',
        enabled: !!l?.slack_sync, scope: l?.slack_scope || 'all', channel_id: l?.id || null, synced_at: l?.slack_synced_at || null,
        message_count: l ? db.get('SELECT COUNT(*) n FROM messages WHERE channel_id = ? AND slack_ts IS NOT NULL', l.id).n : 0,
      };
    }),
  };
}

export async function setSlackImport(slackId, enabled, userId) {
  let ch = db.get('SELECT * FROM channels WHERE slack_id = ?', slackId);
  if (!enabled) {
    if (ch) db.run('UPDATE channels SET slack_sync = 0, archived = 1 WHERE id = ?', ch.id);
    return { channel_id: ch?.id || null, added: 0 };
  }
  const { channel: info } = await api('conversations.info', { channel: slackId });
  if (!ch) {
    const taken = db.get(`SELECT 1 FROM channels WHERE name = ? AND type <> 'dm'`, info.name);
    const id = db.run(`INSERT INTO channels(name, type, topic, created_by, created_at, slack_id, slack_sync) VALUES(?, ?, ?, ?, ?, ?, 1)`,
      taken ? `slack-${info.name}` : info.name, info.is_private ? 'private' : 'public',
      (info.purpose?.value || info.topic?.value || '').slice(0, 250), userId, now(), slackId).id;
    ch = db.get('SELECT * FROM channels WHERE id = ?', id);
  } else {
    db.run('UPDATE channels SET slack_sync = 1, archived = 0 WHERE id = ?', ch.id);
  }
  db.run(`INSERT OR IGNORE INTO channel_members(channel_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)`, ch.id, userId, now());
  const added = await syncChannel(db.get('SELECT * FROM channels WHERE id = ?', ch.id));
  return { channel_id: ch.id, added };
}

// Scope of an imported channel: 'all' (whole conversation in the sidebar) or 'mine' (only in "나와 관련된 글").
export function setSlackScope(slackId, scope) {
  if (!['all', 'mine'].includes(scope)) fail(400, '잘못된 범위입니다.');
  const ch = db.get('SELECT id FROM channels WHERE slack_id = ?', slackId);
  if (!ch) fail(404, '가져오지 않은 채널입니다.');
  db.run('UPDATE channels SET slack_scope = ? WHERE id = ?', scope, ch.id);
  return { channel_id: ch.id, scope };
}

// ---------------------------------------------------------------- "나와 관련된 글": the TeamHub user's Slack account
// Linked once by e-mail (users.lookupByEmail), else by display name among imported authors / workspace members.
export async function slackUserOf(user) {
  if (user.slack_user_id) return user.slack_user_id;
  let id = null;
  if (slackConfigured()) {
    if (user.email) { try { id = (await api('users.lookupByEmail', { email: user.email })).user?.id || null; } catch {} }
    if (!id) {
      const names = [user.display_name, user.username].filter(Boolean);
      id = db.get(`SELECT json_extract(meta, '$.slack.user') u FROM messages WHERE slack_ts IS NOT NULL
        AND json_extract(meta, '$.slack.name') IN (${names.map(() => '?').join(',')}) AND json_extract(meta, '$.slack.bot') = 0 LIMIT 1`, ...names)?.u || null;
    }
  }
  if (id) db.run('UPDATE users SET slack_user_id = ? WHERE id = ?', id, user.id);
  return id;
}

// Threads (root messages) in imported channels that the Slack user wrote, replied in or was mentioned in.
export async function relatedThreads(slackUser, readable) {
  const hits = db.all(`SELECT m.id, m.channel_id, IFNULL(m.parent_id, m.id) root, m.parent_id, m.meta,
      json_extract(m.meta, '$.slack.user') = ? mine,
      EXISTS (SELECT 1 FROM json_each(m.meta, '$.slack.mentions') j WHERE j.value = ?) mention,
      EXISTS (SELECT 1 FROM json_each(m.meta, '$.slack.mentions') j WHERE j.value <> ?) others
    FROM messages m JOIN channels c ON c.id = m.channel_id
    WHERE c.slack_id IS NOT NULL AND c.slack_sync = 1 AND c.archived = 0 AND m.deleted = 0 AND m.slack_ts IS NOT NULL
      AND (json_extract(m.meta, '$.slack.user') = ? OR EXISTS (SELECT 1 FROM json_each(m.meta, '$.slack.mentions') j WHERE j.value = ?))`,
    slackUser, slackUser, slackUser, slackUser, slackUser).filter(x => readable(x.channel_id));
  const roots = new Map();
  for (const x of hits) {
    const t = roots.get(x.root) || { root: x.root, channel_id: x.channel_id, wrote: false, replied: false, mentioned: false, i_mentioned: false, mention_ids: [], targets: new Set(), mentioners: new Map() };
    const s = JSON.parse(x.meta || '{}').slack || {};
    if (x.mine) { if (x.parent_id) t.replied = true; else t.wrote = true; }
    if (x.mine && x.others) { t.i_mentioned = true; for (const u of s.mentions || []) if (u !== slackUser) t.targets.add(u); } // I @mentioned someone else
    if (x.mention && !x.mine && s.user) t.mentioners.set(s.user, s.name || s.user);
    if ((x.mention || (x.mine && x.others)) && x.parent_id) t.mention_ids.push(x.id);
    if (x.mention) t.mentioned = true;
    roots.set(x.root, t);
  }
  const out = [...roots.values()];
  for (const t of out) {
    t.mentioned_users = await Promise.all([...t.targets].map(async id => { const p = await person(id); return { id, name: p.name, cre: !!p.cre }; }));
    t.mentioner_users = await Promise.all([...t.mentioners].map(async ([id, name]) => ({ id, name, cre: !!(await person(id)).cre })));
    delete t.targets; delete t.mentioners;
  }
  return out;
}

// ---------------------------------------------------------------- trigger: interval (minutes, 0 = manual only) + "지금 가져오기"
export const pollMinutes = () => { const m = Number(getSetting('slack_poll_minutes', 1)); return Number.isFinite(m) ? m : 1; };
export const lastRunAt = () => getSetting('slack_last_run_at', null);

let busy = null;
// Sync every enabled channel once. Concurrent callers share the same run.
export function syncAll({ live = true } = {}) {
  if (busy) return busy;
  busy = (async () => {
    let added = 0;
    for (const ch of db.all('SELECT * FROM channels WHERE slack_sync = 1 AND archived = 0')) {
      try { added += await syncChannel(ch, { live }); } catch (e) { console.warn(`[slack] #${ch.name} 동기화 실패: ${e.message}`); }
    }
    setSetting('slack_last_run_at', now());
    return added;
  })().finally(() => { busy = null; });
  return busy;
}

let timer = null;
function schedule() {
  clearTimeout(timer); timer = null;
  const m = pollMinutes();
  if (!slackConfigured() || m <= 0) return;
  timer = setTimeout(async () => { try { await syncAll(); } finally { schedule(); } }, m * 60_000);
  timer.unref?.();
}
export function setPollMinutes(m) {
  if (!Number.isInteger(m) || m < 0 || m > MAX_POLL_MINUTES) fail(400, `가져오기 주기는 0~${MAX_POLL_MINUTES}분 사이의 정수여야 합니다.`);
  setSetting('slack_poll_minutes', m);
  schedule();
}
// Bump when convertText changes: messages imported earlier are re-converted once at the next start.
const CONVERT_VERSION = 5;
export function startSlackSync() {
  schedule();
  if (slackConfigured() && getSetting('slack_convert_version', 1) < CONVERT_VERSION) {
    refreshImported().then(() => setSetting('slack_convert_version', CONVERT_VERSION))
      .catch(e => console.warn(`[slack] 다시 변환 실패: ${e.message}`));
  }
}

// Re-read the import window of every enabled channel and refresh what was already imported.
export async function refreshImported() {
  let added = 0;
  for (const ch of db.all('SELECT * FROM channels WHERE slack_sync = 1 AND archived = 0')) added += await syncChannel(ch, { live: true, full: true });
  return added;
}
