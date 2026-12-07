// Issue detail modal, create-issue modal and shared issue table renderer.
import { api, fileUrl } from '../api.js';
import { store } from '../store.js';
import {
  $, $$, esc, el, modal, toast, toastError, confirmDialog, menu, pickUser, avatar, userName, statusBadge, typeIcon, prioIcon,
  md, ago, fmtDate, fmtDateTime, fmtSize, hydrateIssueChips, invalidateIssue, closePopover, swapIn, emojiPicker,
} from '../ui.js';

const S = () => store.meta;
const ico = (d) => `<svg class="ip-i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const IC = {
  eye: ico('<path d="M1.5 12S5 5 12 5s10.5 7 10.5 7-3.5 7-10.5 7S1.5 12 1.5 12z"/><circle cx="12" cy="12" r="3"/>'),
  share: ico('<path d="M4 5h16v11H9l-5 4z"/>'),
  link: ico('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  more: ico('<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>'),
  x: ico('<path d="M6 6l12 12M18 6 6 18"/>'),
  plus: ico('<path d="M12 5v14M5 12h14"/>'),
  pen: ico('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
  clip: ico('<path d="M20 11.5 12 19.5a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.7 17.2a1.7 1.7 0 0 1-2.4-2.4L15 7"/>'),
  upload: ico('<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>'),
  at: ico('<circle cx="12" cy="12" r="4"/><path d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1"/>'),
  lock: ico('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
};
const PRIO_COLOR = { highest: '#c8372d', high: '#d0621a', medium: '#c27c0e', low: '#2f63c9', lowest: '#7b8780' };
const TYPE_COLOR = { epic: '#7d4fb5', story: '#2e8b57', task: '#2f63c9', bug: '#c8372d', subtask: '#1d8a8a' };

// ---------------------------------------------------------------- table
export function issueTable(issues, { showProject = true, empty = '이슈가 없습니다.' } = {}) {
  if (!issues.length) return `<div class="empty">${esc(empty)}</div>`;
  const today = new Date().toISOString().slice(0, 10);
  return `<div style="overflow-x:auto"><table class="tbl"><thead><tr><th style="width:110px">키</th><th>요약</th>${showProject ? '<th>프로젝트</th>' : ''}<th>상태</th><th>담당자</th><th>우선순위</th><th>기한</th><th>업데이트</th></tr></thead><tbody>
  ${issues.map(i => `<tr class="clickable" data-key="${esc(i.key)}">
    <td><span class="row" style="gap:6px">${typeIcon(i.type)}<span class="mono small">${esc(i.key)}</span></span></td>
    <td class="sum"><span class="${['done', 'drop'].includes(i.status) ? 'muted' : ''}">${esc(i.title)}</span> ${i.labels.map(l => `<span class="label">${esc(l)}</span>`).join(' ')}</td>
    ${showProject ? `<td class="muted small">${esc(i.project_name)}</td>` : ''}
    <td>${statusBadge(i.status)}</td>
    <td><span class="row" style="gap:6px">${i.assignee_id ? avatar(i.assignee_id, 'sm') : ''}<span class="small">${esc(userName(i.assignee_id))}</span></span></td>
    <td><span class="row" style="gap:4px">${prioIcon(i.priority)}<span class="small">${esc(S().PRIORITY_LABEL[i.priority])}</span></span></td>
    <td class="small ${i.due_date && i.due_date < today && !['done', 'drop'].includes(i.status) ? '' : 'muted'}" style="${i.due_date && i.due_date < today && !['done', 'drop'].includes(i.status) ? 'color:var(--danger);font-weight:600' : ''}">${i.due_date ? esc(i.due_date) : ''}</td>
    <td class="small muted">${ago(i.updated_at)}</td></tr>`).join('')}
  </tbody></table></div>`;
}
export function bindIssueTable(root) {
  root.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-key]'); if (tr) location.hash = `#/issue/${tr.dataset.key}`; });
}

