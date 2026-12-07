import { api } from '../api.js';
import { store } from '../store.js';
import { $, esc, avatar, userName, typeIcon, statusBadge, prioIcon, ago, hydrateIssueChips, swapIn } from '../ui.js';
import { issueTable, bindIssueTable, openCreateIssue } from './issue.js';
import { getQuery, queryUpdater } from '../router.js';

const FIELD = { status: '상태', assignee_id: '담당자', priority: '우선순위', title: '요약', description: '설명', type: '유형', labels: '레이블', due_date: '기한', sprint_id: '스프린트', parent_id: '상위 이슈', story_points: '스토리 포인트' };

// ---------------------------------------------------------------- home: 계기판 + 탭 목록
// Stat strip with a 7-day trend line per number, one tabbed issue list (assigned / reported / watching,
// tab kept in the URL as ?tab=), projects with progress, and recent activity as a timeline.
const TABS = [['mine', '나에게 할당됨', '할당된 미완료 이슈가 없습니다 🎉'], ['reported', '내가 보고함', '보고한 미완료 이슈가 없습니다.'], ['replies', '내 댓글에 달린 답글', '아직 답글이 없습니다.'], ['watching', '지켜보는 중', '지켜보는 미완료 이슈가 없습니다.'], ['owned', '내 프로젝트', '내 프로젝트에 미완료 이슈가 없습니다.']];
const STATS = [
  ['assigned_open', '나에게 할당된 미완료 이슈', 'var(--text)', 'var(--accent)'],
  ['in_progress', '진행 중', 'var(--s-progress)', 'var(--s-progress)'],
  ['overdue', '기한 초과', 'var(--danger)', 'var(--danger)'],
  ['done_7d', '최근 7일 완료', 'var(--ok)', 'var(--ok)'],
];
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];

function sparkline(values = [], color) {
  const W = 76, H = 28, P = 3;
  if (values.length < 2) return '';
  const max = Math.max(...values), min = Math.min(...values), span = max - min;
  const x = (k) => P + k * (W - 2 * P) / (values.length - 1);
  const y = (v) => span ? H - P - (v - min) / span * (H - 2 * P) : H / 2;
  const pts = values.map((v, k) => `${x(k).toFixed(1)},${y(v).toFixed(1)}`);
  const last = values.length - 1;
  return `<svg class="dash-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true" style="--c:${color}">
    <path class="area" d="M${pts[0]} L${pts.join(' L')} L${x(last).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z"/>
    <polyline class="line" points="${pts.join(' ')}"/><circle cx="${x(last).toFixed(1)}" cy="${y(values[last]).toFixed(1)}" r="2.6"/></svg>`;
}

function dueLabel(due, status) {
  if (!due) return '<span class="dash-due none">기한 없음</span>';
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = new Date(String(due).slice(0, 10) + 'T00:00:00');
  if (isNaN(d)) return `<span class="dash-due">${esc(due)}</span>`;
  const diff = Math.round((d - today) / 864e5);
  const done = status === 'done' || status === 'drop';
  if (diff < 0) return `<span class="dash-due ${done ? '' : 'late'}">${diff === -1 ? '어제' : `${d.getMonth() + 1}/${d.getDate()} (${WEEKDAY[d.getDay()]})`}</span>`;
  if (diff === 0) return `<span class="dash-due ${done ? '' : 'soon'}">오늘</span>`;
  if (diff === 1) return '<span class="dash-due">내일</span>';
  return `<span class="dash-due">${d.getMonth() + 1}/${d.getDate()} (${WEEKDAY[d.getDay()]})</span>`;
}

// 조사: pick 으로/로 by the last syllable (ㄹ받침 takes 로)
const ro = (w) => { const c = String(w).trim().slice(-1).charCodeAt(0) - 0xAC00; return c >= 0 && c <= 11171 && c % 28 && c % 28 !== 8 ? '으로' : '로'; };
function activityText(a) {
  if (a.field === 'status') { const l = store.meta.STATUS_LABEL[a.new_value] || a.new_value; return `상태를 ${l}${ro(l)} 변경`; }
  if (a.field === 'assignee_id') return a.new_value ? `${userName(Number(a.new_value))}에게 할당` : '담당자 해제';
  return `${FIELD[a.field] || a.field} 변경`;
}

