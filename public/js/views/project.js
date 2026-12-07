import { starButton } from '../favorites.js';
import { api } from '../api.js';
import { store } from '../store.js';
import {
  $, $$, esc, el, modal, toast, toastError, confirmDialog, menu, pickUser, avatar, userName,
  statusBadge, typeIcon, prioIcon, fmtDate, ago, hydrateIssueChips, invalidateIssue, reduceMotion, swapIn,
} from '../ui.js';
import { issueTable, bindIssueTable, openCreateIssue } from './issue.js';
import { loadProjects, loadChannels, renderSidebar, go } from '../app.js';
import { getQuery, queryUpdater } from '../router.js';

// ---------------------------------------------------------------- list & create
export async function renderProjects(root) {
  await loadProjects();
  const list = [...store.projects.values()];
  // Search + visibility filter, both kept in the URL (?q=&vis=) so back/forward and shared links restore them.
  const VIS = [['', '전체'], ['public', '공개'], ['private', '비공개'], ['mine', '내가 관리']];
  let q = getQuery().get('q') || '', vis = getQuery().get('vis') || '';
  if (!VIS.some(([k]) => k === vis)) vis = '';
  const syncUrl = queryUpdater(() => ({ q, vis }));
  const chName = (p) => { const ch = p.channel_id && store.channels.get(p.channel_id); return ch ? ch.name : ''; };
  const hay = (p) => `${p.name} ${p.key} ${p.description || ''} ${userName(p.lead_id)} ${chName(p)}`.toLowerCase();
  // escape first, then wrap matches (the needle is escaped the same way so offsets line up)
  const hl = (s) => {
    const t = esc(s); const n = esc(q.trim()); if (!n) return t;
    return t.replace(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `<mark class="hl">${m}</mark>`);
  };
  root.innerHTML = `<div class="page">
    <div class="page-head"><h1 class="grow">프로젝트</h1>${store.can('project.create') ? '<button class="btn primary" data-new>＋ 프로젝트 만들기</button>' : ''}</div>
    <div class="card">
      <div class="card-head wrap proj-tools">
        <label class="proj-search">
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>
          <input type="search" data-q placeholder="이름, 키, 설명, 리드, 채널 검색" aria-label="프로젝트 검색" autocomplete="off">
          <kbd>/</kbd>
        </label>
        <div class="proj-chips" role="radiogroup" aria-label="공개 범위">${VIS.map(([k, l]) => `<button type="button" role="radio" class="chip" data-vis="${k}">${l}</button>`).join('')}</div>
        <span class="grow"></span>
        <span class="faint small" data-count></span>
      </div>
      <div style="overflow-x:auto"><table class="tbl"><thead><tr><th>이름</th><th>키</th><th>리드</th><th>공개</th><th>연동 채널</th><th>진행률</th><th>내 권한</th></tr></thead><tbody data-rows></tbody></table></div>
    </div></div>`;
  const qIn = $('[data-q]', root), rows = $('[data-rows]', root);
  qIn.value = q;
  const draw = () => {
    const n = q.trim().toLowerCase();
    const f = list.filter(p => (!n || hay(p).includes(n)) &&
      (!vis || (vis === 'mine' ? p.access.manage : p.visibility === vis)));
    $$('[data-vis]', root).forEach(b => { const on = b.dataset.vis === vis; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    $('[data-count]', root).textContent = n || vis ? `${f.length} / ${list.length}개` : `${list.length}개`;
    rows.innerHTML = f.map(p => {
      const total = Object.values(p.counts).reduce((a, b) => a + b, 0); const done = p.counts.done || 0;
      const ch = chName(p);
      return `<tr class="clickable" data-pid="${p.id}"><td><b>${hl(p.name)}</b> ${p.archived ? '<span class="pill">보관됨</span>' : ''}<div class="faint small ellipsis" style="max-width:380px">${hl(p.description || '')}</div></td>
        <td class="mono">${hl(p.key)}</td><td><span class="row">${avatar(p.lead_id, 'sm')}<span class="small">${hl(userName(p.lead_id))}</span></span></td>
        <td>${p.visibility === 'private' ? '🔒 비공개' : '공개'}</td><td class="small">${ch ? `#${hl(ch)}` : (p.channel_id ? '연결됨' : '<span class="faint">없음</span>')}</td>
        <td style="min-width:140px"><div class="progress"><div style="width:${total ? Math.round(done / total * 100) : 0}%"></div></div><span class="faint small">${done}/${total}</span></td>
        <td class="small">${p.access.manage ? '관리' : p.access.write ? '쓰기' : '읽기'}</td></tr>`;
    }).join('') || (list.length
      ? `<tr><td colspan="7"><div class="empty">${n ? `'${esc(q.trim())}'에 맞는 프로젝트가 없습니다.` : '조건에 맞는 프로젝트가 없습니다.'} <button type="button" class="btn sm" data-clear>검색 초기화</button></div></td></tr>`
      : '<tr><td colspan="7"><div class="empty">접근 가능한 프로젝트가 없습니다.</div></td></tr>');
  };
  draw();
  qIn.oninput = () => { q = qIn.value; syncUrl('type'); draw(); };
  qIn.onkeydown = (e) => {
    if (e.key === 'Escape' && qIn.value) { e.stopPropagation(); q = qIn.value = ''; syncUrl(); draw(); }
    if (e.key === 'Enter') { const first = $('[data-pid]', rows); if (first) go(`#/project/${first.dataset.pid}/board`); }
  };
  // "/" focuses the search box unless the user is already typing somewhere
  const onSlash = (e) => {
    if (!root.isConnected) return document.removeEventListener('keydown', onSlash);
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.target.closest('input, textarea, select, [contenteditable]')) { e.preventDefault(); qIn.focus(); qIn.select(); }
  };
  document.addEventListener('keydown', onSlash);
  root.onclick = (e) => {
    if (e.target.closest('[data-new]')) return openCreateProject();
    const v = e.target.closest('[data-vis]');
    if (v) { vis = v.dataset.vis; syncUrl(); draw(); return; }
    if (e.target.closest('[data-clear]')) { q = qIn.value = ''; vis = ''; syncUrl(); draw(); qIn.focus(); return; }
    const tr = e.target.closest('[data-pid]'); if (tr) go(`#/project/${tr.dataset.pid}/board`);
  };
  const cleanup = () => document.removeEventListener('keydown', onSlash);
  cleanup.update = (_, qs) => { // back/forward between query states of this page
    q = qs.get('q') || ''; vis = qs.get('vis') || ''; if (!VIS.some(([k]) => k === vis)) vis = '';
    qIn.value = q; draw(); return true;
  };
  return cleanup;
}

export function openCreateProject() {
  if (!store.can('project.create')) return toast('프로젝트 생성 권한이 없습니다.', 'error');
  const form = el(`<form class="col" style="gap:12px">
    <label class="field">프로젝트 이름 *<input class="input" name="name" required maxlength="80" autofocus placeholder="웹사이트 리뉴얼"></label>
    <label class="field">프로젝트 키 *<input class="input mono" name="key" required pattern="[A-Za-z][A-Za-z0-9]{1,9}" maxlength="10" placeholder="WEB" style="text-transform:uppercase"></label>
    <label class="field">설명<textarea class="input" name="description" rows="3"></textarea></label>
    <label class="field">공개 범위<select class="input" name="visibility"><option value="public">공개 — 모든 사용자가 보고 기여 가능</option><option value="private">비공개 — 프로젝트 멤버만</option></select></label>
    <label class="check"><input type="checkbox" name="create_channel" checked> 프로젝트 전용 채널을 만들고 이슈 알림을 연동</label>
  </form>`);
  const name = $('[name=name]', form), key = $('[name=key]', form);
  let keyTouched = false;
  key.oninput = () => { keyTouched = true; };
  name.oninput = () => {
    if (keyTouched) return;
    const ascii = name.value.replace(/[^A-Za-z0-9 ]/g, '').trim();
    key.value = (ascii.split(/\s+/).length > 1 ? ascii.split(/\s+/).map(w => w[0]).join('') : ascii.slice(0, 4)).toUpperCase().slice(0, 10);
  };
  const m = modal({ title: '프로젝트 만들기', body: form, foot: '<button class="btn" data-close>취소</button><button class="btn primary" data-ok>만들기</button>' });
  const submit = async () => {
    if (!form.reportValidity()) return;
    const d = Object.fromEntries(new FormData(form));
    try {
      const p = await api.post('/projects', { ...d, key: d.key.toUpperCase(), create_channel: !!d.create_channel });
      await Promise.all([loadProjects(), loadChannels()]);
      renderSidebar(); m.close(); toast(`${p.name} 프로젝트가 생성되었습니다.`, 'ok');
      go(`#/project/${p.id}/board`);
    } catch (e) { toastError(e); }
  };
  $('[data-ok]', m.el).onclick = submit;
  form.onsubmit = (e) => { e.preventDefault(); submit(); };
}

// ---------------------------------------------------------------- project page
export async function renderProject(root, id, tab = 'board') {
  const pid = Number(id);
  let project = await api.get(`/projects/${pid}`);
  store.projects.set(pid, { ...store.projects.get(pid), ...project });
  const tabs = [['board', '보드'], ['backlog', '백로그/스프린트'], ['list', '이슈 목록'], ['report', '리포트'], ...(project.access.manage ? [['settings', '설정']] : [])];
  if (!tabs.find(t => t[0] === tab)) tab = 'board';
  root.innerHTML = `<div class="page">
    <div class="page-head">
      <div class="grow"><div class="faint small">프로젝트 / <span class="mono">${esc(project.key)}</span> ${project.visibility === 'private' ? '/ 🔒 비공개' : ''} ${project.archived ? '/ 보관됨' : ''}</div><div class="row" style="gap:6px"><h1>${esc(project.name)}</h1>${starButton('project', pid, { cls: 'btn ghost icon' })}</div></div>
      ${project.channel ? `<a class="btn" href="#/channel/${project.channel.id}">💬 #${esc(project.channel.name)}</a>` : ''}
      ${store.can('issue.create') && project.access.write ? '<button class="btn primary" data-create>＋ 이슈 만들기</button>' : ''}
    </div>
    <div class="tabs">${tabs.map(([k, l]) => `<a href="#/project/${pid}/${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}</div>
    <div data-tab></div></div>`;
  $('[data-create]', root)?.addEventListener('click', () => openCreateIssue({ project_id: pid }));
  let box = $('[data-tab]', root);
  const views = { board: renderBoard, backlog: renderBacklog, list: renderList, report: renderReport, settings: renderSettings };
  const refreshProject = async () => { project = await api.get(`/projects/${pid}`); return project; };
  let inner = await views[tab](box, project, refreshProject);
  let seq = 0;
  const cleanup = () => inner?.();
  cleanup.update = async ([nid, ntab = 'board'], qs) => {
    if (Number(nid) !== pid) return false;
    if (!tabs.find(t => t[0] === ntab)) ntab = 'board';
    // Same tab, different query (filters): let the tab update itself.
    if (ntab === tab) return typeof inner?.update === 'function' ? inner.update(qs) : false;
    // Another tab of the same project: keep the header and tab bar, swap only the content area.
    const my = ++seq;
    const dir = Math.sign(tabs.findIndex(t => t[0] === ntab) - tabs.findIndex(t => t[0] === tab));
    try { inner?.(); } catch {}
    inner = null; tab = ntab;
    $$('.tabs a', root).forEach(a => a.classList.toggle('active', a.getAttribute('href') === `#/project/${pid}/${ntab}`));
    const h = box.offsetHeight;
    if (!reduceMotion()) await box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: 'ease-in', fill: 'forwards' }).finished.catch(() => {});
    if (my !== seq) return true;
    // Fresh element: tab views attach listeners to their box, so reusing it would stack handlers.
    const nb = document.createElement('div'); nb.dataset.tab = ''; nb.style.minHeight = h + 'px';
    box.replaceWith(nb); box = nb;
    const r = await views[ntab](nb, project, refreshProject);
    if (my !== seq) { try { r?.(); } catch {} return true; }
    inner = r; nb.style.minHeight = '';
    hydrateIssueChips(nb);
    swapIn(nb, dir);
    return true;
  };
  return cleanup;
}

// ---------------------------------------------------------------- board
async function renderBoard(box, project, refreshProject) {
  const active = project.sprints.find(s => s.state === 'active');
  const f = { q: '', assignees: new Set(), type: '', sprintOnly: !!active, mine: false };
  // Board filters live in the URL: ?q=&type=&who=1,2&mine=1&all=1 (all = include issues outside the active sprint)
  const fromQuery = (qs) => {
    f.q = qs.get('q') || ''; f.type = qs.get('type') || ''; f.mine = qs.get('mine') === '1';
    f.sprintOnly = !!active && qs.get('all') !== '1';
    f.assignees = new Set((qs.get('who') || '').split(',').filter(x => x !== '').map(Number));
  };
  const toQuery = () => ({ q: f.q, type: f.type, who: [...f.assignees], mine: f.mine, all: !!active && !f.sprintOnly });
  const syncUrl = queryUpdater(toQuery);
  fromQuery(getQuery());
  let issues = [];
  const canMove = store.can('issue.edit') && project.access.write;

  box.innerHTML = `
    <div class="row wrap" style="margin-bottom:12px;gap:8px">
      <input class="input" style="width:200px" placeholder="보드 검색" data-q>
      <div class="row" data-avatars style="gap:2px"></div>
      <button class="btn sm" data-mine>내 이슈만</button>
      <select class="input" style="width:auto;height:30px" data-type><option value="">모든 유형</option>${store.meta.TYPES.map(t => `<option value="${t}">${esc(store.meta.TYPE_LABEL[t])}</option>`).join('')}</select>
      ${active ? `<label class="check small"><input type="checkbox" data-sprint checked> 진행 중 스프린트만: <b>${esc(active.name)}</b></label>` : ''}
      <span class="grow"></span><span class="faint small" data-count></span>
    </div>
    <div class="board" data-board></div>`;
  const board = $('[data-board]', box);
  const syncInputs = () => {
    $('[data-q]', box).value = f.q; $('[data-type]', box).value = f.type;
    $('[data-mine]', box).classList.toggle('primary', f.mine);
    const sp = $('[data-sprint]', box); if (sp) sp.checked = f.sprintOnly;
  };
  syncInputs();

  const load = async () => {
    issues = await api.get(`/issues?project_id=${project.id}&limit=2000`);
    draw();
  };
  const visible = () => issues.filter(i =>
    (!f.q || (i.title + ' ' + i.key + ' ' + i.labels.join(' ')).toLowerCase().includes(f.q.toLowerCase())) &&
    (!f.assignees.size || f.assignees.has(i.assignee_id || 0)) && (!f.type || i.type === f.type) &&
    (!f.mine || i.assignee_id === store.me.id) && (!f.sprintOnly || !active || i.sprint_id === active.id));

  function drawAvatars() {
    const ids = [...new Set(issues.map(i => i.assignee_id || 0))];
    $('[data-avatars]', box).innerHTML = ids.slice(0, 12).map(id => `<span data-av="${id}" style="cursor:pointer;opacity:${!f.assignees.size || f.assignees.has(id) ? 1 : .35}">${id ? avatar(id) : '<span class="av-none">미지정</span>'}</span>`).join('');
  }
  function draw() {
    drawAvatars();
    const vis = visible();
    $('[data-count]', box).textContent = `${vis.length}건`;
    board.innerHTML = store.meta.STATUSES.map(s => {
      const col = vis.filter(i => i.status === s).sort((a, b) => a.sort_order - b.sort_order);
      return `<div class="column" data-status="${s}">
        <div class="column-head">${statusBadge(s)}<span>${col.length}</span></div>
        <div class="column-body" data-drop="${s}">${col.map(card).join('')}</div>
        ${s === store.meta.STATUSES[0] && store.can('issue.create') && project.access.write ? `<div class="col-add-wrap"><button type="button" class="col-add" data-quick="${s}"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>이슈 만들기</button></div>` : ''}
      </div>`;
    }).join('');
    hydrateIssueChips(board);
  }
  const today = new Date().toISOString().slice(0, 10);
  const card = (i) => `<div class="icard" draggable="${canMove}" data-id="${i.id}" data-key="${esc(i.key)}">
    <div class="t">${esc(i.title)}</div>
    ${i.labels.length ? `<div class="row wrap" style="gap:4px;margin-bottom:6px">${i.labels.map(l => `<span class="label">${esc(l)}</span>`).join('')}</div>` : ''}
    <div class="meta">${typeIcon(i.type)}<span class="mono ${i.status === 'done' ? '' : ''}" style="${['done', 'drop'].includes(i.status) ? 'text-decoration:line-through' : ''}">${esc(i.key)}</span>
      ${i.parent_id ? '<span title="하위 이슈">↳</span>' : ''}${i.child_count ? `<span title="하위 이슈">☰ ${i.child_done}/${i.child_count}</span>` : ''}
      ${i.comment_count ? `<span>💬 ${i.comment_count}</span>` : ''}
      ${i.due_date ? `<span style="${i.due_date < today && !['done', 'drop'].includes(i.status) ? 'color:var(--danger);font-weight:600' : ''}">📅 ${esc(i.due_date.slice(5))}</span>` : ''}
      <span class="grow"></span>${i.story_points != null ? `<span class="pill" style="height:18px">${i.story_points}</span>` : ''}${prioIcon(i.priority)}${i.assignee_id ? avatar(i.assignee_id, 'sm') : ''}</div></div>`;

  // filters
  // Filter change with motion (FLIP): cards that drop out shrink away, cards that stay glide to their new
  // place, cards that appear rise in one after another.
  function drawSmooth() {
    if (reduceMotion()) return draw();
    const ease = 'cubic-bezier(.2,.8,.2,1)';
    const before = new Map($$('.icard', board).map(c => [c.dataset.id, c.getBoundingClientRect()]));
    const keep = new Set(visible().map(i => String(i.id)));
    for (const c of $$('.icard', board)) {
      if (keep.has(c.dataset.id)) continue;
      const r = before.get(c.dataset.id), g = c.cloneNode(true);
      Object.assign(g.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', margin: '0', zIndex: '5', pointerEvents: 'none' });
      document.body.appendChild(g);
      g.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }], { duration: 180, easing: 'ease-in', fill: 'forwards' })
        .finished.catch(() => {}).then(() => g.remove());
    }
    draw();
    let k = 0;
    for (const c of $$('.icard', board)) {
      const a = before.get(c.dataset.id);
      if (a) {
        const b = c.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
        if (dx || dy) c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 300, easing: ease });
      } else {
        c.animate([{ opacity: 0, transform: 'translateY(8px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: 60 + Math.min(k++, 10) * 24, easing: ease, fill: 'backwards' });
      }
    }
  }

  box.addEventListener('input', (e) => {
    if (e.target.matches('[data-q]')) { f.q = e.target.value; syncUrl('type'); draw(); }
    if (e.target.matches('[data-type]')) { f.type = e.target.value; syncUrl(); drawSmooth(); }
    if (e.target.matches('[data-sprint]')) { f.sprintOnly = e.target.checked; syncUrl(); drawSmooth(); }
  });
  box.addEventListener('click', (e) => {
    const av = e.target.closest('[data-av]');
    if (av) { const id = Number(av.dataset.av); f.assignees.has(id) ? f.assignees.delete(id) : f.assignees.add(id); syncUrl(); drawSmooth(); return; }
    if (e.target.closest('[data-mine]')) { f.mine = !f.mine; e.target.closest('[data-mine]').classList.toggle('primary', f.mine); syncUrl(); drawSmooth(); return; }
    const q = e.target.closest('[data-quick]');
    if (q) { quickAdd(q); return; }
    const c = e.target.closest('.icard');
    if (c) location.hash = `#/issue/${c.dataset.key}`;
  });

  function quickAdd(btn) {
    const status = btn.dataset.quick;
    const wrap = el(`<div><textarea class="input" rows="2" placeholder="무엇을 해야 하나요? (Enter 저장, Esc 취소)"></textarea></div>`);
    btn.replaceWith(wrap);
    const ta = $('textarea', wrap); ta.focus();
    ta.onkeydown = async (e) => {
      if (e.key === 'Escape') draw();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!ta.value.trim()) return draw();
        try { await api.post('/issues', { project_id: project.id, title: ta.value.trim(), status, sprint_id: f.sprintOnly && active ? active.id : null }); await load(); }
        catch (err) { toastError(err); }
      }
    };
    ta.onblur = () => setTimeout(() => { if (document.activeElement !== ta) draw(); }, 150);
  }

  // drag & drop
  let dragId = null;
  board.addEventListener('dragstart', (e) => {
    const c = e.target.closest('.icard'); if (!c) return;
    dragId = Number(c.dataset.id); c.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.dataset.key);
  });
  board.addEventListener('dragend', () => { $$('.dragging', board).forEach(x => x.classList.remove('dragging')); $$('.drop-line', board).forEach(x => x.remove()); $$('.drag-over', board).forEach(x => x.classList.remove('drag-over')); });
  const afterEl = (container, y) => [...container.querySelectorAll('.icard:not(.dragging)')].find(c => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
  board.addEventListener('dragover', (e) => {
    const body = e.target.closest('[data-drop]'); if (!body || dragId == null) return;
    e.preventDefault();
    $$('.drag-over', board).forEach(x => x.classList.remove('drag-over'));
    body.parentElement.classList.add('drag-over');
    $$('.drop-line', board).forEach(x => x.remove());
    const after = afterEl(body, e.clientY);
    const line = el('<div class="drop-line"></div>');
    after ? body.insertBefore(line, after) : body.appendChild(line);
  });
  board.addEventListener('drop', async (e) => {
    const body = e.target.closest('[data-drop]'); if (!body || dragId == null) return;
    e.preventDefault();
    const status = body.dataset.drop;
    const after = afterEl(body, e.clientY);
    const cards = [...body.querySelectorAll('.icard:not(.dragging)')].map(c => issues.find(i => i.id === Number(c.dataset.id)));
    const idx = after ? cards.findIndex(c => c.id === Number(after.dataset.id)) : cards.length;
    const prev = cards[idx - 1]?.sort_order, next = cards[idx]?.sort_order;
    const sort_order = prev == null && next == null ? 1000 : prev == null ? next - 1000 : next == null ? prev + 1000 : (prev + next) / 2;
    const issue = issues.find(i => i.id === dragId);
    dragId = null;
    if (!issue) return;
    const old = { status: issue.status, sort_order: issue.sort_order };
    Object.assign(issue, { status, sort_order }); draw(); // optimistic
    try { await api.patch(`/issues/${issue.id}`, { status, sort_order }); invalidateIssue(issue.key); }
    catch (err) { Object.assign(issue, old); draw(); toastError(err); }
  });

  await load();
  let t;
  const reload = () => { clearTimeout(t); t = setTimeout(load, 200); };
  const offs = [
    store.on('issue:updated', (i) => { if (i.project_id !== project.id) return; const k = issues.findIndex(x => x.id === i.id); if (k >= 0) { issues[k] = i; draw(); } else reload(); }),
    store.on('issue:created', (i) => { if (i.project_id === project.id) reload(); }),
    store.on('issue:deleted', (i) => { if (i.project_id === project.id) { issues = issues.filter(x => x.id !== i.id); draw(); } }),
    store.on('issues:refresh', (d) => { if (d.project_id === project.id) reload(); }),
  ];
  const cleanup = () => offs.forEach(fn => fn());
  cleanup.update = (qs) => { fromQuery(qs); syncInputs(); draw(); return true; };
  return cleanup;
}