// ---------------------------------------------------------------- create
export function openCreateIssue({ project_id = null, status = 'todo', parent = null, sprint_id = null, title = '', description = '', fromMessage = null, type = null, onCreated = null } = {}) {
  if (!store.can('issue.create')) return toast('이슈 생성 권한이 없습니다.', 'error');
  const projects = [...store.projects.values()].filter(p => p.access.write && !p.archived);
  if (!projects.length) return toast('이슈를 만들 수 있는 프로젝트가 없습니다. 먼저 프로젝트를 만들거나 멤버로 추가되어야 합니다.', 'error');
  const pid = project_id || parent?.project_id || (store.currentChannelId && [...store.projects.values()].find(p => p.channel_id === store.currentChannelId)?.id) || projects[0].id;
  const form = el(`<form class="col" style="gap:12px">
    <div class="grid cols-2" style="gap:12px">
      <label class="field">프로젝트<select class="input" name="project_id">${projects.map(p => `<option value="${p.id}" ${p.id === pid ? 'selected' : ''}>${esc(p.name)} (${esc(p.key)})</option>`).join('')}</select></label>
      <label class="field">유형<select class="input" name="type">${S().TYPES.map(t => `<option value="${t}" ${t === (type || (parent ? 'subtask' : 'task')) ? 'selected' : ''}>${esc(S().TYPE_LABEL[t])}</option>`).join('')}</select></label>
    </div>
    <label class="field">요약 *<input class="input" name="title" required maxlength="255" value="${esc(title)}" autofocus placeholder="무엇을 해야 하나요?"></label>
    <label class="field">설명<textarea class="input" name="description" rows="5" placeholder="마크다운 일부 지원: **굵게**, \`코드\`, > 인용, - 목록, @멘션, 이슈키">${esc(description)}</textarea></label>
    <div class="grid cols-2" style="gap:12px">
      <label class="field">상태<select class="input" name="status">${S().STATUSES.map(s => `<option value="${s}" ${s === status ? 'selected' : ''}>${esc(S().STATUS_LABEL[s])}</option>`).join('')}</select></label>
      <label class="field">우선순위<select class="input" name="priority">${S().PRIORITIES.map(p => `<option value="${p}" ${p === 'medium' ? 'selected' : ''}>${esc(S().PRIORITY_LABEL[p])}</option>`).join('')}</select></label>
      <label class="field">담당자<div class="row"><button type="button" class="btn grow" data-assignee style="justify-content:flex-start">미지정</button><button type="button" class="btn sm ghost" data-assign-me>나에게</button></div></label>
      <label class="field">기한<input class="input" type="date" name="due_date"></label>
      <label class="field">레이블 (쉼표로 구분)<input class="input" name="labels" placeholder="frontend, urgent"></label>
      <label class="field">스토리 포인트<input class="input" type="number" min="0" max="100" name="story_points"></label>
    </div>
    ${parent ? `<div class="muted small">상위 이슈: <b>${esc(parent.key)}</b> ${esc(parent.title)}</div>` : ''}
    
    <label class="check small"><input type="checkbox" name="another"> 계속 만들기</label>
  </form>`);
  let assignee = null;
  const aBtn = $('[data-assignee]', form);
  const setAssignee = (id) => { assignee = id; aBtn.innerHTML = id ? `${avatar(id, 'sm')} ${esc(userName(id))}` : '미지정'; };
  aBtn.onclick = () => pickUser(aBtn, { allowNone: true, onPick: setAssignee });
  $('[data-assign-me]', form).onclick = () => setAssignee(store.me.id);
  const m = modal({ title: fromMessage ? '메시지로 이슈 만들기' : '이슈 만들기', body: form, size: 'mid',
    foot: `<button class="btn" data-close>취소</button><button class="btn primary" data-ok>만들기</button>` });
  const submit = async () => {
    if (!form.reportValidity()) return;
    const d = Object.fromEntries(new FormData(form));
    const body = { ...d, project_id: Number(d.project_id), assignee_id: assignee, parent_id: parent?.id || null, sprint_id };
    try {
      const issue = fromMessage
        ? await api.post(`/channels/${fromMessage.channel_id}/messages/${fromMessage.id}/issue`, body)
        : await api.post('/issues', body);
      toast(`${issue.key} 이슈가 생성되었습니다.`, 'ok', () => { location.hash = `#/issue/${issue.key}`; });
      onCreated?.(issue);
      if (d.another) { $('[name=title]', form).value = ''; $('[name=description]', form).value = ''; $('[name=title]', form).focus(); }
      else m.close();
    } catch (e) { toastError(e); }
  };
  $('[data-ok]', m.el).onclick = submit;
  form.onsubmit = (e) => { e.preventDefault(); submit(); };
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(); });
}

