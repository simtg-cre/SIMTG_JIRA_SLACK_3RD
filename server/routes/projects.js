import { Router } from 'express';
import { db, now } from '../db.js';
import { h, fail, requirePerm, audit } from '../auth.js';
import { projectAccess } from '../permissions.js';
import { systemMessage, queryIssues } from '../services.js';
import { joinRoom, toProject, notify } from '../realtime.js';

const r = Router();

export function loadProject(req, id, need = 'read') {
  const p = db.get('SELECT * FROM projects WHERE id = ?', Number(id));
  if (!p) fail(404, '프로젝트를 찾을 수 없습니다.');
  const acc = projectAccess(req.user, p);
  if (!acc.read) fail(404, '프로젝트를 찾을 수 없습니다.');
  if (need === 'write' && !acc.write) fail(403, '이 프로젝트에 쓰기 권한이 없습니다.');
  if (need === 'manage' && !acc.manage) fail(403, '프로젝트 관리 권한이 없습니다.');
  return { ...p, access: acc };
}

function summary(p, user) {
  const counts = db.all('SELECT status, COUNT(*) c FROM issues WHERE project_id = ? GROUP BY status', p.id);
  const acc = projectAccess(user, p);
  return {
    ...p, archived: !!p.archived, access: acc,
    counts: Object.fromEntries(counts.map(c => [c.status, c.c])),
    member_count: db.get('SELECT COUNT(*) c FROM project_members WHERE project_id = ?', p.id).c,
  };
}

r.get('/', (req, res) => {
  const all = db.all('SELECT * FROM projects ORDER BY archived, name');
  res.json(all.filter(p => projectAccess(req.user, p).read).map(p => summary(p, req.user)));
});

r.post('/', requirePerm('project.create'), h(async (req, res) => {
  const { key, name, description = '', visibility = 'public', create_channel = true } = req.body || {};
  const K = String(key || '').toUpperCase().trim();
  if (!/^[A-Z][A-Z0-9]{1,9}$/.test(K)) fail(400, '프로젝트 키는 영문 대문자로 시작하는 2~10자(영문/숫자)여야 합니다.');
  if (!String(name || '').trim()) fail(400, '프로젝트 이름을 입력하세요.');
  if (db.get('SELECT 1 FROM projects WHERE key = ?', K)) fail(409, '이미 사용 중인 프로젝트 키입니다.');
  const t = now();
  const result = db.tx(() => {
    let channelId = null;
    if (create_channel) {
      let cname = K.toLowerCase();
      if (db.get(`SELECT 1 FROM channels WHERE name = ? AND type <> 'dm'`, cname)) cname = `${cname}-project`;
      if (!db.get(`SELECT 1 FROM channels WHERE name = ? AND type <> 'dm'`, cname)) {
        channelId = db.run(`INSERT INTO channels(name, type, topic, created_by, created_at) VALUES(?, ?, ?, ?, ?)`,
          cname, visibility === 'private' ? 'private' : 'public', `${name} 프로젝트 채널 / 이슈 알림 연동`, req.user.id, t).id;
        db.run(`INSERT INTO channel_members(channel_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)`, channelId, req.user.id, t);
      }
    }
    const pid = db.run(`INSERT INTO projects(key, name, description, visibility, lead_id, channel_id, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)`,
      K, name.trim().slice(0, 80), description, visibility === 'private' ? 'private' : 'public', req.user.id, channelId, t).id;
    db.run(`INSERT INTO project_members(project_id, user_id, role) VALUES(?, ?, 'lead')`, pid, req.user.id);
    return { pid, channelId };
  });
  if (result.channelId) await joinRoom(req.user.id, `channel:${result.channelId}`);
  audit(req, 'project.create', K);
  res.status(201).json(summary(db.get('SELECT * FROM projects WHERE id = ?', result.pid), req.user));
}));

