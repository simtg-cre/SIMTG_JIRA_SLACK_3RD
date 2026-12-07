// Jira Cloud -> TeamHub project link. Settings > Jira 프로젝트 searches the site's projects
// (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN) and adds the picked ones as TeamHub projects (projects.jira_id).
import { db, now } from './db.js';
import { fail, HttpError } from './auth.js';

const base = () => (process.env.JIRA_BASE_URL || '').replace(/\/+$/, '');
const authHeader = () => 'Basic ' + Buffer.from(`${process.env.JIRA_EMAIL || ''}:${process.env.JIRA_API_TOKEN || ''}`).toString('base64');
export const jiraConfigured = () => !!(base() && process.env.JIRA_EMAIL && process.env.JIRA_API_TOKEN);

async function api(path, params = {}) {
  if (!jiraConfigured()) fail(400, 'Jira 연결 정보가 없습니다. .env에 JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN을 설정하세요.');
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== ''));
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try { res = await fetch(`${base()}${path}${qs.size ? '?' + qs : ''}`, { headers: { Authorization: authHeader(), Accept: 'application/json' } }); }
    catch { throw new HttpError(502, 'Jira 서버에 연결할 수 없습니다. JIRA_BASE_URL을 확인하세요.'); }
    if (res.status === 429) { await new Promise(r => setTimeout(r, (Number(res.headers.get('retry-after')) || 2) * 1000)); continue; }
    if (res.status === 401) throw new HttpError(502, 'Jira 인증에 실패했습니다. .env의 JIRA_EMAIL과 JIRA_API_TOKEN을 확인하세요.');
    if (res.status === 403) throw new HttpError(502, 'Jira 접근 권한이 없습니다.');
    if (!res.ok) throw new HttpError(502, `Jira API 오류 (${res.status})`);
    return res.json();
  }
  throw new HttpError(503, 'Jira API 호출 한도를 초과했습니다. 잠시 후 다시 시도하세요.');
}

// Who the token belongs to. Anonymous calls still "succeed" on some endpoints (with nothing visible),
// so this check runs first and turns a bad token into a clear error. Cached for 10 minutes.
let self = null;
async function myself() {
  if (self && Date.now() - self.at < 600e3) return self.me;
  const me = await api('/rest/api/3/myself');
  self = { at: Date.now(), me };
  return me;
}

const site = () => base().replace(/^https?:\/\//, '');
const toItem = (p, local) => ({
  jira_id: String(p.id), key: p.key, name: p.name,
  category: p.projectCategory?.name || '', lead: p.lead?.displayName || '',
  enabled: !!local?.jira_sync, project_id: local?.id || null,
});

// Projects matching q (key or name), plus the ones already added (always listed first).
export async function searchJiraProjects(q = '') {
  const me = await myself();
  const r = await api('/rest/api/3/project/search', { query: String(q).trim().slice(0, 80), maxResults: 50, orderBy: 'name', expand: 'lead' });
  const local = new Map(db.all('SELECT * FROM projects WHERE jira_id IS NOT NULL').map(p => [p.jira_id, p]));
  const found = (r.values || []).map(p => toItem(p, local.get(String(p.id))));
  const added = db.all('SELECT * FROM projects WHERE jira_sync = 1 ORDER BY name')
    .map(p => ({ jira_id: p.jira_id, key: p.key, name: p.name, category: '', lead: '', enabled: true, project_id: p.id }));
  return { site: site(), account: me.displayName || '', added, results: found, total: r.total ?? found.length };
}

// Add (or re-add) a Jira project as a TeamHub project, or take it out of the sidebar (kept archived).
export async function setJiraProject(jiraId, enabled, userId) {
  let p = db.get('SELECT * FROM projects WHERE jira_id = ?', jiraId);
  if (!enabled) {
    if (p) db.run('UPDATE projects SET jira_sync = 0, archived = 1 WHERE id = ?', p.id);
    return { project_id: p?.id || null };
  }
  const info = await api(`/rest/api/3/project/${encodeURIComponent(jiraId)}`);
  // A TeamHub project with the same key (made by hand before) is linked instead of duplicated.
  if (!p) {
    const same = db.get('SELECT * FROM projects WHERE key = ?', info.key);
    if (same?.jira_id) fail(409, `${info.key} 키를 쓰는 프로젝트가 이미 있습니다.`);
    if (same) { db.run('UPDATE projects SET jira_id = ? WHERE id = ?', String(info.id), same.id); p = same; }
  }
  if (!p) {
    const id = db.run(`INSERT INTO projects(key, name, description, visibility, lead_id, created_at, jira_id, jira_sync)
      VALUES(?, ?, ?, 'public', ?, ?, ?, 1)`, info.key, info.name.slice(0, 80), (info.description || '').slice(0, 2000), userId, now(), String(info.id)).id;
    db.run(`INSERT OR IGNORE INTO project_members(project_id, user_id, role) VALUES(?, ?, 'lead')`, id, userId);
    p = db.get('SELECT * FROM projects WHERE id = ?', id);
  } else {
    db.run('UPDATE projects SET jira_sync = 1, archived = 0, name = ? WHERE id = ?', info.name.slice(0, 80), p.id);
  }
  return { project_id: p.id, key: info.key, name: info.name };
}
