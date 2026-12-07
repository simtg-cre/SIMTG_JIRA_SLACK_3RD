// SQLite storage using Node's built-in node:sqlite (no native build needed).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });

const raw = new DatabaseSync(path.join(config.dataDir, 'teamhub.db'));
raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// node:sqlite only accepts null/number/bigint/string/Buffer — normalise everything else.
function clean(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (v !== null && typeof v === 'object' && !(v instanceof Uint8Array)) return JSON.stringify(v);
  return v;
}
function args(params) {
  if (params.length === 1 && params[0] && typeof params[0] === 'object' && !Array.isArray(params[0]) && !(params[0] instanceof Uint8Array)) {
    const o = {};
    for (const [k, v] of Object.entries(params[0])) o[k] = clean(v);
    return [o];
  }
  return params.map(clean);
}

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) { s = raw.prepare(sql); cache.set(sql, s); }
  return s;
}

export const db = {
  get: (sql, ...p) => stmt(sql).get(...args(p)),
  all: (sql, ...p) => stmt(sql).all(...args(p)),
  run: (sql, ...p) => {
    const r = stmt(sql).run(...args(p));
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  },
  exec: (sql) => raw.exec(sql),
  tx(fn) {
    raw.exec('BEGIN');
    try { const r = fn(); raw.exec('COMMIT'); return r; }
    catch (e) { raw.exec('ROLLBACK'); throw e; }
  },
};

export const now = () => new Date().toISOString();

// ---------------------------------------------------------------- schema
db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  title TEXT DEFAULT '',
  color TEXT DEFAULT '#4f46e5',
  status_text TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  token_version INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT NOT NULL, permission TEXT NOT NULL,
  PRIMARY KEY (role, permission)
);

CREATE TABLE IF NOT EXISTS user_permissions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  granted INTEGER NOT NULL,           -- 1 = grant, 0 = explicitly revoke
  granted_by INTEGER, created_at TEXT,
  PRIMARY KEY (user_id, permission)
);

CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  type TEXT NOT NULL DEFAULT 'public',   -- public | private | dm
  topic TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  dm_key TEXT UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_members (
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',   -- owner | member
  last_read_id INTEGER NOT NULL DEFAULT 0,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  parent_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'user',      -- user | system
  meta TEXT,
  edited_at TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_parent ON messages(parent_id);

CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public',  -- public | private
  lead_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  channel_id INTEGER REFERENCES channels(id) ON DELETE SET NULL,
  issue_seq INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_members (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',   -- lead | member | viewer
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS sprints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  goal TEXT DEFAULT '',
  state TEXT NOT NULL DEFAULT 'planned',  -- planned | active | closed
  start_date TEXT, end_date TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'task',       -- epic | story | task | bug | subtask
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo',     -- backlog | todo | in_progress | review | done
  priority TEXT NOT NULL DEFAULT 'medium', -- highest | high | medium | low | lowest
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  parent_id INTEGER REFERENCES issues(id) ON DELETE SET NULL,
  sprint_id INTEGER REFERENCES sprints(id) ON DELETE SET NULL,
  labels TEXT DEFAULT '',
  story_points INTEGER,
  due_date TEXT,
  sort_order REAL NOT NULL DEFAULT 0,
  source_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (project_id, number)
);
CREATE INDEX IF NOT EXISTS idx_issues_project ON issues(project_id, status);
CREATE INDEX IF NOT EXISTS idx_issues_assignee ON issues(assignee_id);

CREATE TABLE IF NOT EXISTS issue_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  edited_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS issue_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  field TEXT NOT NULL,
  old_value TEXT, new_value TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS issue_watchers (
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (issue_id, user_id)
);

-- Emoji reactions on an issue (comment_id = 0) or on one of its comments.
CREATE TABLE IF NOT EXISTS issue_reactions (
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  comment_id INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  PRIMARY KEY (issue_id, comment_id, user_id, emoji)
);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  issue_id INTEGER REFERENCES issues(id) ON DELETE CASCADE,
  message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  stored_name TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime TEXT, size INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT DEFAULT '',
  link TEXT DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read);

-- Per-user favorites (starred channels / projects), shown at the top of the sidebar.
CREATE TABLE IF NOT EXISTS favorites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id INTEGER REFERENCES channels(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fav_channel ON favorites(user_id, channel_id) WHERE channel_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_fav_project ON favorites(user_id, project_id) WHERE project_id IS NOT NULL;

-- Per-user CRE engineer marks for Slack people; overrides the Slack profile title guess (cre = 1 / 0).
CREATE TABLE IF NOT EXISTS slack_cre (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slack_user TEXT NOT NULL,
  cre INTEGER NOT NULL,
  PRIMARY KEY (user_id, slack_user)
);

-- Per-user starred messages ("나와 관련된 글" cards marked so they are not forgotten).
CREATE TABLE IF NOT EXISTS starred_messages (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, message_id)
);

-- Per-user note + reminder on a message ("나와 관련된 글" cards). reminded = 1 once the reminder fired.
CREATE TABLE IF NOT EXISTS message_notes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  remind_at TEXT,
  reminded INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, message_id)
);

-- Per-user tracking of a thread in "나와 관련된 글": when I last saw it (new-reply count) and whether it is resolved.
CREATE TABLE IF NOT EXISTS thread_state (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  seen_at TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolved_at TEXT,
  PRIMARY KEY (user_id, message_id)
);
-- Per-user tags on a thread (customer, topic…), for filtering.
CREATE TABLE IF NOT EXISTS thread_tags (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (user_id, message_id, tag)
);