r.get('/:id', h((req, res) => {
  const p = loadProject(req, req.params.id);
  res.json({
    ...summary(p, req.user),
    members: db.all('SELECT user_id, role FROM project_members WHERE project_id = ?', p.id),
    sprints: db.all(`SELECT * FROM sprints WHERE project_id = ? ORDER BY CASE state WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, id`, p.id),
    channel: p.channel_id ? db.get('SELECT id, name, type FROM channels WHERE id = ?', p.channel_id) : null,
  });
}));

r.patch('/:id', h((req, res) => {
  const p = loadProject(req, req.params.id, 'manage');
  const { name, description, visibility, lead_id, channel_id, archived } = req.body || {};
  if (channel_id) {
    const ch = db.get(`SELECT * FROM channels WHERE id = ? AND type <> 'dm'`, channel_id);
    if (!ch) fail(400, '채널을 찾을 수 없습니다.');
  }
  db.run(`UPDATE projects SET name = COALESCE(?, name), description = COALESCE(?, description), visibility = COALESCE(?, visibility),
    lead_id = COALESCE(?, lead_id), channel_id = CASE WHEN ? THEN ? ELSE channel_id END, archived = COALESCE(?, archived) WHERE id = ?`,
    name?.trim() || null, description ?? null, ['public', 'private'].includes(visibility) ? visibility : null,
    lead_id || null, channel_id !== undefined, channel_id || null, archived === undefined ? null : !!archived, p.id);
  if (lead_id) db.run(`INSERT INTO project_members(project_id, user_id, role) VALUES(?, ?, 'lead') ON CONFLICT DO UPDATE SET role = 'lead'`, p.id, lead_id);
  if (channel_id && channel_id !== p.channel_id) systemMessage(channel_id, `이 채널이 프로젝트 ${p.key}(${p.name})의 알림 채널로 연결되었습니다.`);
  audit(req, 'project.update', p.key, req.body);
  toProject(p.id, 'project:updated', { id: p.id });
  res.json(summary(db.get('SELECT * FROM projects WHERE id = ?', p.id), req.user));
}));

r.delete('/:id', requirePerm('project.manage_all'), h((req, res) => {
  const p = loadProject(req, req.params.id, 'manage');
  db.run('DELETE FROM projects WHERE id = ?', p.id);
  audit(req, 'project.delete', p.key);
  res.json({ ok: true });
}));

// ---- members
r.put('/:id/members', h((req, res) => {
  const p = loadProject(req, req.params.id, 'manage');
  const { user_id, role = 'member' } = req.body || {};
  if (!['lead', 'member', 'viewer'].includes(role)) fail(400, '잘못된 역할입니다.');
  const u = db.get('SELECT id, display_name FROM users WHERE id = ? AND active = 1', user_id);
  if (!u) fail(404, '사용자를 찾을 수 없습니다.');
  const existed = db.get('SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?', p.id, u.id);
  db.run(`INSERT INTO project_members(project_id, user_id, role) VALUES(?, ?, ?) ON CONFLICT DO UPDATE SET role = excluded.role`, p.id, u.id, role);
  if (!existed) notify(u.id, { actorId: req.user.id, type: 'project', title: `${p.name} 프로젝트에 추가되었습니다`, link: `#/project/${p.id}/board` });
  audit(req, 'project.member', p.key, { user_id: u.id, role });
  res.json({ ok: true });
}));

r.delete('/:id/members/:uid', h((req, res) => {
  const p = loadProject(req, req.params.id, 'manage');
  if (Number(req.params.uid) === p.lead_id) fail(400, '프로젝트 리드는 제거할 수 없습니다. 먼저 리드를 변경하세요.');
  db.run('DELETE FROM project_members WHERE project_id = ? AND user_id = ?', p.id, Number(req.params.uid));
  audit(req, 'project.member_remove', p.key, { user_id: req.params.uid });
  res.json({ ok: true });
}));

// ---- sprints
r.post('/:id/sprints', h((req, res) => {
  const p = loadProject(req, req.params.id, 'manage');
  const n = db.get('SELECT COUNT(*) c FROM sprints WHERE project_id = ?', p.id).c + 1;
  const { name = `${p.key} 스프린트 ${n}`, goal = '', start_date = null, end_date = null } = req.body || {};
  const id = db.run('INSERT INTO sprints(project_id, name, goal, start_date, end_date, created_at) VALUES(?, ?, ?, ?, ?, ?)',
    p.id, name, goal, start_date, end_date, now()).id;
  toProject(p.id, 'project:updated', { id: p.id });
  res.status(201).json(db.get('SELECT * FROM sprints WHERE id = ?', id));
}));