// ---------------------------------------------------------------- detail
export async function openIssue(key, { onClose, tab: initialTab = 'comments', onTab } = {}) {
  let issue;
  try { issue = await api.get(`/issues/${encodeURIComponent(key)}`); }
  catch (e) {
    // by key
    try { const base = await api.get(`/issues/key/${encodeURIComponent(key)}`); issue = await api.get(`/issues/${base.id}`); }
    catch (e2) { toastError(e2); onClose?.(); return; }
  }
  $$('.modal-backdrop[data-issue]').forEach(x => x._close?.());
  const m = modal({ title: '', size: 'wide', body: '<div></div>', onClose: () => { unsubs.forEach(f => f()); onClose?.(); } });
  m.el.parentElement.dataset.issue = issue.id;
  m.el.classList.add('issue-modal');
  m.el.parentElement._close = m.close;
  store.socket?.emit('project:subscribe', issue.project_id);
  let tab = initialTab;
  let editingDesc = false;

  const canEdit = () => store.can('issue.edit') && issue.access.write;
  const save = async (changes) => {
    try { const u = await api.patch(`/issues/${issue.id}`, changes); Object.assign(issue, u); invalidateIssue(issue.key); render(); }
    catch (e) { toastError(e); }
  };
  const reload = async () => { try { issue = await api.get(`/issues/${issue.id}`); render(); } catch { m.close(); } };

  const unsubs = [
    store.on('issue:updated', (d) => { if (d.id === issue.id && !editingDesc && !m.el.contains(document.activeElement)) reload(); }),
    store.on('issue:comment', (d) => { if (d.issue_id === issue.id) reload(); }),
    store.on('issue:deleted', (d) => { if (d.id === issue.id) { toast('이슈가 삭제되었습니다.'); m.close(); } }),
  ];

  // 댓글 ↔ 활동 기록: the underline slides (ui.js animateTabs) and only the tab body glides in from the side it came from.
  function switchTab(nt) {
    if (nt === tab) return;
    const dir = nt === 'activity' ? 1 : -1;
    const sc = m.el.closest('.modal-backdrop'), y = sc?.scrollTop;
    tab = nt; render();
    if (sc) sc.scrollTop = y;
    swapIn($('.ip-tabbody', m.el), dir);
  }
  function render() {
    const head = $('.modal-head', m.el);
    const watching = issue.watchers.includes(store.me.id);
    head.innerHTML = `
      <div class="ip-crumbs grow">
        <a href="#/project/${issue.project_id}/board" data-close>${esc(issue.project_name)}</a><span class="sep">/</span>
        ${issue.parent ? `<a href="#/issue/${esc(issue.parent.key)}">${typeIcon(issue.parent.type)}<span class="mono">${esc(issue.parent.key)}</span></a><span class="sep">/</span>` : ''}
        ${typeIcon(issue.type)}<b class="mono">${esc(issue.key)}</b>
      </div>
      <button class="btn ghost ip-hbtn ${watching ? 'on' : ''}" data-watch title="${watching ? '보는 중' : '보기'}">${IC.eye}<span>${issue.watchers.length}</span></button>
      <button class="btn ghost ip-hbtn" data-share>${IC.share}<span class="ip-hide-sm">채널에 공유</span></button>
      <button class="btn ghost icon ip-hbtn" data-copy-link title="링크 복사" aria-label="링크 복사">${IC.link}</button>
      <button class="btn ghost icon ip-hbtn" data-more aria-label="더보기">${IC.more}</button>
      <button class="btn ghost icon ip-hbtn" data-close aria-label="닫기">${IC.x}</button>`;
    const S_ = S();
    const ro = !canEdit();
    const optStyle = { status: (o) => `--c:var(--s-${o === 'in_progress' ? 'progress' : o});color:var(--c);background:color-mix(in srgb,var(--c) 13%,transparent);flex:none;padding:2px 10px;border-radius:11px;font-weight:700;font-size:12.5px`,
      priority: (o) => `color:${PRIO_COLOR[o] || 'inherit'};font-weight:700`, type: (o) => `color:${TYPE_COLOR[o] || 'inherit'};font-weight:700` };
    const sel = (name, opts, labels, cur) => `<select class="input" data-field="${name}" ${ro ? 'disabled' : ''}>${opts.map(o => `<option value="${o}" ${o === cur ? 'selected' : ''} style="${optStyle[name] ? optStyle[name](o) : ''}">${esc(labels[o])}</option>`).join('')}</select>`;
    const prop = (label, inner) => `<div class="ip-prop"><span class="ip-pl">${label}</span><div class="ip-pv">${inner}</div></div>`;
    const done = issue.children.filter(c => c.status === 'done').length;
    const canChild = store.can('issue.create') && issue.access.write;
    const canUpload = store.can('file.upload') && issue.access.write;
    m.body.innerHTML = `
    <div class="ip">
      <div class="ip-main">
        <textarea class="ip-title" rows="1" ${ro ? 'readonly' : ''} data-title maxlength="255">${esc(issue.title)}</textarea>
        <section class="ip-sec">
          <div class="ip-sh"><h3>설명</h3>${ro || editingDesc ? '' : `<button class="btn ghost sm" data-edit-desc>${IC.pen}편집</button>`}</div>
          <div data-desc>${editingDesc
            ? `<textarea class="input" rows="8" data-desc-input>${esc(issue.description)}</textarea><div class="row" style="margin-top:8px"><button class="btn primary sm" data-desc-save>저장</button><button class="btn sm" data-desc-cancel>취소</button></div>`
            : `<div class="md body ip-desc ${ro ? '' : 'editable'} ${issue.description ? '' : 'is-empty'}" ${ro ? '' : 'data-edit-desc'}>${issue.description ? md(issue.description) : '설명을 추가하세요'}</div>`}</div>
          ${rxBar(0, issue.reactions)}
        </section>
        ${issue.source_message ? `<section class="ip-sec"><div class="ip-sh"><h3>원본 대화</h3></div>
          <a class="issue-card-embed" style="display:block;color:inherit;border-left-color:var(--info)" href="#/channel/${issue.source_channel?.id}/${issue.source_message.parent_id || issue.source_message.id}" data-close>
            <div class="row small">${avatar(issue.source_message.user_id, 'sm')}<b>${esc(userName(issue.source_message.user_id))}</b><span class="faint">${issue.source_channel?.type === 'dm' ? 'DM' : '#' + esc(issue.source_channel?.name || '')} / ${fmtDateTime(issue.source_message.created_at)}</span></div>
            <div class="md" style="margin-top:4px;white-space:pre-wrap">${md(issue.source_message.body)}</div></a></section>` : ''}
        <section class="ip-sec">
          <div class="ip-sh"><h3>하위 이슈${issue.children.length ? `<span class="ip-cnt">${done}/${issue.children.length}</span>` : ''}</h3>
            ${canChild && issue.children.length ? `<button class="btn ghost sm" data-add-child>${IC.plus}추가</button>` : ''}</div>
          ${issue.children.length ? `<div class="progress" style="margin:2px 0 8px"><div style="width:${Math.round(100 * done / issue.children.length)}%"></div></div>
            <div class="ip-children">${issue.children.map(c => `<a class="ip-child" href="#/issue/${esc(c.key)}">${typeIcon(c.type)}<span class="mono small">${esc(c.key)}</span><span class="grow ellipsis ${c.status === 'done' ? 'muted' : ''}">${esc(c.title)}</span>${c.assignee_id ? avatar(c.assignee_id, 'sm') : ''}${statusBadge(c.status)}</a>`).join('')}</div>`
          : canChild ? `<button class="ip-empty" data-add-child>${IC.plus}하위 이슈 만들기</button>` : '<div class="ip-none">없음</div>'}
        </section>
        <section class="ip-sec">
          <div class="ip-sh"><h3>첨부 파일${issue.attachments.length ? `<span class="ip-cnt">${issue.attachments.length}</span>` : ''}</h3>
            ${canUpload && issue.attachments.length ? `<label class="btn ghost sm">${IC.clip}첨부<input type="file" multiple hidden data-upload></label>` : ''}</div>
          ${issue.attachments.length ? `<div class="row wrap">${issue.attachments.map(a => `<a class="file-tile" href="${fileUrl(a.id)}" target="_blank" rel="noopener">${/^image\//.test(a.mime) ? `<img src="${fileUrl(a.id)}" style="width:32px;height:32px;object-fit:cover;border-radius:4px">` : '📄'}<span class="ellipsis">${esc(a.name)}</span><span class="faint">${fmtSize(a.size)}</span></a>`).join('')}</div>`
          : canUpload ? `<label class="ip-empty" data-drop>${IC.upload}파일을 끌어다 놓거나 클릭<input type="file" multiple hidden data-upload></label>` : '<div class="ip-none">없음</div>'}
        </section>
        <section class="ip-sec">
          <div class="tabs ip-tabs"><a href="#" class="${tab === 'comments' ? 'active' : ''}" data-tab="comments">댓글<span class="ip-cnt">${issue.comments.length}</span></a><a href="#" class="${tab === 'activity' ? 'active' : ''}" data-tab="activity">활동 기록</a></div>
          <div class="ip-tabbody">${tab === 'comments' ? `
            ${store.can('comment.create') ? `<div class="ip-composer">${avatar(store.me, 'lg')}<div class="ip-cbox">
              <textarea rows="2" placeholder="댓글 추가 (@멘션)" data-comment aria-label="댓글"></textarea>
              <div class="ip-cbar"><button type="button" class="btn ghost icon sm" data-mention title="멘션" aria-label="멘션">${IC.at}</button><span class="grow"></span><kbd>Ctrl</kbd><kbd>Enter</kbd><button class="btn primary sm" data-comment-send>댓글</button></div>
            </div></div>` : ''}
            ${[...issue.comments].reverse().map(c => `<div class="comment">${avatar(c.user_id, 'lg')}<div class="grow"><div class="row"><b>${esc(userName(c.user_id))}</b><span class="faint small">${fmtDateTime(c.created_at)}${c.edited_at ? ' (수정됨)' : ''}</span>
              ${c.user_id === store.me.id || issue.access.manage ? `<span class="grow"></span>${c.user_id === store.me.id ? `<button class="btn sm ghost" data-cedit="${c.id}">수정</button>` : ''}<button class="btn sm ghost danger" data-cdel="${c.id}">삭제</button>` : ''}</div>
              <div class="md" style="white-space:pre-wrap" data-cbody="${c.id}">${md(c.body)}</div>${rxBar(c.id, c.reactions)}</div></div>`).join('')}`
          : `<div class="ip-activity">${issue.activity.map(a => `<div class="activity-item">${avatar(a.user_id, 'sm')} <b>${esc(userName(a.user_id))}</b>님이 <b>${esc(FIELD_LABEL[a.field] || a.field)}</b> 변경: <span class="faint">${esc(fmtVal(a.field, a.old_value))}</span> → ${esc(fmtVal(a.field, a.new_value))} <span class="faint">/ ${ago(a.created_at)}</span></div>`).join('')}
              <div class="activity-item">${avatar(issue.reporter_id, 'sm')} <b>${esc(userName(issue.reporter_id))}</b>님이 이슈를 만들었습니다 <span class="faint">/ ${fmtDateTime(issue.created_at)}</span></div></div>`}</div>
        </section>
      </div>
      <aside class="ip-side">
        <div class="ip-group">
          ${prop('상태', sel('status', S_.STATUSES, S_.STATUS_LABEL, issue.status))}
          ${prop('우선순위', sel('priority', S_.PRIORITIES, S_.PRIORITY_LABEL, issue.priority))}
          ${prop('유형', sel('type', S_.TYPES, S_.TYPE_LABEL, issue.type))}
        </div>
        <div class="ip-group"><div class="ip-gt">사람</div>
          ${prop('담당자', `<div class="ip-pick" ${ro ? '' : 'data-pick="assignee_id"'}>${issue.assignee_id ? avatar(issue.assignee_id, 'sm', true) : ''}<span class="${issue.assignee_id ? '' : 'ip-ph'}">${esc(userName(issue.assignee_id))}</span>${!ro && issue.assignee_id !== store.me.id ? '<a href="#" class="ip-me" data-assign-me>나에게</a>' : ''}</div>`)}
          ${prop('보고자', `<div class="ip-pick static">${avatar(issue.reporter_id, 'sm')}<span>${esc(userName(issue.reporter_id))}</span></div>`)}
        </div>
        <div class="ip-group"><div class="ip-gt">계획</div>
          ${prop('스프린트', `<select class="input" data-field="sprint_id" ${ro ? 'disabled' : ''}><option value="">백로그</option>${(issue._sprints || []).map(s => `<option value="${s.id}" ${s.id === issue.sprint_id ? 'selected' : ''}>${esc(s.name)}${s.state === 'active' ? ' (진행 중)' : ''}</option>`).join('')}</select>`)}
          ${prop('기한', `<input class="input ${issue.due_date ? '' : 'is-empty'}" type="date" data-field="due_date" value="${esc(issue.due_date || '')}" ${ro ? 'disabled' : ''}>`)}
          ${prop('포인트', `<input class="input" type="number" min="0" data-field="story_points" value="${issue.story_points ?? ''}" ${ro ? 'disabled' : ''} placeholder="없음">`)}
          ${prop('레이블', `<input class="input" data-field="labels" value="${esc(issue.labels.join(', '))}" ${ro ? 'disabled' : ''} placeholder="추가">`)}
          ${prop('상위 이슈', `<div class="ip-pick" ${ro ? '' : 'data-pick="parent_id"'}>${issue.parent ? `${typeIcon(issue.parent.type)}<span class="ellipsis">${esc(issue.parent.key)} ${esc(issue.parent.title)}</span>` : '<span class="ip-ph">없음</span>'}</div>`)}
        </div>
        <div class="ip-meta"><span>생성 <b>${fmtDateTime(issue.created_at)}</b></span><span>수정 <b>${fmtDateTime(issue.updated_at)}</b></span>${issue.resolved_at ? `<span>해결 <b>${fmtDateTime(issue.resolved_at)}</b></span>` : ''}</div>
        ${ro ? `<div class="ip-ro">${IC.lock}편집 권한 없음</div>` : ''}
      </aside>
    </div>`;
    const ta = $('[data-title]', m.body);
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    fit(); ta.addEventListener('input', fit);
    hydrateIssueChips(m.el);
  }

  // ---- emoji reactions on the issue body (target 0) and on each comment (target = comment id)
  let rxBump = null;
  function rxBar(target, list = []) {
    const pills = list.map(r => `<button type="button" class="reaction ${r.users.includes(store.me.id) ? 'mine' : ''} ${rxBump && rxBump.t === target && rxBump.e === r.emoji && Date.now() - rxBump.at < 800 ? 'bump' : ''}"
      data-rx="${esc(r.emoji)}" data-rx-target="${target}" title="${esc(r.users.map(userName).join(', '))}">${r.emoji} ${r.users.length}</button>`).join('');
    return `<div class="reactions ip-rx ${list.length ? '' : 'empty'}" data-rx-bar="${target}">${pills}<button type="button" class="reaction rx-add" data-rx-add="${target}" title="반응 추가" aria-label="반응 추가"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c.9 1.2 2.1 1.8 3.5 1.8s2.6-.6 3.5-1.8M9 9.5h.01M15 9.5h.01"/></svg>${list.length ? '' : '<span>반응</span>'}</button></div>`;
  }
  const rxList = (target) => (target ? issue.comments.find(c => c.id === target)?.reactions : issue.reactions) || [];
  const rxSet = (target, reactions) => {
    if (target) { const c = issue.comments.find(x => x.id === target); if (c) c.reactions = reactions; } else issue.reactions = reactions;
    const bar = $(`[data-rx-bar="${target}"]`, m.el);
    if (bar) bar.outerHTML = rxBar(target, reactions);
  };
  const react = async (target, emoji) => {
    rxBump = { t: target, e: emoji, at: Date.now() };
    // optimistic toggle, then take the server's list
    const cur = rxList(target).map(r => ({ ...r, users: [...r.users] }));
    const hit = cur.find(r => r.emoji === emoji);
    if (hit?.users.includes(store.me.id)) { hit.users = hit.users.filter(u => u !== store.me.id); } else if (hit) hit.users.push(store.me.id); else cur.push({ emoji, users: [store.me.id] });
    rxSet(target, cur.filter(r => r.users.length));
    try { const r = await api.post(`/issues/${issue.id}/reactions`, { emoji, comment_id: target || null }); rxSet(target, r.reactions); }
    catch (err) { toastError(err); }
  };
  unsubs.push(store.on('issue:reaction', (d) => { if (d.issue_id === issue.id && d.by !== store.me.id) rxSet(d.comment_id, d.reactions); }));

  // sprints for the select
  api.get(`/projects/${issue.project_id}`).then(p => { issue._sprints = p.sprints.filter(s => s.state !== 'closed'); render(); }).catch(() => {});
  render();

  // ---- events (delegated, survive re-render)
  m.el.addEventListener('change', (e) => {
    const f = e.target.dataset.field;
    if (!f) return;
    let v = e.target.value;
    if (f === 'due_date') e.target.classList.toggle('is-empty', !v);
    if (f === 'sprint_id') v = v ? Number(v) : null;
    save({ [f]: v });
  });
  m.el.addEventListener('focusout', (e) => {
    if (e.target.matches('[data-title]') && e.target.value.trim() && e.target.value !== issue.title) save({ title: e.target.value.trim() });
  });
  m.el.addEventListener('keydown', (e) => {
    if (e.target.matches('[data-title]') && e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
    if (e.target.matches('[data-desc-input]') && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('[data-desc-save]', m.el).click();
    if (e.target.matches('[data-comment]') && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('[data-comment-send]', m.el).click();
  });
  m.el.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('[data-tab]')) { e.preventDefault(); const nt = t.closest('[data-tab]').dataset.tab; if (onTab) onTab(nt); else switchTab(nt); return; }
    if (t.closest('[data-edit-desc]') && !t.closest('a')) { editingDesc = true; render(); $('[data-desc-input]', m.el)?.focus(); return; }
    if (t.closest('[data-desc-cancel]')) { editingDesc = false; render(); return; }
    if (t.closest('[data-desc-save]')) { const v = $('[data-desc-input]', m.el).value; editingDesc = false; await save({ description: v }); return; }
    if (t.closest('[data-assign-me]')) { e.preventDefault(); e.stopPropagation(); save({ assignee_id: store.me.id }); return; }
    const rx = t.closest('[data-rx]'); if (rx) { react(Number(rx.dataset.rxTarget), rx.dataset.rx); return; }
    const rxAdd = t.closest('[data-rx-add]'); if (rxAdd) { const target = Number(rxAdd.dataset.rxAdd); emojiPicker(rxAdd, (em) => react(target, em)); return; }
    const pick = t.closest('[data-pick]');
    if (pick && canEdit()) {
      if (pick.dataset.pick === 'assignee_id') pickUser(pick, { allowNone: true, onPick: (id) => save({ assignee_id: id }) });
      else if (pick.dataset.pick === 'parent_id') {
        const list = await api.get(`/issues?project_id=${issue.project_id}&type=epic`).catch(() => []);
        const more = await api.get(`/issues?project_id=${issue.project_id}&type=story`).catch(() => []);
        menu(pick, [{ label: '없음', onClick: () => save({ parent_id: null }) }, { sep: true },
          ...[...list, ...more].filter(x => x.id !== issue.id).map(x => ({ html: `${typeIcon(x.type)} <span class="mono small">${esc(x.key)}</span> ${esc(x.title)}`, selected: x.id === issue.parent_id, onClick: () => save({ parent_id: x.id }) }))]);
      }
      return;
    }
    if (t.closest('[data-comment-send]')) {
      const ta = $('[data-comment]', m.el);
      if (!ta.value.trim()) return;
      try { await api.post(`/issues/${issue.id}/comments`, { body: ta.value }); ta.value = ''; await reload(); } catch (err) { toastError(err); }
      return;
    }
    const cdel = t.closest('[data-cdel]');
    if (cdel) { if (await confirmDialog('댓글을 삭제할까요?', { danger: true, okText: '삭제' })) { await api.del(`/issues/${issue.id}/comments/${cdel.dataset.cdel}`).catch(toastError); reload(); } return; }
    const cedit = t.closest('[data-cedit]');
    if (cedit) {
      const c = issue.comments.find(x => x.id === Number(cedit.dataset.cedit));
      const box = $(`[data-cbody="${c.id}"]`, m.el);
      box.innerHTML = `<textarea class="input" rows="3">${esc(c.body)}</textarea><div class="row" style="margin-top:4px"><button class="btn primary sm" data-csave>저장</button><button class="btn sm" data-ccancel>취소</button></div>`;
      $('[data-csave]', box).onclick = async () => { await api.patch(`/issues/${issue.id}/comments/${c.id}`, { body: $('textarea', box).value }).catch(toastError); reload(); };
      $('[data-ccancel]', box).onclick = render;
      return;
    }
    if (t.closest('[data-add-child]')) { openCreateIssue({ project_id: issue.project_id, parent: issue, onCreated: reload }); return; }
    if (t.closest('[data-watch]')) {
      const on = !issue.watchers.includes(store.me.id);
      await api.post(`/issues/${issue.id}/watch`, { watch: on });
      reload(); return;
    }
    if (t.closest('[data-share]')) { shareIssue(issue); return; }
    if (t.closest('[data-copy-link]')) { navigator.clipboard?.writeText(`${location.origin}/#/issue/${issue.key}`); toast('링크가 복사되었습니다.', 'ok'); return; }
    if (t.closest('[data-mention]')) { const ta = $('[data-comment]', m.el); ta.focus(); ta.setRangeText((ta.selectionStart && !/\s/.test(ta.value[ta.selectionStart - 1]) ? ' @' : '@'), ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); return; }
    if (t.closest('[data-more]')) {
      menu(t.closest('[data-more]'), [
        { label: '링크 복사', icon: '🔗', onClick: () => { navigator.clipboard?.writeText(`${location.origin}/#/issue/${issue.key}`); toast('링크가 복사되었습니다.', 'ok'); } },
        { label: '키 복사', icon: '📋', onClick: () => { navigator.clipboard?.writeText(issue.key); toast(`${issue.key} 복사됨`, 'ok'); } },
        store.can('issue.delete') && issue.access.write && { sep: true },
        store.can('issue.delete') && issue.access.write && { label: '이슈 삭제', icon: '🗑', danger: true, onClick: async () => {
          if (!await confirmDialog(`${issue.key} "${issue.title}"을(를) 삭제할까요?\n이 작업은 되돌릴 수 없습니다.`, { danger: true, okText: '삭제' })) return;
          try { await api.del(`/issues/${issue.id}`); toast('삭제되었습니다.', 'ok'); m.close(); } catch (err) { toastError(err); }
        } },
      ].filter(Boolean), { align: 'right' });
    }
  });
  const upload = async (files) => {
    if (!files.length) return;
    const fd = new FormData();
    files.forEach(f => fd.append('files', f));
    fd.append('issue_id', issue.id);
    try { await api('POST', '/files', fd); reload(); } catch (err) { toastError(err); }
  };
  m.el.addEventListener('change', (e) => { if (e.target.matches('[data-upload]')) upload([...e.target.files]); });
  m.el.addEventListener('dragover', (e) => { const z = e.target.closest('[data-drop]'); if (!z) return; e.preventDefault(); z.classList.add('over'); });
  m.el.addEventListener('dragleave', (e) => { const z = e.target.closest('[data-drop]'); if (z && !z.contains(e.relatedTarget)) z.classList.remove('over'); });
  m.el.addEventListener('drop', (e) => { const z = e.target.closest('[data-drop]'); if (!z) return; e.preventDefault(); z.classList.remove('over'); upload([...e.dataTransfer.files]); });
  return { close: m.close, setTab: switchTab };
}

