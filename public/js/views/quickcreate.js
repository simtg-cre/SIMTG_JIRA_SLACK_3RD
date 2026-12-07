// "만들기" popup (design B): type list on the left, a short form for the chosen type on the right.
// Each type can also hand off to its full dialog via "상세 입력으로 열기".
import { api } from '../api.js';
import { store } from '../store.js';
import { $, $$, esc, el, modal, toast, toastError, avatar, userName, pickUser, swapIn } from '../ui.js';
import { loadProjects, loadChannels, renderSidebar, go } from '../app.js';
import { openCreateIssue } from './issue.js';
import { openCreateChannel, openNewDM, startDM } from './chat.js';
import { openCreateProject } from './project.js';

const ICON = {
  issue: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M8.5 12l2.5 2.5L15.5 9"/></svg>',
  channel: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M5 9h14M5 15h14M10 3L8 21M16 3l-2 18"/></svg>',
  dm: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4V5z"/></svg>',
  project: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.2A1.7 1.7 0 0 1 4.7 5.5h4.4l2.1 2.2h8.1A1.7 1.7 0 0 1 21 9.4v8.9a1.7 1.7 0 0 1-1.7 1.7H4.7A1.7 1.7 0 0 1 3 18.3z"/></svg>',
};
const HASH = ICON.channel.replace('width="18" height="18"', 'width="15" height="15"');
const LOCK = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>';

const TYPES = [
  { k: 'issue', label: '이슈', title: '새 이슈', ok: '이슈 만들기', color: '#3d5a80', perm: 'issue.create' },
  { k: 'channel', label: '채널', title: '새 채널', ok: '채널 만들기', color: '#2f8a68', perm: 'channel.create' },
  { k: 'dm', label: '다이렉트 메시지', title: '새 메시지', ok: '대화 시작', color: '#7048e8', perm: 'dm.start' },
  { k: 'project', label: '프로젝트', title: '새 프로젝트', ok: '프로젝트 만들기', color: '#e09f00', perm: 'project.create' },
];

const seg = (name, opts, val) => `<div class="qc-seg seg-slide" role="radiogroup" data-seg="${name}">${opts.map(([v, t, ico = '']) =>
  `<button type="button" role="radio" data-v="${v}" class="${v === val ? 'on' : ''}" aria-checked="${v === val}">${ico}${t}</button>`).join('')}</div>`;