export async function renderDashboard(root) {
  let d = await api.get('/dashboard');
  const hour = new Date().getHours();
  const greet = hour < 12 ? '좋은 아침입니다' : hour < 18 ? '좋은 오후입니다' : '좋은 저녁입니다';
  const tabOf = (qs) => TABS.some(t => t[0] === qs.get('tab')) ? qs.get('tab') : 'mine';
  let tab = tabOf(getQuery());

  root.innerHTML = `<div class="page dash">
    <div class="page-head"><div class="grow"><h1>${greet}, ${esc(store.me.display_name)}님 👋</h1></div></div>
    <div class="card dash-stats" data-stats></div>
    <div class="dash-grid">
      <div class="card dash-list">
        <div class="dash-tabs" role="tablist" data-tabs></div>
        <div data-rows></div>
      </div>
      <div class="dash-side">
        <div class="card"><div class="card-head"><h3 class="grow">프로젝트</h3><a href="#/projects" class="small">전체</a></div><div class="card-body dash-projects" data-projects></div></div>        <div class="card"><div class="card-head"><h3>최근 활동</h3></div><div class="card-body dash-activity" data-activity></div></div>
      </div>
    </div></div>`;

  const SEEN_KEY = `th_replies_seen_${store.me.id}`;
  let seen = '', seenT = 0; try { seen = localStorage.getItem(SEEN_KEY) || ''; } catch {}
  const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
  const freshReplies = () => (d.replies || []).filter(r => !seen || r.created_at > seen).length;
  const drawStats = () => {
    $('[data-stats]', root).innerHTML = STATS.map(([k, label, num, line]) => `<div class="dash-stat">
      <div class="dash-num" style="color:${k === 'overdue' && !d.stats[k] ? 'var(--text)' : num}">${d.stats[k]}</div>
      <div class="dash-lbl">${label}</div>${sparkline(d.trend?.[k], line)}</div>`).join('');
  };
  const drawTabs = () => {
    const fresh = freshReplies();
    $('[data-tabs]', root).innerHTML = TABS.map(([k, label]) => `<a href="#/?tab=${k}" role="tab" aria-selected="${k === tab}" class="${k === tab ? 'active' : ''}" data-tab="${k}">${label}<span class="cnt ${k === 'replies' && fresh ? 'fresh' : ''}" ${k === 'replies' && fresh ? `title="새 답글 ${fresh}"` : ''}>${d[k]?.length || 0}</span></a>`).join('');
  };
  const drawRows = () => {
    if (tab === 'replies') return drawReplies();
    const [, , empty] = TABS.find(t => t[0] === tab);
    const list = (d[tab] || []).slice(0, 12);
    $('[data-rows]', root).innerHTML = list.length ? `<table class="dash-table"><tbody>${list.map(i => `<tr class="clickable" data-key="${esc(i.key)}">
      <td class="c-type">${typeIcon(i.type)}</td><td class="c-key">${esc(i.key)}</td><td class="c-title"><span class="ellipsis">${esc(i.title)}</span></td>
      <td class="c-status">${statusBadge(i.status)}</td><td class="c-due">${dueLabel(i.due_date, i.status)}</td><td class="c-upd">${ago(i.updated_at)}</td></tr>`).join('')}</tbody></table>
      ${tab === 'mine' ? '<div class="dash-more"><a href="#/issues">전체 보기</a></div>' : ''}` : `<div class="empty">${empty}</div>`;
  };
  const drawProjects = () => {
    const own = new Set(d.owned_projects || []);
    const list = [...store.projects.values()].filter(p => !p.archived).sort((a, b) => (own.has(b.id) ? 1 : 0) - (own.has(a.id) ? 1 : 0));
    const box = $('[data-projects]', root);
    box.innerHTML = list.slice(0, 6).map(p => {
      const total = Object.values(p.counts || {}).reduce((a, b) => a + b, 0), done = p.counts?.done || 0;
      const mineTag = own.has(p.id) ? '<span class="dash-own">내 프로젝트</span>' : '';
      const canAdd = !total && store.can('issue.create') && p.access?.write;
      return `<div class="dash-proj-wrap"><a href="#/project/${p.id}/board" class="dash-proj"><span class="row between"><span class="row" style="gap:6px;min-width:0"><b class="ellipsis">${esc(p.name)}</b>${mineTag}</span><span class="faint small">${done}/${total}</span></span><span class="progress"><span style="width:${total ? Math.round(done / total * 100) : 0}%"></span></span></a>
        ${canAdd ? `<button type="button" class="btn ghost sm dash-proj-add" data-new-issue="${p.id}">＋ 이슈 만들기</button>` : ''}</div>`;
    }).join('') || '<div class="faint small">접근 가능한 프로젝트가 없습니다.</div>';
    box.onclick = (e) => { const b = e.target.closest('[data-new-issue]'); if (b) openCreateIssue({ project_id: Number(b.dataset.newIssue) }); };
  };
  const drawActivity = () => {
    $('[data-activity]', root).innerHTML = d.activity.length ? `<ol class="dash-tl">${d.activity.map(a => `<li>${avatar(a.user_id, 'sm')}<div class="grow">
      <div><b>${esc(userName(a.user_id))}</b> <a href="#/issue/${esc(a.key)}-${a.number}">${esc(a.key)}-${a.number}</a> <span>${esc(activityText(a))}</span></div>
      <div class="faint small">${ago(a.created_at)}</div></div></li>`).join('')}</ol>` : '<div class="faint small">활동이 없습니다.</div>';
  };
  // Replies to my comments / thread messages (a tab of the list). "새" = newer than the last time I opened this tab (per browser).
  const drawReplies = () => {
    const rs = d.replies || [];
    $('[data-rows]', root).innerHTML = rs.length ? '<div class="dash-replies">' + rs.map(r => `<a class="dash-reply ${!seen || r.created_at > seen ? 'new' : ''}" href="${esc(r.link)}">
        ${avatar(r.user_id, 'sm')}
        <span class="dash-reply-main">
          <span class="dash-reply-head"><b>${esc(userName(r.user_id))}</b> ${r.kind === 'issue' ? `<span class="mono">${esc(r.key)}</span> 댓글` : `${r.channel ? `#${esc(r.channel)}` : 'DM'} 스레드`}<span class="dash-reply-time">${ago(r.created_at)}</span></span>
          <span class="dash-reply-body">${esc(clip(r.body, 90))}</span>
          ${r.mine ? `<span class="dash-reply-mine">내 글: ${esc(clip(r.mine, 60))}</span>` : ''}
        </span></a>`).join('') + '</div>' : '<div class="empty">아직 답글이 없습니다.</div>';
    // opening the tab marks them seen (after a moment), so the next visit only highlights newer replies
    clearTimeout(seenT);
    if (rs[0]) seenT = setTimeout(() => { if (tab !== 'replies') return; try { localStorage.setItem(SEEN_KEY, rs[0].created_at); } catch {} seen = rs[0].created_at; drawTabs(); }, 1500);
  };
  const drawAll = () => { drawStats(); drawTabs(); drawRows(); drawProjects(); drawActivity(); hydrateIssueChips(root); };
  drawAll();
  bindIssueTable(root);

  // live refresh when issues change anywhere
  let t;
  const refresh = () => { clearTimeout(t); t = setTimeout(async () => { try { d = await api.get('/dashboard'); drawAll(); } catch {} }, 400); };
  const offs = ['issue:updated', 'issue:created', 'issue:deleted', 'issues:refresh'].map(ev => store.on(ev, refresh));
  const cleanup = () => { clearTimeout(t); offs.forEach(f => f()); };
  cleanup.update = (_, qs) => { // tab switch = URL change, no full reload
    const prev = TABS.findIndex(x => x[0] === tab);
    tab = tabOf(qs);
    const next = TABS.findIndex(x => x[0] === tab);
    drawTabs(); drawRows();
    if (next !== prev) swapIn($('[data-rows]', root), Math.sign(next - prev));
    return true;
  };
  return cleanup;
}