const FIELD_LABEL = { title: '요약', description: '설명', status: '상태', priority: '우선순위', type: '유형', assignee_id: '담당자', labels: '레이블', due_date: '기한', story_points: '스토리 포인트', parent_id: '상위 이슈', sprint_id: '스프린트' };
function fmtVal(field, v) {
  if (v == null || v === '') return '없음';
  if (field === 'status') return S().STATUS_LABEL[v] || v;
  if (field === 'priority') return S().PRIORITY_LABEL[v] || v;
  if (field === 'type') return S().TYPE_LABEL[v] || v;
  if (field === 'assignee_id') return userName(Number(v));
  if (field === 'description') return v.length > 40 ? v.slice(0, 40) + '…' : v;
  return v;
}

export function shareIssue(issue) {
  const chans = [...store.channels.values()].filter(c => !c.archived);
  const form = el(`<div class="col">
    <label class="field">채널 / DM<select class="input" data-ch>${chans.map(c => `<option value="${c.id}">${c.type === 'dm' ? '✉ ' : c.type === 'private' ? '🔒 ' : '# '}${esc(store.channelLabel(c))}</option>`).join('')}</select></label>
    <label class="field">메시지 (선택)<textarea class="input" rows="3" data-note placeholder="이 이슈 확인 부탁드립니다"></textarea></label>
    <div class="issue-card-embed">${typeIcon(issue.type)} <b class="mono">${esc(issue.key)}</b> ${esc(issue.title)} ${statusBadge(issue.status)}</div></div>`);
  const m = modal({ title: '채널에 이슈 공유', body: form, foot: '<button class="btn" data-close>취소</button><button class="btn primary" data-ok>공유</button>' });
  $('[data-ok]', m.el).onclick = async () => {
    try { await api.post(`/issues/${issue.id}/share`, { channel_id: Number($('[data-ch]', form).value), note: $('[data-note]', form).value }); toast('공유되었습니다.', 'ok'); m.close(); }
    catch (e) { toastError(e); }
  };
}