// ---------------------------------------------------------------- list
async function renderList(box, project) {
  const issues = await api.get(`/issues?project_id=${project.id}&sort=updated&limit=2000`);
  box.innerHTML = `<div class="card">${issueTable(issues, { showProject: false })}</div>`;
  bindIssueTable(box);
}

// ---------------------------------------------------------------- backlog & sprints
async function renderBacklog(box, project, refreshProject) {
  const manage = project.access.manage;
  const draw = async () => {
    project = await refreshProject();
    const issues = await api.get(`/issues?project_id=${project.id}&limit=2000`);
    const sprints = project.sprints.filter(s => s.state !== 'closed');
    const closed = project.sprints.filter(s => s.state === 'closed');
    const row = (i) => `<tr class="clickable" data-key="${esc(i.key)}">
      <td style="width:110px"><span class="row" style="gap:6px">${typeIcon(i.type)}<span class="mono small">${esc(i.key)}</span></span></td>
      <td>${esc(i.title)}</td><td style="width:110px">${statusBadge(i.status)}</td><td style="width:40px">${prioIcon(i.priority)}</td>
      <td style="width:40px">${i.assignee_id ? avatar(i.assignee_id, 'sm') : ''}</td><td style="width:40px" class="small muted">${i.story_points ?? ''}</td>
      <td style="width:50px">${store.can('issue.edit') && project.access.write ? `<button class="btn sm ghost" data-move="${i.id}" title="스프린트 이동">⇄</button>` : ''}</td></tr>`;
    const section = (s, list) => {
      const pts = list.reduce((a, i) => a + (i.story_points || 0), 0);
      return `<div class="card" style="margin-bottom:16px"><div class="card-head">
        <h3>${s ? esc(s.name) : '백로그'}</h3>
        ${s ? `<span class="pill" style="${s.state === 'active' ? 'background:#dbeafe;color:#1d4ed8' : ''}">${s.state === 'active' ? '진행 중' : '계획됨'}</span>` : ''}
        <span class="faint small">${list.length}건 / ${pts}pt ${s?.start_date || s?.end_date ? `/ ${esc(s.start_date || '')} ~ ${esc(s.end_date || '')}` : ''}</span>
        ${s?.goal ? `<span class="muted small ellipsis">🎯 ${esc(s.goal)}</span>` : ''}
        <span class="grow"></span>
        ${s && manage && s.state === 'planned' ? `<button class="btn sm primary" data-start="${s.id}">스프린트 시작</button>` : ''}
        ${s && manage && s.state === 'active' ? `<button class="btn sm primary" data-complete="${s.id}">스프린트 완료</button>` : ''}
        ${s && manage ? `<button class="btn sm ghost" data-smenu="${s.id}">⋯</button>` : ''}
        ${!s && manage ? '<button class="btn sm" data-new-sprint>＋ 스프린트 만들기</button>' : ''}
        ${store.can('issue.create') && project.access.write ? `<button class="btn sm ghost" data-add="${s?.id || ''}">＋ 이슈</button>` : ''}
      </div>${list.length ? `<table class="tbl"><tbody>${list.map(row).join('')}</tbody></table>` : `<div class="empty small">${s ? '비어 있음' : '백로그가 비어 있습니다.'}</div>`}</div>`;
    };
    box.innerHTML = sprints.map(s => section(s, issues.filter(i => i.sprint_id === s.id))).join('') +
      section(null, issues.filter(i => !i.sprint_id && !['done', 'drop'].includes(i.status))) +
      (closed.length ? `<details><summary class="muted small" style="cursor:pointer">완료된 스프린트 ${closed.length}개</summary><div class="small muted" style="padding:8px">${closed.map(s => `${esc(s.name)} (${esc(s.start_date || '')} ~ ${esc(s.end_date || '')})`).join('<br>')}</div></details>` : '');
  };
  box.onclick = async (e) => {
    const t = e.target;
    const mv = t.closest('[data-move]');
    if (mv) {
      e.stopPropagation();
      const iid = Number(mv.dataset.move);
      const sprints = project.sprints.filter(s => s.state !== 'closed');
      menu(mv, [{ label: '백로그', onClick: () => api.patch(`/issues/${iid}`, { sprint_id: null }).then(draw).catch(toastError) },
        ...sprints.map(s => ({ label: s.name, onClick: () => api.patch(`/issues/${iid}`, { sprint_id: s.id }).then(draw).catch(toastError) }))], { align: 'right' });
      return;
    }
    if (t.closest('[data-new-sprint]')) {
      const form = el(`<div class="col"><label class="field">이름<input class="input" name="name" placeholder="${esc(project.key)} 스프린트 ${project.sprints.length + 1}"></label>
        <label class="field">목표<input class="input" name="goal"></label>
        <div class="grid cols-2"><label class="field">시작일<input class="input" type="date" name="start_date" value="${new Date().toISOString().slice(0, 10)}"></label>
        <label class="field">종료일<input class="input" type="date" name="end_date" value="${new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10)}"></label></div></div>`);
      const m = modal({ title: '스프린트 만들기', body: form, foot: '<button class="btn" data-close>취소</button><button class="btn primary" data-ok>만들기</button>' });
      $('[data-ok]', m.el).onclick = async () => {
        const d = Object.fromEntries([...form.querySelectorAll('input')].map(i => [i.name, i.value]).filter(([, v]) => v));
        try { await api.post(`/projects/${project.id}/sprints`, d); m.close(); draw(); } catch (err) { toastError(err); }
      };
      return;
    }
    const st = t.closest('[data-start]');
    if (st) { try { await api.patch(`/projects/${project.id}/sprints/${st.dataset.start}`, { state: 'active' }); toast('스프린트가 시작되었습니다.', 'ok'); draw(); } catch (err) { toastError(err); } return; }
    const cp = t.closest('[data-complete]');
    if (cp) {
      if (!await confirmDialog('스프린트를 완료할까요?\n완료되지 않은 이슈는 백로그로 이동합니다.', { okText: '완료' })) return;
      try { await api.patch(`/projects/${project.id}/sprints/${cp.dataset.complete}`, { state: 'closed' }); toast('스프린트가 완료되었습니다.', 'ok'); draw(); } catch (err) { toastError(err); }
      return;
    }
    const sm = t.closest('[data-smenu]');
    if (sm) {
      const sid = sm.dataset.smenu;
      menu(sm, [{ label: '스프린트 삭제 (이슈는 백로그로)', danger: true, onClick: async () => {
        if (await confirmDialog('스프린트를 삭제할까요?', { danger: true, okText: '삭제' })) { await api.del(`/projects/${project.id}/sprints/${sid}`).catch(toastError); draw(); }
      } }], { align: 'right' });
      return;
    }
    const add = t.closest('[data-add]');
    if (add) { openCreateIssue({ project_id: project.id, sprint_id: add.dataset.add ? Number(add.dataset.add) : null, onCreated: draw }); return; }
    const tr = t.closest('tr[data-key]');
    if (tr) location.hash = `#/issue/${tr.dataset.key}`;
  };
  await draw();
  let tm;
  const offs = ['issue:updated', 'issue:created', 'issue:deleted', 'issues:refresh'].map(ev => store.on(ev, (d) => { if ((d.project_id ?? project.id) === project.id) { clearTimeout(tm); tm = setTimeout(draw, 300); } }));
  return () => offs.forEach(f => f());
}