r.patch('/:id/sprints/:sid', h((req, res) => {
  const p = loadProject(req, req.params.id, 'manage');
  const s = db.get('SELECT * FROM sprints WHERE id = ? AND project_id = ?', Number(req.params.sid), p.id);
  if (!s) fail(404, '스프린트를 찾을 수 없습니다.');
  const { name, goal, start_date, end_date, state } = req.body || {};
  if (state === 'active' && s.state !== 'active') {
    if (db.get(`SELECT 1 FROM sprints WHERE project_id = ? AND state = 'active'`, p.id)) fail(400, '이미 진행 중인 스프린트가 있습니다.');
    db.run(`UPDATE sprints SET state = 'active', start_date = COALESCE(start_date, ?) WHERE id = ?`, now().slice(0, 10), s.id);
    systemMessage(p.channel_id, `🏃 스프린트 "${s.name}"이(가) 시작되었습니다.${s.goal ? ` 목표: ${s.goal}` : ''}`);
  } else if (state === 'closed' && s.state !== 'closed') {
    const open = db.get(`SELECT COUNT(*) c FROM issues WHERE sprint_id = ? AND status NOT IN ('done','drop')`, s.id).c;
    const done = db.get(`SELECT COUNT(*) c FROM issues WHERE sprint_id = ? AND status = 'done'`, s.id).c;
    db.run(`UPDATE issues SET sprint_id = NULL WHERE sprint_id = ? AND status NOT IN ('done','drop')`, s.id); // unfinished -> backlog
    db.run(`UPDATE sprints SET state = 'closed', end_date = COALESCE(end_date, ?) WHERE id = ?`, now().slice(0, 10), s.id);
    systemMessage(p.channel_id, `✅ 스프린트 "${s.name}" 완료: 완료 ${done}건, 백로그로 이동 ${open}건`);
  }
  db.run('UPDATE sprints SET name = COALESCE(?, name), goal = COALESCE(?, goal), start_date = COALESCE(?, start_date), end_date = COALESCE(?, end_date) WHERE id = ?',
    name || null, goal ?? null, start_date || null, end_date || null, s.id);
  toProject(p.id, 'project:updated', { id: p.id });
  toProject(p.id, 'issues:refresh', { project_id: p.id });
  res.json(db.get('SELECT * FROM sprints WHERE id = ?', s.id));
}));

r.delete('/:id/sprints/:sid', h((req, res) => {
  const p = loadProject(req, req.params.id, 'manage');
  db.run('DELETE FROM sprints WHERE id = ? AND project_id = ?', Number(req.params.sid), p.id);
  toProject(p.id, 'project:updated', { id: p.id });
  toProject(p.id, 'issues:refresh', { project_id: p.id });
  res.json({ ok: true });
}));

// ---- reports
r.get('/:id/report', h((req, res) => {
  const p = loadProject(req, req.params.id);
  const issues = queryIssues('i.project_id = ?', [p.id], 'i.id', 5000);
  const by = (f) => issues.reduce((a, i) => { const k = i[f] ?? 'none'; a[k] = (a[k] || 0) + 1; return a; }, {});
  // created vs resolved over the last 14 days
  const days = [...Array(14)].map((_, k) => new Date(Date.now() - (13 - k) * 864e5).toISOString().slice(0, 10));
  const trend = days.map(d => ({
    date: d,
    created: issues.filter(i => i.created_at.slice(0, 10) === d).length,
    resolved: issues.filter(i => i.resolved_at?.slice(0, 10) === d).length,
  }));
  res.json({ by_status: by('status'), by_type: by('type'), by_priority: by('priority'), by_assignee: by('assignee_id'), trend, total: issues.length });
}));

export default r;