-- Per-user cards removed from the "나와 관련된 글" list (restorable from the 숨김 tab).
CREATE TABLE IF NOT EXISTS hidden_messages (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, message_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  ip TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
`);

// Columns added after the first release (CREATE TABLE IF NOT EXISTS does not add them to an existing DB).
for (const [table, col, def] of [
  ['users', 'status_emoji', "TEXT DEFAULT ''"],      // emoji shown before the status message
  ['users', 'status_presets', "TEXT DEFAULT '[]'"],  // the user's own saved statuses [{ emoji, text }]
  ['users', 'avatar_file_id', 'INTEGER'],            // profile picture (attachments.id)
  ['channels', 'slack_id', 'TEXT'],                  // Slack channel mirrored into this one (server/slack.js)
  ['channels', 'slack_sync', 'INTEGER NOT NULL DEFAULT 0'],
  ['channels', 'slack_last_ts', 'TEXT'],
  ['channels', 'slack_synced_at', 'TEXT'],
  ['channels', 'slack_scope', "TEXT NOT NULL DEFAULT 'all'"], // all: whole conversation / mine: only threads by or mentioning the user
  ['users', 'slack_user_id', 'TEXT'],                // linked Slack account ("나와 관련된 글")
  ['messages', 'slack_ts', 'TEXT'],                  // Slack message ts, for de-duplication
]) {
  if (!db.all(`PRAGMA table_info(${table})`).some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_slack_ts ON messages(channel_id, slack_ts) WHERE slack_ts IS NOT NULL');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_slack_id ON channels(slack_id) WHERE slack_id IS NOT NULL');
// Forced password change was removed: clear any leftover flags.
db.run('UPDATE users SET must_change_password = 0 WHERE must_change_password <> 0');

// ---------------------------------------------------------------- seed
export function getSetting(key, fallback = null) {
  const r = db.get('SELECT value FROM settings WHERE key = ?', key);
  return r ? JSON.parse(r.value) : fallback;
}
export function setSetting(key, value) {
  db.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

export function seed(defaultRolePerms) {
  if (getSetting('seeded')) return null;
  let adminPassword = config.adminPassword;
  let generated = false;
  if (!adminPassword) { adminPassword = crypto.randomBytes(9).toString('base64url'); generated = true; }

  db.tx(() => {
    setSetting('site_name', 'TeamHub');
    for (const [role, perms] of Object.entries(defaultRolePerms)) {
      for (const p of perms) db.run('INSERT OR IGNORE INTO role_permissions(role, permission) VALUES(?, ?)', role, p);
    }
    const t = now();
    const admin = db.run(
      `INSERT INTO users(username, email, display_name, password_hash, role, title, color, must_change_password, created_at)
       VALUES(?, ?, ?, ?, 'admin', '시스템 관리자', '#dc2626', ?, ?)`,
      'admin', null, '관리자', bcrypt.hashSync(adminPassword, 10), 0, t);

    // Starter workspace content
    const general = db.run(`INSERT INTO channels(name, type, topic, created_by, created_at) VALUES('general', 'public', '전사 공지 및 자유 대화', ?, ?)`, admin.id, t);
    const dev = db.run(`INSERT INTO channels(name, type, topic, created_by, created_at) VALUES('demo-project', 'public', 'DEMO 프로젝트 이슈 알림이 이 채널로 연동됩니다', ?, ?)`, admin.id, t);
    for (const c of [general.id, dev.id]) db.run(`INSERT INTO channel_members(channel_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)`, c, admin.id, t);

    const proj = db.run(`INSERT INTO projects(key, name, description, visibility, lead_id, channel_id, created_at)
      VALUES('DEMO', '데모 프로젝트', 'TeamHub 사용법을 익히기 위한 샘플 프로젝트입니다.', 'public', ?, ?, ?)`, admin.id, dev.id, t);
    db.run(`INSERT INTO project_members(project_id, user_id, role) VALUES(?, ?, 'lead')`, proj.id, admin.id);
    const samples = [
      ['epic', 'TeamHub 도입', 'in_progress', 'high'],
      ['story', '팀원 계정 만들기 (관리자 > 사용자)', 'todo', 'high'],
      ['task', '프로젝트 채널에서 /issue 명령으로 이슈 만들어 보기', 'todo', 'medium'],
      ['bug', '샘플 버그: 보드에서 드래그 앤 드롭으로 상태 바꿔보기', 'review', 'highest'],
      ['task', '권한 설정 검토 (관리자 > 역할 및 권한)', 'done', 'low'],
    ];
    samples.forEach(([type, title, status, priority], i) => {
      db.run(`INSERT INTO issues(project_id, number, type, title, status, priority, reporter_id, assignee_id, sort_order, created_at, updated_at, resolved_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, proj.id, i + 1, type, title, status, priority, admin.id, admin.id, (i + 1) * 1000, t, t, status === 'done' ? t : null);
    });
    db.run('UPDATE projects SET issue_seq = ? WHERE id = ?', samples.length, proj.id);
    db.run(`INSERT INTO messages(channel_id, user_id, body, kind, created_at) VALUES(?, NULL, ?, 'system', ?)`, general.id,
      'TeamHub에 오신 것을 환영합니다! 👋 DEMO-1 처럼 이슈 키를 입력하면 자동으로 링크됩니다.', t);
    setSetting('seeded', true);
  });

  if (generated) {
    fs.writeFileSync(path.join(config.dataDir, 'initial-admin-password.txt'),
      `username: admin\npassword: ${adminPassword}\n(첫 로그인 후 비밀번호를 변경하고 이 파일을 삭제하세요)\n`);
  }
  return { username: 'admin', generated, file: generated ? path.join(config.dataDir, 'initial-admin-password.txt') : null };
}