// ---------------------------------------------------------------- report
async function renderReport(box, project) {
  const r = await api.get(`/projects/${project.id}/report`);
  const M = store.meta;
  const bars = (obj, labels, colorFn) => {
    const max = Math.max(1, ...Object.values(obj));
    return `<div class="bars">${Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="bar"><span class="ellipsis">${esc(labels(k))}</span><div class="track"><div class="fill" style="width:${v / max * 100}%;background:${colorFn ? colorFn(k) : 'var(--accent)'}"></div></div><span class="small muted">${v}</span></div>`).join('') || '<div class="faint small">데이터 없음</div>'}</div>`;
  };
  const SC = { todo: 'var(--s-todo)', in_progress: 'var(--s-progress)', review: 'var(--s-review)', done: 'var(--s-done)' };
  const maxT = Math.max(1, ...r.trend.flatMap(t => [t.created, t.resolved]));
  const W = 560, H = 160, bw = W / r.trend.length;
  const svg = `<svg viewBox="0 0 ${W} ${H + 20}" style="width:100%;max-width:${W}px;height:auto">${r.trend.map((t, k) => {
    const hc = t.created / maxT * H, hr = t.resolved / maxT * H, x = k * bw;
    return `<rect x="${x + bw * .15}" y="${H - hc}" width="${bw * .32}" height="${hc}" fill="#6366f1" rx="2"><title>${t.date} 생성 ${t.created}</title></rect>
      <rect x="${x + bw * .5}" y="${H - hr}" width="${bw * .32}" height="${hr}" fill="#16a34a" rx="2"><title>${t.date} 해결 ${t.resolved}</title></rect>
      ${k % 2 === 0 ? `<text x="${x + bw / 2}" y="${H + 14}" font-size="10" text-anchor="middle" fill="currentColor" opacity=".6">${t.date.slice(5)}</text>` : ''}`;
  }).join('')}<line x1="0" x2="${W}" y1="${H}" y2="${H}" stroke="currentColor" opacity=".2"/></svg>`;
  const total = r.total, done = r.by_status.done || 0;
  box.innerHTML = `<div class="grid cols-4" style="margin-bottom:16px">
      <div class="card stat"><div class="v">${total}</div><div class="l">전체 이슈</div></div>
      <div class="card stat"><div class="v">${total - done}</div><div class="l">미완료</div></div>
      <div class="card stat"><div class="v" style="color:var(--ok)">${done}</div><div class="l">완료</div></div>
      <div class="card stat"><div class="v">${total ? Math.round(done / total * 100) : 0}%</div><div class="l">완료율</div></div></div>
    <div class="grid cols-2">
      <div class="card"><div class="card-head"><h3>상태별</h3></div><div class="card-body">${bars(r.by_status, k => M.STATUS_LABEL[k] || k, k => SC[k])}</div></div>
      <div class="card"><div class="card-head"><h3>담당자별</h3></div><div class="card-body">${bars(r.by_assignee, k => k === 'none' ? '미지정' : userName(Number(k)))}</div></div>
      <div class="card"><div class="card-head"><h3>유형별</h3></div><div class="card-body">${bars(r.by_type, k => M.TYPE_LABEL[k] || k)}</div></div>
      <div class="card"><div class="card-head"><h3>우선순위별</h3></div><div class="card-body">${bars(r.by_priority, k => M.PRIORITY_LABEL[k] || k)}</div></div>
    </div>
    <div class="card" style="margin-top:16px"><div class="card-head"><h3 class="grow">최근 14일 생성 vs 해결</h3><span class="small"><span style="color:#6366f1">■</span> 생성 <span style="color:#16a34a">■</span> 해결</span></div><div class="card-body">${svg}</div></div>`;
}

// ---------------------------------------------------------------- settings
async function renderSettings(box, project, refreshProject) {
  const draw = async () => {
    project = await refreshProject();
    const browse = await api.get('/channels/browse').catch(() => []);
    box.innerHTML = `<div class="grid cols-2">
      <div class="card"><div class="card-head"><h3>일반</h3></div><div class="card-body col" style="gap:12px">
        <label class="field">이름<input class="input" data-p="name" value="${esc(project.name)}"></label>
        <label class="field">설명<textarea class="input" data-p="description" rows="3">${esc(project.description)}</textarea></label>
        <label class="field">공개 범위<select class="input" data-p="visibility"><option value="public" ${project.visibility === 'public' ? 'selected' : ''}>공개</option><option value="private" ${project.visibility === 'private' ? 'selected' : ''}>비공개 (멤버만)</option></select></label>
        <label class="field">연동 채널 (이슈 생성/상태 변경/담당자 지정 알림)<select class="input" data-p="channel_id"><option value="">연동 안 함</option>${browse.map(c => `<option value="${c.id}" ${c.id === project.channel_id ? 'selected' : ''}>${c.type === 'private' ? '🔒' : '#'} ${esc(c.name)}</option>`).join('')}</select></label>
        <div class="row"><button class="btn primary" data-save>저장</button></div>
      </div></div>
      <div class="card"><div class="card-head"><h3 class="grow">멤버 (${project.members.length})</h3><button class="btn sm" data-add-member>＋ 멤버 추가</button></div>
        <table class="tbl"><tbody>${project.members.map(m => `<tr><td><span class="row">${avatar(m.user_id, '', true)}<span>${esc(userName(m.user_id))}</span>${m.user_id === project.lead_id ? '<span class="pill">리드</span>' : ''}</span></td>
          <td style="width:140px"><select class="input" style="height:28px" data-mrole="${m.user_id}" ${m.user_id === project.lead_id ? 'disabled' : ''}>
            ${[['lead', '리드 (관리)'], ['member', '멤버 (쓰기)'], ['viewer', '뷰어 (읽기)']].map(([v, l]) => `<option value="${v}" ${v === m.role ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
          <td style="width:40px">${m.user_id === project.lead_id ? '' : `<button class="btn sm ghost danger" data-mdel="${m.user_id}">✕</button>`}</td></tr>`).join('')}</tbody></table>
        <div class="card-body faint small">공개 프로젝트는 멤버가 아니어도 모든 사용자가 보고 이슈를 만들 수 있습니다. 뷰어는 읽기만 가능합니다.<br>
          <label class="row" style="margin-top:8px">프로젝트 리드 변경: <button class="btn sm" data-lead>${avatar(project.lead_id, 'sm')} ${esc(userName(project.lead_id))}</button></label></div>
      </div>
      <div class="card" style="border-color:#fecaca"><div class="card-head"><h3>위험 구역</h3></div><div class="card-body col">
        <div class="row"><button class="btn" data-archive>${project.archived ? '보관 해제' : '프로젝트 보관'}</button></div>
        ${store.can('project.manage_all') ? '<div class="row"><button class="btn danger solid" data-delete>프로젝트 삭제</button></div>' : ''}
      </div></div></div>`;
  };
  box.onclick = async (e) => {
    const t = e.target;
    if (t.closest('[data-save]')) {
      const body = Object.fromEntries($$('[data-p]', box).map(i => [i.dataset.p, i.value]));
      body.channel_id = body.channel_id ? Number(body.channel_id) : null;
      try { await api.patch(`/projects/${project.id}`, body); await loadProjects(); renderSidebar(); toast('저장되었습니다.', 'ok'); } catch (err) { toastError(err); }
    }
    if (t.closest('[data-add-member]')) {
      pickUser(t.closest('[data-add-member]'), { filter: (u) => !project.members.some(m => m.user_id === u.id), onPick: async (uid) => {
        if (!uid) return; await api.put(`/projects/${project.id}/members`, { user_id: uid, role: 'member' }).catch(toastError); draw();
      } });
    }
    const del = t.closest('[data-mdel]');
    if (del) { await api.del(`/projects/${project.id}/members/${del.dataset.mdel}`).catch(toastError); draw(); }
    if (t.closest('[data-lead]')) pickUser(t.closest('[data-lead]'), { onPick: async (uid) => { await api.patch(`/projects/${project.id}`, { lead_id: uid }).catch(toastError); draw(); } });
    if (t.closest('[data-archive]')) { await api.patch(`/projects/${project.id}`, { archived: !project.archived }).catch(toastError); await loadProjects(); renderSidebar(); draw(); }
    if (t.closest('[data-delete]')) {
      if (!await confirmDialog(`"${project.name}" 프로젝트와 모든 이슈를 영구 삭제합니다.\n이 작업은 되돌릴 수 없습니다.`, { danger: true, okText: '영구 삭제' })) return;
      try { await api.del(`/projects/${project.id}`); await loadProjects(); renderSidebar(); toast('삭제되었습니다.', 'ok'); go('#/projects'); } catch (err) { toastError(err); }
    }
  };
  box.onchange = async (e) => {
    const r = e.target.closest('[data-mrole]');
    if (r) { await api.put(`/projects/${project.id}/members`, { user_id: Number(r.dataset.mrole), role: r.value }).catch(toastError); draw(); }
  };
  await draw();
}
