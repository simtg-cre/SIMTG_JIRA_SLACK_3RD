// Global search (Ctrl+K) — "검색창 시안" A+C 기반에 B/D를 더한 조합.
//  A 명령 팔레트: 접두어 모드(> 명령, # 채널, @ 사람), 범위 탭/건수(Tab), 이슈 키 바로 이동, 빈 상태(최근/명령), 키 안내 줄
//  C 맥락 검색: 지금 보는 채널/프로젝트가 범위 칩으로 들어감, 상단바 문구가 위치를 따라감, 사람 얼굴 줄, 트리거에서 펼쳐지는 열림
//  D 미리보기 분할: 오른쪽에 고른 결과 미리보기(이슈 속성/빠른 동작, 메시지 앞뒤 대화), 최근 연 항목
//  B 필터 토큰: is: assignee: project: in: from: 를 자동완성하고 칩으로 굳힘 (서버 /api/search가 해석)
import { api } from '../api.js';
import { store } from '../store.js';
import { $, $$, esc, modal, avatar, userName, typeIcon, statusBadge, prioIcon, ago, md, toast, toastError, menu, reduceMotion, fmtDate, statusOf } from '../ui.js';
import { parseHash } from '../router.js';

let open = null;

// ---------------------------------------------------------------- persistence (per browser)
const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const pushRecent = (k, item, same, max) => save(k, [item, ...load(k).filter(x => !same(x))].slice(0, max));
const rememberQuery = (q) => q && pushRecent('th_recent_q', q, (x) => x === q, 6);
const rememberItem = (it) => pushRecent('th_recent_items', it, (x) => x.href === it.href, 8);

