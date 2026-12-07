// Settings > 연동 > Jira 프로젝트 (#/settings/jira): search the Jira site's projects and add them to the Jira sidebar.
import { api } from '../api.js';
import { esc, toast, toastError, iconColor } from '../ui.js';
import { loadProjects, renderSidebar, go } from '../app.js';

const SEARCH = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>';

export function jiraPanel(box) {
  box.innerHTML = `<div class="card sk-card jp-card">
    <div class="card-head"><h3>Jira 프로젝트</h3><span class="sk-team" data-site></span><span class="grow"></span>
      <label class="jp-search">${SEARCH}<input data-q type="search" placeholder="프로젝트 이름 또는 키" aria-label="Jira 프로젝트 검색" autocomplete="off"></label></div>
    <div data-body><ul class="sk-list">${'<li class="sk-row sk-skel"><span></span><span></span></li>'.repeat(4)}</ul></div>
  </div>`;
  const body = box.querySelector('[data-body]'), qIn = box.querySelector('[data-q]');
  let data = null, seq = 0, timer = null;

  const hl = (t) => {
    const q = qIn.value.trim().toLowerCase(), i = q ? t.toLowerCase().indexOf(q) : -1;
    return i < 0 ? esc(t) : `${esc(t.slice(0, i))}<mark class="sm-hl">${esc(t.slice(i, i + q.length))}</mark>${esc(t.slice(i + q.length))}`;
  };
  const row = (p) => `<li class="sk-row ${p.enabled ? 'on' : ''}" data-jid="${esc(p.jira_id)}">
      <span class="sk-ico jp-key" style="--ic:${iconColor(p.key)}">${esc(p.key.slice(0, 2))}</span>
      <div class="sk-main">
        ${p.enabled && p.project_id
          ? `<button type="button" class="sk-name" data-open="${p.project_id}">${hl(p.name)}</button>`
          : `<span class="sk-name">${hl(p.name)}</span>`}
        <span class="sk-desc">${[hl(p.key), esc(p.category), p.lead ? esc(p.lead) : ''].filter(Boolean).join(' / ')}</span>
      </div>
      <label class="switch" title="${p.enabled ? '사이드바에서 빼기' : '사이드바에 추가'}"><input type="checkbox" data-toggle ${p.enabled ? 'checked' : ''} aria-label="${esc(p.name)} 추가"><span></span></label>
    </li>`;
  const section = (title, items, n) => `<div class="jp-sec"><h4>${title}<b>${n ?? items.length}</b></h4><ul class="sk-list">${items.map(row).join('')}</ul></div>`;

  const draw = () => {
    box.querySelector('[data-site]').textContent = data.site || '';
    const addedIds = new Set(data.added.map(p => p.jira_id));
    const rest = data.results.filter(p => !addedIds.has(p.jira_id));
    // Added projects keep the details (category / lead) the search returned for them.
    const byId = new Map(data.results.map(p => [p.jira_id, p]));
    const added = data.added.map(p => ({ ...p, ...(byId.get(p.jira_id) || {}), enabled: true, project_id: p.project_id }));
    body.innerHTML = (added.length ? section('추가한 프로젝트', added) : '')
      + (rest.length ? section(qIn.value.trim() ? '검색 결과' : '모든 프로젝트', rest) : `<div class="jp-empty">${qIn.value.trim() ? '검색 결과가 없습니다.' : '프로젝트가 없습니다.'}</div>`);
  };
  const load = async () => {
    const my = ++seq;
    try {
      const r = await api.get(`/admin/jira/projects?q=${encodeURIComponent(qIn.value.trim())}`);
      if (my !== seq) return; // a newer search is on its way
      data = r; draw();
    } catch (e) {
      if (my !== seq) return;
      body.innerHTML = `<ul class="sk-list"><li class="sk-row sk-error">${esc(e.message)}</li></ul>`;
    }
  };
  qIn.oninput = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
  qIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); load(); } };

  body.onclick = (e) => { const o = e.target.closest('[data-open]'); if (o) go(`#/project/${o.dataset.open}/board`); };
  body.onchange = async (e) => {
    const input = e.target.closest('[data-toggle]'); if (!input) return;
    const li = input.closest('[data-jid]'), jid = li.dataset.jid;
    const p = [...data.added, ...data.results].find(x => x.jira_id === jid);
    const enabled = input.checked;
    input.disabled = true; li.classList.add('busy');
    try {
      await api.put(`/admin/jira/projects/${encodeURIComponent(jid)}`, { enabled });
      toast(enabled ? `${p.name} 프로젝트를 추가했습니다.` : `${p.name} 프로젝트를 사이드바에서 뺐습니다.`, 'ok');
      await loadProjects(); renderSidebar();
      await load();
    } catch (err) {
      input.checked = !enabled; input.disabled = false; li.classList.remove('busy');
      toastError(err);
    }
  };
  load();
}