export function openQuickCreate(initial) {
  const types = TYPES.filter(t => store.can(t.perm));
  if (!types.length) return toast('만들 수 있는 항목이 없습니다 (권한 없음)', 'error');
  let cur = types.find(t => t.k === initial) || types[0];
  const body = el(`<div class="qc">
    <nav class="qc-nav" aria-label="만들 항목"><span class="qc-h">만들기</span>
      ${types.map(t => `<button type="button" class="qc-type" data-type="${t.k}"><span class="qc-ic" style="background:${t.color}">${ICON[t.k]}</span>${t.label}</button>`).join('')}
    </nav>
    <section class="qc-main">
      <div class="qc-head"><h2 data-title></h2><button type="button" class="btn ghost icon" data-close aria-label="닫기">✕</button></div>
      <form class="qc-form" data-form novalidate></form>
      <div class="qc-foot"><button type="button" class="btn ghost qc-more" data-more>상세 입력으로 열기</button><span class="grow"></span>
        <button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok></button></div>
    </section></div>`);
  const m = modal({ title: null, body, size: 'qc-modal' });
  const form = $('[data-form]', body);
  let state = {};

  // ---- per-type forms
  const FORMS = {
    issue() {
      const projects = [...store.projects.values()].filter(p => p.access?.write && !p.archived);
      if (!projects.length) { form.innerHTML = '<div class="empty">이슈를 만들 수 있는 프로젝트가 없습니다.</div>'; return; }
      const pid = (store.currentChannelId && projects.find(p => p.channel_id === store.currentChannelId)?.id) || projects[0].id;
      const M = store.meta;
      state = { assignee: null, type: 'task' };
      form.innerHTML = `
        <label class="field">프로젝트<select class="input" name="project_id">${projects.map(p => `<option value="${p.id}" ${p.id === pid ? 'selected' : ''}>${esc(p.name)} (${esc(p.key)})</option>`).join('')}</select></label>
        <label class="field">제목<input class="input qc-big" name="title" required maxlength="255" placeholder="무엇을 해야 하나요?" autocomplete="off"></label>
        <div class="field"><span>유형</span>${seg('type', M.TYPES.filter(t => t !== 'subtask').map(t => [t, M.TYPE_LABEL[t]]), 'task')}</div>
        <div class="grid cols-2" style="gap:12px">
          <div class="field"><span>담당자</span><div class="row"><button type="button" class="btn grow qc-pick" data-assignee>미지정</button><button type="button" class="btn ghost" data-me>나에게</button></div></div>
          <label class="field">우선순위<select class="input" name="priority">${M.PRIORITIES.map(p => `<option value="${p}" ${p === 'medium' ? 'selected' : ''}>${esc(M.PRIORITY_LABEL[p])}</option>`).join('')}</select></label>
        </div>`;
      const aBtn = $('[data-assignee]', form);
      const setA = (id) => { state.assignee = id; aBtn.innerHTML = id ? `${avatar(id, 'sm')} ${esc(userName(id))}` : '미지정'; };
      aBtn.onclick = () => pickUser(aBtn, { allowNone: true, onPick: setA });
      $('[data-me]', form).onclick = () => setA(store.me.id);
    },
    channel() {
      state = { type: 'public' };
      form.innerHTML = `
        <label class="field">이름<span class="cc-name"><span class="cc-hash">#</span><input name="name" required maxlength="40" placeholder="예: 마케팅-캠페인" autocomplete="off"></span></label>
        <div class="field"><span>공개 범위</span>${seg('type', [['public', '공개', HASH], ['private', '비공개', LOCK]], 'public')}</div>
        <label class="field">주제<input class="input" name="topic" placeholder="이 채널의 용도" autocomplete="off"></label>`;
    },
    dm() {
      state = { picked: [] };
      form.innerHTML = `
        <div class="field"><span>받는 사람</span><label class="inv-token"><span data-chips class="inv-chips"></span><input data-q placeholder="이름 또는 @아이디" autocomplete="off" aria-label="받는 사람"></label></div>
        <div class="inv-list qc-people" data-people></div>`;
      const q = $('[data-q]', form);
      const draw = () => {
        const ql = q.value.trim().replace(/^@/, '').toLowerCase();
        $('[data-chips]', form).innerHTML = state.picked.map(id => `<span class="inv-chip"><span class="inv-av" style="width:22px;height:22px">${avatar(id, '', true)}</span>${esc(userName(id))}<button type="button" data-unpick="${id}" aria-label="빼기">✕</button></span>`).join('');
        const list = [...store.users.values()].filter(u => u.id !== store.me.id && u.active !== false && u.active !== 0)
          .filter(u => !ql || `${u.display_name} ${u.username}`.toLowerCase().includes(ql))
          .sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || a.display_name.localeCompare(b.display_name)).slice(0, 30);
        $('[data-people]', form).innerHTML = list.map(u => { const sel = state.picked.includes(u.id);
          return `<button type="button" class="inv-row inv-cand ${sel ? 'sel' : ''}" data-pick="${u.id}"><span class="inv-av" style="width:32px;height:32px">${avatar(u, '', true)}</span><span class="inv-txt"><b>${esc(u.display_name)}</b><span>@${esc(u.username)}${u.title ? ' / ' + esc(u.title) : ''}</span></span><span class="inv-check" aria-hidden="true">${sel ? '✓' : ''}</span></button>`; }).join('')
          || '<div class="inv-empty">찾는 사람이 없습니다.</div>';
      };
      const toggle = (id) => { id = Number(id); state.picked = state.picked.includes(id) ? state.picked.filter(x => x !== id) : [...state.picked, id]; q.value = ''; q.focus(); draw(); };
      q.oninput = draw;
      q.onkeydown = (e) => { if (e.key === 'Backspace' && !q.value && state.picked.length) { state.picked.pop(); draw(); } };
      form.onclick = (e) => { const p = e.target.closest('[data-pick]'); if (p) return toggle(p.dataset.pick); const u = e.target.closest('[data-unpick]'); if (u) { e.preventDefault(); toggle(u.dataset.unpick); } };
      draw();
    },
    project() {
      state = { visibility: 'public', keyTouched: false };
      form.innerHTML = `
        <label class="field">이름<input class="input qc-big" name="name" required maxlength="80" placeholder="웹사이트 리뉴얼" autocomplete="off"></label>
        <label class="field">키<input class="input mono" name="key" required pattern="[A-Za-z][A-Za-z0-9]{1,9}" maxlength="10" placeholder="WEB" style="text-transform:uppercase" autocomplete="off"></label>
        <div class="field"><span>공개 범위</span>${seg('visibility', [['public', '공개', HASH], ['private', '비공개', LOCK]], 'public')}</div>
        <label class="check"><input type="checkbox" name="create_channel" checked> 프로젝트 전용 채널 만들기</label>`;
      const name = $('[name=name]', form), key = $('[name=key]', form);
      key.oninput = () => { state.keyTouched = true; };
      name.oninput = () => {
        if (state.keyTouched) return;
        const ascii = name.value.replace(/[^A-Za-z0-9 ]/g, '').trim();
        key.value = (ascii.split(/\s+/).length > 1 ? ascii.split(/\s+/).map(w => w[0]).join('') : ascii.slice(0, 4)).toUpperCase().slice(0, 10);
      };
    },
  };

  // ---- submit per type
  const SUBMIT = {
    async issue() {
      const d = Object.fromEntries(new FormData(form));
      const issue = await api.post('/issues', { project_id: Number(d.project_id), title: d.title, type: state.type, priority: d.priority, assignee_id: state.assignee, status: 'todo' });
      m.close(); toast(`${issue.key} 이슈가 생성되었습니다.`, 'ok', () => { location.hash = `#/issue/${issue.key}`; });
    },
    async channel() {
      const d = Object.fromEntries(new FormData(form));
      const ch = await api.post('/channels', { name: d.name, topic: d.topic, type: state.type, members: [] });
      store.channels.set(ch.id, ch); renderSidebar(); m.close(); go(`#/channel/${ch.id}`);
    },
    async dm() {
      if (!state.picked.length) { toast('대화 상대를 선택하세요.'); return; }
      m.close(); await startDM(state.picked);
    },
    async project() {
      const d = Object.fromEntries(new FormData(form));
      const p = await api.post('/projects', { name: d.name, key: d.key.toUpperCase(), visibility: state.visibility, create_channel: !!d.create_channel });
      await Promise.all([loadProjects(), loadChannels()]);
      renderSidebar(); m.close(); toast(`${p.name} 프로젝트가 생성되었습니다.`, 'ok'); go(`#/project/${p.id}/board`);
    },
  };

  // ---- full dialogs, prefilled where they accept it
  const MORE = {
    issue: () => { const d = Object.fromEntries(new FormData(form)); openCreateIssue({ project_id: Number(d.project_id) || null, title: d.title || '', type: state.type }); },
    channel: () => openCreateChannel(),
    dm: () => openNewDM(),
    project: () => openCreateProject(),
  };

  form.addEventListener('click', (e) => {
    const b = e.target.closest('[data-seg] > button'); if (!b) return;
    const g = b.parentElement;
    $$(':scope > button', g).forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); });
    state[g.dataset.seg] = b.dataset.v;
  });

  const show = (t, animate) => {
    cur = t;
    $$('.qc-type', body).forEach(b => { const on = b.dataset.type === t.k; b.classList.toggle('on', on); b.setAttribute('aria-current', on ? 'true' : 'false'); });
    $('[data-title]', body).textContent = t.title;
    $('[data-ok]', body).textContent = t.ok;
    form.onclick = null;
    FORMS[t.k]();
    if (animate) swapIn(form);
    setTimeout(() => $('input:not([type=hidden]):not([type=checkbox])', form)?.focus(), animate ? 60 : 40);
  };
  $('.qc-nav', body).addEventListener('click', (e) => { const b = e.target.closest('[data-type]'); if (b && b.dataset.type !== cur.k) show(types.find(t => t.k === b.dataset.type), true); });
  // ↑/↓ on the type list moves between types
  $('.qc-nav', body).addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const i = types.indexOf(cur), n = types[(i + (e.key === 'ArrowDown' ? 1 : types.length - 1)) % types.length];
    show(n, true); $(`[data-type="${n.k}"]`, body).focus();
  });

  let busy = false;
  const submit = async () => {
    if (busy) return;
    if (cur.k !== 'dm' && !form.reportValidity()) return;
    busy = true; const ok = $('[data-ok]', body); ok.disabled = true;
    try { await SUBMIT[cur.k](); } catch (err) { toastError(err); } finally { busy = false; ok.disabled = false; }
  };
  $('[data-ok]', body).onclick = submit;
  $('[data-more]', body).onclick = () => { const k = cur.k; MORE[k](); m.close(); };
  form.onsubmit = (e) => { e.preventDefault(); submit(); };
  body.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !e.target.matches('input:not([type=checkbox])')) return;
    e.preventDefault();
    // In the DM picker, Enter with a query picks the first match; otherwise Enter creates.
    if (cur.k === 'dm' && e.target.matches('[data-q]') && e.target.value.trim()) { $('[data-pick]', form)?.click(); return; }
    submit();
  });
  show(cur, false);
}