// ---------------------------------------------------------------- context (C)
function context() {
  const path = parseHash().path;
  let m = path.match(/^#\/channel\/(\d+)/);
  if (m) { const c = store.channels.get(Number(m[1])); if (c && c.type !== 'dm' && c.name) return { chip: `in:#${c.name}`, label: `#${c.name}` }; }
  m = path.match(/^#\/project\/(\d+)/);
  if (m) { const p = store.projects.get(Number(m[1])); if (p) return { chip: `project:${p.key}`, label: p.name }; }
  return null;
}
/** Top-bar trigger names the current place ("#demo-project에서 검색"). Called on every route change. */
export function updateSearchTrigger() {
  const t = $('#search-trigger'), label = t && $('[data-label]', t);
  if (!label) return;
  const ctx = context();
  label.innerHTML = ctx ? `<b>${esc(ctx.label)}</b>에서 검색` : esc(label.dataset.default || '');
  t.classList.toggle('has-ctx', !!ctx);
}

// ---------------------------------------------------------------- vocab
const users = () => [...store.users.values()].filter(u => u.active !== 0 && u.active !== false);
const chans = () => [...store.channels.values()].filter(c => c.type !== 'dm' && !c.archived && c.name);
const projs = () => [...store.projects.values()].filter(p => !p.archived);
const FILTERS = [
  { k: 'is', hint: '이슈 상태', values: () => [['open', '완료 안 됨'], ['todo', '할 일'], ['progress', '진행 중'], ['review', '검토 중'], ['done', '완료'], ['drop', 'DROP']] },
  { k: 'assignee', hint: '담당자', values: () => [['@me', '나'], ['none', '담당자 없음'], ...users().map(u => ['@' + u.username, u.display_name])] },
  { k: 'project', hint: '프로젝트', values: () => projs().map(p => [p.key, p.name]) },
  { k: 'in', hint: '채널', values: () => chans().map(c => ['#' + c.name, c.topic || '']) },
  { k: 'from', hint: '보낸 사람', values: () => users().map(u => ['@' + u.username, u.display_name]) },
];
const FILTER_RE = /^(is|assignee|project|in|from):(\S+)$/i;
const COMMANDS = () => [
  store.can('issue.create') && { label: '이슈 만들기', hint: '새 이슈를 만듭니다.', run: () => import('./issue.js').then(v => v.openCreateIssue({})) },
  store.can('channel.create') && { label: '채널 만들기', hint: '공개 또는 비공개 채널을 만듭니다.', run: () => import('./chat.js').then(v => v.openCreateChannel()) },
  store.can('dm.start') && { label: '새 메시지 (DM)', hint: '한 명 이상에게 메시지를 보냅니다.', run: () => import('./chat.js').then(v => v.openNewDM()) },
  store.can('project.create') && { label: '프로젝트 만들기', hint: '이슈를 모을 새 프로젝트를 만듭니다.', run: () => import('./project.js').then(v => v.openCreateProject()) },
  { label: '내 이슈 보기', hint: '나에게 할당된 이슈 목록', href: '#/issues' },
  { label: '모든 프로젝트', hint: '프로젝트 목록', href: '#/projects' },
  { label: '채널 둘러보기', hint: '참여하지 않은 공개 채널까지 보기', href: '#/channels' },
  { label: '테마 설정', hint: '라이트, 다크, 색 테마', href: '#/settings/theme' },
  { label: '글꼴 설정', hint: '앱 전체 글꼴', href: '#/settings/font' },
  { label: '검색창 모양', hint: '상단바 검색창 디자인', href: '#/settings/search' },
  { label: '사이드바 모양', hint: '섹션 제목 강조 방식', href: '#/settings/sidebar' },
  { label: '언어 설정', hint: '한국어, English', href: '#/settings/language' },
  { label: '내 프로필', hint: '이름, 직함, 상태 메시지', href: '#/settings/profile' },
  { label: '테마 전환', hint: '라이트 ↔ 다크', run: () => import('./settings.js').then(v => v.applyTheme(v.currentTheme() === 'dark' ? 'light' : 'dark')) },
].filter(Boolean);
const SCOPES = [['all', '전체'], ['issues', '이슈'], ['messages', '메시지'], ['channels', '채널'], ['users', '사람'], ['projects', '프로젝트']];
const KEY_RE = /^[A-Za-z][A-Za-z0-9]{1,9}-\d+$/;
const ICO = (d) => `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  search: ICO('<circle cx="7" cy="7" r="4.3"/><path d="M10.3 10.3l3.3 3.3"/>'),
  hash: ICO('<path d="M6.5 2.5l-1 11M11 2.5l-1 11M3 6h10.5M2.5 10H13"/>'),
  folder: ICO('<path d="M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z"/>'),
  bolt: ICO('<path d="M9 2L4 9h4l-1 5 5-7H8z"/>'),
  arrow: ICO('<path d="M3 8h10M9 4l4 4-4 4"/>'),
  clock: ICO('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3l2 1.5"/>'),
  filter: ICO('<path d="M2.5 4h11M4.5 8h7M6.5 12h3"/>'),
  msg: ICO('<path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5z"/>'),
};
const hl = (text, q) => {
  text = String(text ?? '');
  if (!q) return esc(text);
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  return i < 0 ? esc(text) : esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length));
};
const chName = (id) => { const c = store.channels.get(id); return c ? (c.type === 'dm' ? 'DM' : '#' + c.name) : ''; };

// ---------------------------------------------------------------- palette
export function openSearch(initial = '') {
  if (open) { open.focus(); return; }
  const ctx = context();
  const body = document.createElement('div');
  body.className = 'sp';
  body.innerHTML = `
    <div class="sp-in">${I.search}<span class="sp-chips"></span><span class="sp-mode" hidden></span>
      <input placeholder="검색하거나  > 명령 / # 채널 / @ 사람 / is:open 필터" autocomplete="off" spellcheck="false" aria-label="검색"><kbd>Esc</kbd></div>
    <div class="sp-scopes" role="tablist" hidden></div>
    <div class="sp-split"><div class="sp-list" role="listbox"></div><div class="sp-pv" aria-live="polite"></div></div>
    <div class="sp-hints"><span><kbd>↑</kbd><kbd>↓</kbd> 이동</span><span><kbd>↵</kbd> 열기</span><span><kbd>Ctrl</kbd><kbd>↵</kbd> 새 창</span><span><kbd>Tab</kbd> 범위</span>
      <span class="grow"></span><span class="sp-fhelp">${I.filter}${FILTERS.map(f => `<code data-ins="${f.k}:">${f.k}:</code>`).join('')}</span></div>`;
  const m = modal({ title: null, body, size: 'search', onClose: () => { open = null; } });
  open = { focus: () => input.focus() };
  const input = $('input', body), chipsEl = $('.sp-chips', body), modeEl = $('.sp-mode', body);
  const scopesEl = $('.sp-scopes', body), list = $('.sp-list', body), pv = $('.sp-pv', body);

  const S = { chips: ctx ? [ctx.chip] : [], scope: 'all', items: [], active: 0, res: null, resFor: null, stagger: true, seq: 0, timer: 0 };

  // C: open out of the top-bar trigger
  const trg = $('#search-trigger');
  if (trg && !reduceMotion()) {
    const a = trg.getBoundingClientRect(), b = m.el.getBoundingClientRect();
    m.el.style.transformOrigin = 'top center';
    m.el.animate([
      { transform: `translate(${(a.left + a.width / 2) - (b.left + b.width / 2)}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`, opacity: 0.3 },
      { transform: 'none', opacity: 1 },
    ], { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }

  // ---------------------------------------------------------------- chips (B + C)
  function drawChips() {
    chipsEl.innerHTML = S.chips.map((c, i) => {
      const [, k, v] = c.match(FILTER_RE) || [, '', c];
      return `<span class="sp-chip"><b>${esc(k)}:</b>${esc(v)}<button type="button" data-rm="${i}" aria-label="${esc(c)} 필터 지우기">×</button></span>`;
    }).join('');
  }
  const addChip = (c) => { S.chips = [...S.chips.filter(x => x.split(':')[0] !== c.split(':')[0]), c]; drawChips(); };
  chipsEl.onclick = (e) => { const b = e.target.closest('[data-rm]'); if (b) { S.chips.splice(Number(b.dataset.rm), 1); drawChips(); S.stagger = true; update(); input.focus(); } };

  // ---------------------------------------------------------------- item builders
  const row = (it, html) => ({ ...it, html });
  const issueRow = (i, q) => row({ type: 'issue', href: `#/issue/${i.key}`, data: i, label: `${i.key} ${i.title}` },
    `${typeIcon(i.type)}<span class="mono sp-key">${hl(i.key, q)}</span><span class="t">${hl(i.title, q)}</span>${statusBadge(i.status)}`);
  const msgRow = (msg, q) => row({ type: 'message', href: `#/channel/${msg.channel_id}/${msg.parent_id || msg.id}`, data: msg, label: msg.body.slice(0, 60) },
    `${avatar(msg.user_id)}<span class="two"><span class="sub">${esc(userName(msg.user_id))} / ${esc(chName(msg.channel_id))} / ${ago(msg.created_at)}</span><span class="t">${hl(msg.body.slice(0, 200), q)}</span></span>`);
  const chanRow = (c, q) => row({ type: 'channel', href: `#/channel/${c.id}`, data: c, label: '#' + c.name },
    `<span class="sym">${c.type === 'private' ? '🔒' : I.hash}</span><span class="t">${hl(c.name, q)}</span><span class="sub">${esc(c.topic || '')}</span>`);
  const userRow = (u, q) => row({ type: 'user', href: `#/people?q=${encodeURIComponent(u.username)}`, data: u, label: u.display_name },
    `${avatar(u, '', true)}<span class="t">${hl(u.display_name, q)} <span class="sub">@${hl(u.username, q)}${u.title ? ' / ' + esc(u.title) : ''}</span></span>`);
  const projRow = (p, q) => row({ type: 'project', href: `#/project/${p.id}/board`, data: p, label: p.name },
    `<span class="sym">${I.folder}</span><span class="t">${hl(p.name, q)}</span><span class="sub mono">${esc(p.key)}</span>`);
  const cmdRow = (c, q) => row({ type: 'command', href: c.href, run: c.run, data: c, label: c.label },
    `<span class="sym">${I.bolt}</span><span class="t">${hl(c.label, q)}</span><span class="sub">${esc(c.hint || '')}</span>`);

  // ---------------------------------------------------------------- render
  function update() {
    const v = input.value;
    const text = v.trim();
    const word = v.slice(0, input.selectionStart ?? v.length).split(/\s/).pop() || '';
    let groups = [], mode = '';
    S.scopeCounts = null;

    const fsug = word.match(/^(is|assignee|project|in|from):(\S*)$/i);
    if (fsug) {                                                     // B: value suggestions for a filter
      const f = FILTERS.find(x => x.k === fsug[1].toLowerCase()), part = fsug[2].toLowerCase();
      const vals = f.values().filter(([val, lab]) => !part || val.toLowerCase().includes(part) || String(lab).toLowerCase().includes(part)).slice(0, 12);
      mode = `${f.hint} 필터`;
      groups.push([`${f.k}: ${f.hint}`, vals.map(([val, lab]) => row({ type: 'filter', chip: `${f.k}:${val}`, label: `${f.k}:${val}` },
        `<span class="sym">${I.filter}</span><span class="mono sp-key">${esc(f.k)}:${hl(val, part)}</span><span class="sub">${esc(lab)}</span>`))]);
    } else if (!S.chips.length && text.startsWith('>')) {          // A: command mode
      const q = text.slice(1).trim();
      mode = '명령';
      groups.push(['명령', COMMANDS().filter(c => !q || c.label.includes(q)).map(c => cmdRow(c, q))]);
    } else if (!S.chips.length && text.startsWith('#') && !text.includes(' ')) {   // A: channel mode
      const q = text.slice(1);
      mode = '채널';
      groups.push(['채널', chans().filter(c => !q || c.name.includes(q.toLowerCase())).slice(0, 20).map(c => chanRow(c, q))]);
    } else if (!S.chips.length && text.startsWith('@') && !text.includes(' ')) {   // A: people mode
      const q = text.slice(1).toLowerCase();
      mode = '사람';
      groups.push(['사람', users().filter(u => !q || u.username.toLowerCase().includes(q) || u.display_name.toLowerCase().includes(q)).slice(0, 20).map(u => userRow(u, q))]);
    } else if (!text && !S.chips.length) {                          // A + C + D: empty state
      const faces = users().filter(u => u.id !== store.me.id).sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0)).slice(0, 8);
      if (faces.length) groups.push(['사람', [{ type: 'faces', html: `<div class="sp-faces">${faces.map(u => `<button type="button" class="sp-face" data-face="${esc(u.username)}" title="${esc(u.display_name)}의 메시지 찾기">${avatar(u, 'lg', true)}<span class="ellipsis">${esc(u.display_name)}</span></button>`).join('')}</div>` }]]);
      const rq = load('th_recent_q');
      if (rq.length) groups.push(['최근 검색', rq.map(q => row({ type: 'query', q, label: q }, `<span class="sym">${I.clock}</span><span class="t">${esc(q)}</span>`))]);
      const ri = load('th_recent_items');
      if (ri.length) groups.push(['최근 연 항목', ri.map(it => row({ type: 'recent', href: it.href, label: it.label, kind: it.type, key: it.key }, `<span class="sym">${{ issue: '🧩', channel: '#', user: '👤', project: '📁', message: '💬' }[it.type] || '•'}</span><span class="t">${esc(it.label)}</span><span class="sub">${esc(it.sub || '')}</span>`))]);
      groups.push(['바로 실행', COMMANDS().slice(0, 5).map(c => cmdRow(c, ''))]);
    } else {                                                        // search
      const q = [...S.chips, text].filter(Boolean).join(' ');
      if (S.resFor !== q) { schedule(q); }
      const r = S.resFor === q ? S.res : null;
      if (KEY_RE.test(text)) groups.push(['', [row({ type: 'jump', href: `#/issue/${text.toUpperCase()}`, key: text.toUpperCase(), label: text.toUpperCase() }, `<span class="sym sp-go">${I.arrow}</span><span class="t"><b>${esc(text.toUpperCase())}</b>로 바로 이동</span>`)]]);
      else if (text && !S.chips.some(c => /^(is|assignee|project):/i.test(c)) && S.scope !== 'messages')
        groups.push(['', [row({ type: 'msgsearch', label: text }, `<span class="sym sp-go">${I.msg}</span><span class="t">‘${esc(text)}’ 메시지에서 찾기</span>`)]]);
      if (r) {
        S.scopeCounts = { issues: r.issues.length, messages: r.messages.length, channels: r.channels.length, users: r.users.length, projects: r.projects.length };
        const want = (k) => S.scope === 'all' || S.scope === k;
        const cap = (a) => S.scope === 'all' ? a.slice(0, 6) : a;
        if (want('issues')) groups.push(['이슈', cap(r.issues).map(i => issueRow(i, text))]);
        if (want('projects')) groups.push(['프로젝트', cap(r.projects).map(p => projRow(p, text))]);
        if (want('channels')) groups.push(['채널', cap(r.channels).map(c => chanRow(c, text))]);
        if (want('users')) groups.push(['사람', cap(r.users).map(u => userRow(u, text))]);
        if (want('messages')) groups.push(['메시지', cap(r.messages).map(msg => msgRow(msg, text))]);
        if (!groups.some(([, items]) => items.length && items[0].type !== 'msgsearch' && items[0].type !== 'jump'))
          groups.push(['', [{ type: 'empty', html: `<div class="sp-empty">${S.chips.length ? '조건에 맞는 결과가 없습니다. 필터 칩을 지우면 전체에서 찾습니다.' : '검색 결과가 없습니다. 다른 낱말이나 이슈 키로 찾아보세요.'}</div>` }]]);
      } else {
        groups.push(['', [{ type: 'empty', html: '<div class="sp-empty">찾는 중…</div>' }]]);
      }
    }

    modeEl.hidden = !mode; modeEl.textContent = mode;
    // scope tabs (A)
    scopesEl.hidden = !S.scopeCounts;
    if (S.scopeCounts) {
      const total = Object.values(S.scopeCounts).reduce((a, b) => a + b, 0);
      scopesEl.innerHTML = SCOPES.map(([k, l]) => `<button type="button" role="tab" data-scope="${k}" aria-selected="${S.scope === k}">${l}<small>${k === 'all' ? total : S.scopeCounts[k]}</small></button>`).join('');
    }
    // list
    S.items = [];
    let html = '';
    for (const [title, items] of groups) {
      if (!items.length) continue;
      if (title) html += `<div class="sp-grp">${esc(title)}</div>`;
      for (const it of items) {
        if (['faces', 'empty'].includes(it.type)) { html += it.html; continue; }
        const idx = S.items.push(it) - 1;
        html += `<div class="sp-row" role="option" data-i="${idx}" style="--i:${Math.min(idx, 14)}">${it.html}<span class="sp-ent">↵</span></div>`;
      }
    }
    list.classList.toggle('sp-stagger', S.stagger && !reduceMotion());
    S.stagger = false;
    list.innerHTML = html;
    S.active = Math.min(S.active, Math.max(0, S.items.length - 1));
    setActive(S.active, false);
  }

  function schedule(q) {
    clearTimeout(S.timer);
    S.timer = setTimeout(async () => {
      const my = ++S.seq;
      const r = await api.get(`/search?q=${encodeURIComponent(q)}`).catch(() => null);
      if (my !== S.seq || !r) return;
      if (S.resFor !== q) S.stagger = true;
      S.res = r; S.resFor = q; S.active = 0;
      update();
    }, 160);
  }

  // ---------------------------------------------------------------- active row + preview (D)
  let pvTimer = 0, pvKey = null;
  function setActive(i, scroll = true) {
    S.active = i;
    $$('.sp-row', list).forEach(r => r.classList.toggle('act', Number(r.dataset.i) === i));
    const cur = $(`.sp-row[data-i="${i}"]`, list);
    if (scroll && cur) cur.scrollIntoView({ block: 'nearest' });
    clearTimeout(pvTimer);
    pvTimer = setTimeout(() => preview(S.items[i]), 70);
  }
  const pvActions = (btns) => `<div class="sp-pv-act">${btns.join('')}</div>`;
  async function preview(it) {
    const key = it ? `${it.type}:${it.href || it.chip || it.q || it.label}` : 'none';
    if (key === pvKey) return;
    pvKey = key;
    const put = (html) => { if (pvKey !== key) return; pv.innerHTML = html; if (!reduceMotion()) pv.firstElementChild?.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'ease-out' }); };
    if (!it) return put(`<div class="sp-pv-empty">${I.search}</div>`);
    try {
      if (it.type === 'issue' || it.type === 'jump' || (it.type === 'recent' && it.kind === 'issue')) {
        const k = it.data?.key || it.key || it.href.split('/').pop();
        put('<div class="sp-pv-load"><div class="sk"></div><div class="sk"></div><div class="sk short"></div></div>');
        const i = await api.get(`/issues/key/${encodeURIComponent(k)}`);
        const a = i.assignee_id ? store.users.get(i.assignee_id) : null;
        put(`<div class="sp-pv-in">
          <div class="row small muted">${typeIcon(i.type)}<span class="mono">${esc(i.key)}</span><span>/ ${esc(i.project_name)}</span></div>
          <h3>${esc(i.title)}</h3>
          <div class="sp-props"><span>상태</span><span>${statusBadge(i.status)}</span>
            <span>우선순위</span><span class="row">${prioIcon(i.priority)}${esc(store.meta.PRIORITY_LABEL[i.priority] || i.priority)}</span>
            <span>담당자</span><span class="row">${a ? `${avatar(a, 'sm')}${esc(a.display_name)}` : '<span class="faint">없음</span>'}</span>
            ${i.due_date ? `<span>기한</span><span>${fmtDate(i.due_date)}</span>` : ''}
            <span>업데이트</span><span>${ago(i.updated_at)}</span></div>
          ${i.description ? `<div class="md sp-desc">${md(i.description.slice(0, 600))}</div>` : '<p class="faint">설명이 없습니다.</p>'}
          ${pvActions([`<a class="btn primary sm" href="#/issue/${esc(i.key)}" data-open>열기</a>`, `<button type="button" class="btn sm" data-status="${i.id}">상태 바꾸기</button>`, `<button type="button" class="btn sm" data-copy="${esc(location.origin + location.pathname + '#/issue/' + i.key)}">링크 복사</button>`])}</div>`);
      } else if (it.type === 'message') {
        const msg = it.data;
        put(`<div class="sp-pv-in"><div class="row small muted">${I.msg}<span>${esc(chName(msg.channel_id))}</span></div><div class="sp-ctx"><div class="sp-cmsg hit">${avatar(msg.user_id)}<div><b>${esc(userName(msg.user_id))}</b> <span class="faint small">${ago(msg.created_at)}</span><div class="md">${md(msg.body)}</div></div></div></div></div>`);
        if (!msg.parent_id) {
          const r = await api.get(`/channels/${msg.channel_id}/messages?around=${msg.id}`).catch(() => null);
          const arr = r?.messages || [];
          const at = arr.findIndex(x => x.id === msg.id);
          if (at >= 0) {
            const show = arr.slice(Math.max(0, at - 2), at + 3);
            put(`<div class="sp-pv-in"><div class="row small muted">${I.msg}<span>${esc(chName(msg.channel_id))}</span><span>/ 앞뒤 대화</span></div><div class="sp-ctx">${show.map(x => `<div class="sp-cmsg ${x.id === msg.id ? 'hit' : ''}">${avatar(x.user_id)}<div><b>${esc(userName(x.user_id))}</b> <span class="faint small">${ago(x.created_at)}</span><div class="md">${x.deleted ? '<i class="faint">삭제된 메시지</i>' : md(x.body.slice(0, 400))}</div></div></div>`).join('')}</div>
              ${pvActions([`<a class="btn primary sm" href="${esc(it.href)}" data-open>대화로 이동</a>`])}</div>`);
          }
        }
      } else if (it.type === 'channel' || (it.type === 'recent' && it.kind === 'channel')) {
        const c = it.data || store.channels.get(Number(it.href.split('/').pop())) || { name: it.label.replace(/^#/, '') };
        const me = store.channels.get(c.id);
        put(`<div class="sp-pv-in"><div class="sp-big-sym">${c.type === 'private' ? '🔒' : '#'}</div><h3>${esc(c.name)}</h3><p class="muted">${esc(c.topic || '주제가 없습니다.')}</p>
          ${me ? `<div class="sp-props"><span>멤버</span><span>${me.members?.length ?? '-'}명</span><span>내 상태</span><span>참여 중${me.unread ? ` / 읽지 않음 ${me.unread}` : ''}</span></div>` : ''}
          ${pvActions([`<a class="btn primary sm" href="${esc(it.href)}" data-open>채널 열기</a>`, c.name ? `<button type="button" class="btn sm" data-chip="in:#${esc(c.name)}">이 채널에서 찾기</button>` : ''])}</div>`);
      } else if (it.type === 'user' || (it.type === 'recent' && it.kind === 'user')) {
        const u = it.data || users().find(x => x.display_name === it.label);
        if (!u) return put('');
        put(`<div class="sp-pv-in sp-person">${avatar(u, 'xl', true)}<h3>${esc(u.display_name)}</h3><p class="muted small">@${esc(u.username)}${u.title ? ' / ' + esc(u.title) : ''}</p>
          ${statusOf(u) ? `<p>${esc(statusOf(u))}</p>` : ''}<p class="faint small">${u.online ? '🟢 접속 중' : u.last_seen_at ? `마지막 접속 ${ago(u.last_seen_at)}` : ''}</p>
          ${pvActions([u.id !== store.me.id && store.can('dm.start') ? `<button type="button" class="btn primary sm" data-dm="${u.id}">메시지 보내기</button>` : '', `<a class="btn sm" href="#/issues${u.id === store.me.id ? '' : `?assignee=${u.id}`}" data-open>담당 이슈</a>`, `<button type="button" class="btn sm" data-chip="from:@${esc(u.username)}">보낸 메시지 찾기</button>`])}</div>`);
      } else if (it.type === 'project' || (it.type === 'recent' && it.kind === 'project')) {
        const p = it.data || projs().find(x => it.href.includes(`/project/${x.id}/`)) || { name: it.label };
        put(`<div class="sp-pv-in"><div class="sp-big-sym">${I.folder}</div><h3>${esc(p.name)}</h3><p class="mono muted">${esc(p.key || '')}</p>
          ${pvActions([`<a class="btn primary sm" href="${esc(it.href)}" data-open>보드 열기</a>`, p.key ? `<button type="button" class="btn sm" data-chip="project:${esc(p.key)}">이 프로젝트 이슈 찾기</button>` : ''])}</div>`);
      } else if (it.type === 'command') {
        put(`<div class="sp-pv-in"><div class="sp-big-sym">${I.bolt}</div><h3>${esc(it.data.label)}</h3><p class="muted">${esc(it.data.hint || '')}</p></div>`);
      } else if (it.type === 'filter') {
        put(`<div class="sp-pv-in"><div class="sp-big-sym">${I.filter}</div><h3 class="mono">${esc(it.chip)}</h3><div class="sp-props"><span>is:</span><span>이슈 상태</span><span>assignee:</span><span>담당자 (@me)</span><span>project:</span><span>프로젝트 키</span><span>in:</span><span>채널 (#이름)</span><span>from:</span><span>보낸 사람</span></div></div>`);
      } else if (it.type === 'msgsearch') {
        put(`<div class="sp-pv-in"><div class="sp-big-sym">${I.msg}</div><h3>‘${esc(it.label)}’</h3></div>`);
      } else if (it.type === 'query') {
        put(`<div class="sp-pv-in"><div class="sp-big-sym">${I.clock}</div><h3>${esc(it.q)}</h3></div>`);
      } else put('');
    } catch (e) { put(`<div class="sp-pv-empty"><p>${esc(e.message)}</p></div>`); }
  }

  // ---------------------------------------------------------------- open / pick
  function pick(it, newWin = false) {
    if (!it) return;
    if (it.type === 'filter') {                                  // B: word -> chip
      const v = input.value, pos = input.selectionStart ?? v.length;
      const before = v.slice(0, pos).replace(/\S*$/, ''), after = v.slice(pos);
      input.value = (before + after).replace(/\s+/g, ' ').trimStart();
      addChip(it.chip); S.scope = 'all'; S.stagger = true; update(); return;
    }
    if (it.type === 'msgsearch') { S.scope = 'messages'; S.stagger = true; update(); return; }
    if (it.type === 'query') {
      const parts = it.q.split(' '); S.chips = parts.filter(p => FILTER_RE.test(p)); drawChips();
      input.value = parts.filter(p => !FILTER_RE.test(p)).join(' '); S.stagger = true; update(); return;
    }
    rememberQuery([...S.chips, input.value.trim()].filter(Boolean).join(' '));
    if (['issue', 'jump', 'channel', 'user', 'project', 'message'].includes(it.type)) {
      const sub = { issue: it.data?.project_name, jump: '이슈', channel: it.data?.topic, user: it.data && '@' + it.data.username, project: it.data?.key, message: it.data && chName(it.data.channel_id) }[it.type] || '';
      rememberItem({ type: it.type === 'jump' ? 'issue' : it.type, href: it.href, label: it.label, sub, key: it.data?.key || it.key });
    }
    if (it.type === 'recent' && it.kind) rememberItem({ type: it.kind, href: it.href, label: it.label, key: it.key });
    if (newWin && it.href) { window.open(location.pathname + it.href, '_blank', 'noopener'); return; }
    m.close();
    if (it.run) it.run();
    else if (it.href) location.hash = it.href;
  }

  // ---------------------------------------------------------------- events
  input.oninput = () => { S.active = 0; update(); };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    const n = S.items.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); if (n) setActive((S.active + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (n) setActive((S.active - 1 + n) % n); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(S.items[S.active], e.ctrlKey || e.metaKey); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      if (S.items[S.active]?.type === 'filter') { pick(S.items[S.active]); return; }
      if (!S.scopeCounts) return;
      const i = SCOPES.findIndex(([k]) => k === S.scope);
      S.scope = SCOPES[(i + (e.shiftKey ? SCOPES.length - 1 : 1)) % SCOPES.length][0];
      S.active = 0; S.stagger = true; update();
    } else if (e.key === 'Backspace' && !input.value && input.selectionStart === 0 && S.chips.length) {
      e.preventDefault(); S.chips.pop(); drawChips(); S.stagger = true; update();
    } else if (e.key === ' ') {                                  // B: "is:open␣" becomes a chip
      const v = input.value, pos = input.selectionStart ?? v.length;
      const w = v.slice(0, pos).split(/\s/).pop();
      if (FILTER_RE.test(w)) { e.preventDefault(); input.value = (v.slice(0, pos - w.length) + v.slice(pos)).trimStart(); addChip(w); S.stagger = true; update(); }
    }
  };
  list.onmousemove = (e) => { const r = e.target.closest('.sp-row'); if (r && Number(r.dataset.i) !== S.active) setActive(Number(r.dataset.i), false); };
  list.onclick = (e) => {
    const f = e.target.closest('[data-face]');
    if (f) { addChip(`from:@${f.dataset.face}`); S.stagger = true; update(); input.focus(); return; }
    const r = e.target.closest('.sp-row'); if (r) pick(S.items[Number(r.dataset.i)], e.ctrlKey || e.metaKey);
  };
  scopesEl.onclick = (e) => { const b = e.target.closest('[data-scope]'); if (b) { S.scope = b.dataset.scope; S.active = 0; S.stagger = true; update(); input.focus(); } };
  $('.sp-fhelp', body).onclick = (e) => {
    const c = e.target.closest('[data-ins]'); if (!c) return;
    input.value = (input.value.replace(/\s*$/, '') + ' ' + c.dataset.ins).trimStart(); input.focus(); update();
  };
  pv.onclick = async (e) => {
    const chip = e.target.closest('[data-chip]');
    if (chip) { addChip(chip.dataset.chip); input.value = ''; S.scope = 'all'; S.stagger = true; update(); input.focus(); return; }
    if (e.target.closest('[data-open]')) { const it = S.items[S.active]; if (it) rememberItem({ type: it.type === 'jump' ? 'issue' : it.type, href: it.href, label: it.label, key: it.data?.key || it.key }); m.close(); return; }
    const cp = e.target.closest('[data-copy]');
    if (cp) { try { await navigator.clipboard.writeText(cp.dataset.copy); toast('링크를 복사했습니다.', 'ok'); } catch { toast('링크를 복사하지 못했습니다.', 'error'); } return; }
    const dm = e.target.closest('[data-dm]');
    if (dm) { m.close(); import('./chat.js').then(c => c.startDM([Number(dm.dataset.dm)])); return; }
    const sb = e.target.closest('[data-status]');
    if (sb) {
      menu(sb, store.meta.STATUSES.map(s => ({ label: store.meta.STATUS_LABEL[s] || s, onClick: async () => {
        try { await api.patch(`/issues/${sb.dataset.status}`, { status: s }); toast(`상태를 ‘${store.meta.STATUS_LABEL[s] || s}’로 바꿨습니다.`, 'ok'); pvKey = null; S.resFor = null; update(); preview(S.items[S.active]); }
        catch (err) { toastError(err); }
      } })));
    }
  };

  drawChips();
  if (initial) input.value = initial;
  update();
  setTimeout(() => input.focus(), 30);
}