// Issue search — "스포트라이트" (Raycast style): a hero search box, four quick views with live counts,
// and the matching issues as a card grid. View and query live in the URL (?view=&q=).
const SPOT_VIEWS = [
  ['mine', '내 미완료', 'var(--accent)'],
  ['urgent', '긴급', 'var(--danger)'],
  ['review', '검토 대기', 'var(--s-review)'],
  ['today', '오늘 업데이트', 'var(--ok)'],
];
const CLOSED = ['done', 'drop'];
const PRIO_RANK = { highest: 0, high: 1, medium: 2, low: 3, lowest: 4 };
// Unified search result kinds (shown when the box has a query).
const UNI = [
  ['all', '전체'], ['issues', '이슈'], ['messages', '대화'], ['comments', '댓글'],
  ['projects', '프로젝트'], ['channels', '채널'], ['users', '사람'],
];
export async function renderMyIssues(root) {
  const viewOf = (qs) => (SPOT_VIEWS.some(v => v[0] === qs.get('view')) ? qs.get('view') : 'mine');
  const kindOf = (qs) => (UNI.some(v => v[0] === qs.get('type')) ? qs.get('type') : 'all');
  const st = { view: viewOf(getQuery()), q: getQuery().get('q') || '', kind: kindOf(getQuery()) };
  const syncUrl = queryUpdater(() => ({ view: st.view === 'mine' ? '' : st.view, q: st.q, type: st.q.trim() && st.kind !== 'all' ? st.kind : '' }));
  root.innerHTML = `<div class="page spot-page">
    <section class="spot-hero">
      <h1>무엇을 찾고 있나요?</h1>
      <label class="spot-search"><svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="7" cy="7" r="4.75"/><path d="M10.5 10.5L14 14"/></svg>
        <input type="search" data-q placeholder="이슈, 대화, 댓글, 프로젝트, 채널, 사람 검색" aria-label="통합 검색" autocomplete="off"></label>
      <div class="spot-views" role="group" aria-label="빠른 보기" data-views></div>
      <div class="uni-tabs seg-slide" role="tablist" aria-label="검색 결과 종류" data-kinds hidden></div>
    </section>
    <div class="card spot-list" data-cards></div>
    <div class="uni" data-uni hidden></div>
  </div>`;
  const qIn = $('[data-q]', root);
  qIn.value = st.q;
  let all = [];
  const todayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const VIEW_FN = {
    mine: (i) => i.assignee_id === store.me.id && !CLOSED.includes(i.status),
    urgent: (i) => i.priority === 'highest' && !CLOSED.includes(i.status),
    review: (i) => i.status === 'review',
    today: (i) => new Date(i.updated_at).getTime() >= todayStart(),
  };
  const terms = () => st.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matchQ = (i) => { const hay = `${i.key} ${i.title}`.toLowerCase(); return terms().every(t => hay.includes(t)); };
  const hl = (text) => {
    const ts = terms(); let s = esc(text); if (!ts.length) return s;
    const re = new RegExp('(' + ts.map(t => esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
    return s.replace(re, '<mark>$1</mark>');
  };
  const list = (v) => all.filter(i => VIEW_FN[v](i) && matchQ(i))
    .sort((a, b) => (PRIO_RANK[a.priority] ?? 9) - (PRIO_RANK[b.priority] ?? 9) || String(b.updated_at).localeCompare(String(a.updated_at)));
  // One issue per row: priority, key, title, status, project, updated, assignee
  const card = (i, n) => `<a class="spot-row" href="#/issue/${esc(i.key)}" style="--i:${Math.min(n, 16)}">
      ${prioIcon(i.priority)}<span class="mono spot-key">${hl(i.key)}</span>
      <span class="spot-title">${hl(i.title)}</span>
      ${statusBadge(i.status)}
      <span class="spot-proj">${esc(i.project_name || '')}</span>
      <span class="spot-time">${ago(i.updated_at)}</span>
      ${i.assignee_id ? avatar(i.assignee_id, 'sm') : '<span class="avatar sm spot-none" title="미지정"></span>'}
    </a>`;
  // ---- unified search (query present): server-side search across every kind
  let res = null, resQ = '', seq = 0;
  const snip = (text, n = 140) => {
    const s = String(text || '').replace(/\s+/g, ' ').trim(); const t = terms()[0];
    if (!t) return s.slice(0, n);
    const i = s.toLowerCase().indexOf(t); const from = Math.max(0, i - 40);
    return (from ? '…' : '') + s.slice(from, from + n) + (from + n < s.length ? '…' : '');
  };
  const who = (id) => (id ? store.users.get(id) : null);
  const ROW = {
    issues: (i) => `<a class="uni-row" href="#/issue/${esc(i.key)}"><span class="uni-ic k-issue">${typeIcon(i.type)}</span>
      <span class="uni-main"><span class="uni-t"><span class="mono uni-key">${hl(i.key)}</span>${hl(i.title)}</span><span class="uni-s">${esc(i.project_name || '')}${i.assignee_id ? ' / 담당 ' + hl(userName(i.assignee_id)) : ''}${i.reporter_id && i.reporter_id !== i.assignee_id ? ' / 보고 ' + hl(userName(i.reporter_id)) : ''}</span></span>
      ${statusBadge(i.status)}<span class="uni-when">${ago(i.updated_at)}</span></a>`,
    messages: (m) => { const u = who(m.user_id);
      const others = (m.dm_members || []).filter(id => id !== store.me.id).map(id => userName(id));
      const where = m.channel_type === 'dm' ? `다이렉트 메시지${others.length ? ' / ' + esc(others.join(', ')) : ''}` : `# ${esc(m.channel_name)}`;
      return `<a class="uni-row" href="#/channel/${m.channel_id}/${m.parent_id || m.id}">${u ? avatar(u, 'lg') : '<span class="avatar lg uni-bot">T</span>'}
      <span class="uni-main"><span class="uni-t"><b>${hl(u ? u.display_name : 'TeamHub')}</b><span class="uni-where">${where}${m.parent_id ? ' / 스레드' : ''}</span></span><span class="uni-body">${hl(snip(m.body))}</span></span>
      <span class="uni-when">${ago(m.created_at)}</span></a>`; },
    comments: (c) => { const u = who(c.user_id);
      return `<a class="uni-row" href="#/issue/${esc(c.issue_key)}">${u ? avatar(u, 'lg') : '<span class="avatar lg uni-bot">?</span>'}
      <span class="uni-main"><span class="uni-t"><b>${hl(u ? u.display_name : '알 수 없음')}</b><span class="uni-where"><span class="mono">${esc(c.issue_key)}</span> ${esc(c.issue_title)}</span></span><span class="uni-body">${hl(snip(c.body))}</span></span>
      <span class="uni-when">${ago(c.created_at)}</span></a>`; },
    projects: (p) => `<a class="uni-row" href="#/project/${p.id}/board"><span class="uni-ic k-proj">${esc(p.key.slice(0, 2))}</span>
      <span class="uni-main"><span class="uni-t">${hl(p.name)}<span class="mono uni-key sm">${hl(p.key)}</span></span>${p.description ? `<span class="uni-s">${hl(snip(p.description, 100))}</span>` : ''}</span>
      ${p.archived ? '<span class="pill">보관됨</span>' : ''}<span class="uni-when">${p.visibility === 'private' ? '비공개' : '공개'}</span></a>`,
    channels: (c) => `<a class="uni-row" href="#/channel/${c.id}"><span class="uni-ic k-ch">${c.type === 'private' ? '🔒' : '#'}</span>
      <span class="uni-main"><span class="uni-t">${hl(c.name)}</span>${c.topic ? `<span class="uni-s">${hl(c.topic)}</span>` : ''}</span>
      ${c.archived ? '<span class="pill">보관됨</span>' : ''}${store.channels.has(c.id) ? '<span class="uni-when">참여 중</span>' : ''}</a>`,
    users: (u) => `<a class="uni-row" href="#/people?u=${u.id}&q=${encodeURIComponent(u.username)}">${avatar(u, 'lg', true)}
      <span class="uni-main"><span class="uni-t">${hl(u.display_name)}<span class="uni-where">@${hl(u.username)}</span></span><span class="uni-s">${[u.title, u.email].filter(Boolean).map(esc).join(' / ')}</span></span></a>`,
  };
  const counts = () => Object.fromEntries(UNI.slice(1).map(([k]) => [k, res?.[k]?.length || 0]));
  const drawUni = (animate) => {
    const c = counts(), total = Object.values(c).reduce((a, b) => a + b, 0);
    // A chosen kind with no hits for the new query falls back to "전체" instead of an empty page.
    const kind = st.kind !== 'all' && !c[st.kind] && total ? 'all' : st.kind;
    // Tabs are built once and then updated in place so the sliding thumb glides between them.
    const kb = $('[data-kinds]', root);
    if (!kb.querySelector('[data-kind]')) kb.insertAdjacentHTML('beforeend', UNI.map(([k, l]) => `<button type="button" role="tab" data-kind="${k}">${l}<b></b></button>`).join(''));
    UNI.forEach(([k]) => { const b = kb.querySelector(`[data-kind="${k}"]`); const on = kind === k;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on); b.toggleAttribute('data-zero', k !== 'all' && !c[k]);
      b.querySelector('b').textContent = k === 'all' ? total : c[k]; });
    const box = $('[data-uni]', root);
    if (!res) { box.innerHTML = ''; return; }
    const section = (k, items, more) => `<section class="uni-sec"><h3>${UNI.find(x => x[0] === k)[1]}<b>${items.length + more}</b>${more ? `<button type="button" class="uni-more" data-kind="${k}">${items.length + more}개 모두 보기</button>` : ''}</h3>
      <div class="card uni-list">${items.map(ROW[k]).join('')}</div></section>`;
    box.innerHTML = !total ? '<div class="empty spot-empty">검색 결과가 없습니다.</div>'
      : kind === 'all' ? UNI.slice(1).filter(([k]) => c[k]).map(([k]) => section(k, res[k].slice(0, 5), Math.max(0, c[k] - 5))).join('')
      : section(kind, res[kind], 0);
    if (animate) swapIn(box);
    hydrateIssueChips?.(box);
  };
  const runSearch = async () => {
    const q = st.q.trim(); const my = ++seq;
    if (!q) { res = null; resQ = ''; return; }
    if (q === resQ && res) return drawUni(false);
    try { const r = await api.get(`/search?q=${encodeURIComponent(q)}`); if (my !== seq) return; res = r; resQ = q; drawUni(false); }
    catch (e) { if (my === seq) { res = null; drawUni(false); } }
  };
  const draw = (animate = true) => {
    const searching = !!st.q.trim();
    $('[data-views]', root).hidden = searching;
    $('[data-kinds]', root).hidden = !searching;
    $('[data-cards]', root).hidden = searching;
    $('[data-uni]', root).hidden = !searching;
    if (searching) { if (res && resQ === st.q.trim()) drawUni(animate); else { drawUni(false); runSearch(); } return; }
    $('[data-views]', root).innerHTML = SPOT_VIEWS.map(([k, l, c]) => `<button type="button" class="spot-view ${st.view === k ? 'on' : ''}" data-view="${k}" aria-pressed="${st.view === k}"><span class="spot-vn"><i style="background:${c}"></i>${l}</span><span class="spot-vc">${list(k).length}</span></button>`).join('');
    const items = list(st.view);
    const box = $('[data-cards]', root);
    box.classList.toggle('anim', animate);
    box.innerHTML = items.length ? items.map(card).join('') : '<div class="empty spot-empty">조건에 맞는 이슈가 없습니다.</div>';
  };
  const load = async () => { all = await api.get('/issues?sort=updated&limit=2000'); draw(); };
  let t;
  qIn.oninput = () => { st.q = qIn.value; syncUrl('type'); clearTimeout(t); t = setTimeout(() => draw(false), 220); };
  root.addEventListener('click', (e) => {
    const k = e.target.closest('[data-kind]');
    if (k) { st.kind = k.dataset.kind; syncUrl(); drawUni(true); window.scrollTo?.({ top: 0 }); return; }
    const v = e.target.closest('button[data-view]'); if (!v) return;
    st.view = v.dataset.view; syncUrl(); draw();
  });
  await load();
  setTimeout(() => qIn.focus(), 50);
  document.body.classList.add('no-topsearch'); // this page has its own big search box
  let rl;
  const offs = ['issue:updated', 'issue:created', 'issue:deleted'].map(ev => store.on(ev, () => { clearTimeout(rl); rl = setTimeout(load, 300); }));
  const cleanup = () => { offs.forEach(f => f()); document.body.classList.remove('no-topsearch'); };
  cleanup.update = (_, qs) => { st.view = viewOf(qs); st.kind = kindOf(qs); st.q = qs.get('q') || ''; qIn.value = st.q; draw(); return true; };
  return cleanup;
}
