import { api, setToken } from '../api.js';
import { store } from '../store.js';
import { $, $$, esc, el, modal, toast, toastError, avatar, roleBadge, statusBadge, popover, closePopover, ago, fmtDate, statusOf, emojiPicker } from '../ui.js';
import { setIgnoreRevoke, renderSidebar, renderMe } from '../app.js';
import { getQuery, queryUpdater } from '../router.js';

const COLORS = ['#4f46e5', '#0891b2', '#059669', '#d97706', '#db2777', '#7c3aed', '#2563eb', '#65a30d', '#ea580c', '#dc2626', '#475569', '#0f766e'];

// ---- account panels shown as separate tabs on the settings page (#/settings/profile)
const STATUS_DEFAULTS = [['🌴', '연차 중'], ['🌄', '오전 반차'], ['🌆', '오후 반차'], ['🌅', '오전 반반차'], ['🌇', '오후 반반차'], ['📅', '회의 중'], ['🏠', '재택 근무']];

// Resize/crop an image file to a centered square JPEG (keeps uploads small and avatars sharp).
function squareImage(file, size = 256) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const s = Math.min(img.naturalWidth, img.naturalHeight), c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      c.toBlob(b => (b ? resolve(b) : reject(new Error('이미지를 처리하지 못했습니다.'))), 'image/jpeg', 0.9);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이미지 파일을 읽지 못했습니다.')); };
    img.src = url;
  });
}

export function profilePanel(box) {
  const me = store.me;
  let color = me.color, emoji = me.status_emoji || '';
  const saveMe = async (body, msg = '저장되었습니다.') => {
    const r = await api.patch('/auth/me', body);
    store.me = { ...store.me, ...r.user };
    store.users.set(r.user.id, { ...store.users.get(r.user.id), ...r.user });
    if (msg) toast(msg, 'ok');
    renderMe();
    renderSidebar();
    return r.user;
  };
  const presets = () => [...STATUS_DEFAULTS.map(([e, t]) => ({ emoji: e, text: t })), ...(store.me.status_presets || []).map(p => ({ ...p, own: true }))];
  const drawPresets = () => {
    const cur = $('#pf-status', box)?.value.trim() ?? me.status_text;
    $('[data-presets]', box).innerHTML = presets().map((p, i) => `<span class="pfa-chip ${p.own ? 'own' : ''} ${p.text === cur && p.emoji === emoji ? 'on' : ''}" data-preset="${i}"><span>${esc(p.emoji)} ${esc(p.text)}</span>${p.own ? `<button type="button" class="pfa-chip-x" data-preset-del="${i}" aria-label="${esc(p.text)} 지우기">×</button>` : ''}</span>`).join('')
      + '<button type="button" class="pfa-chip add" data-preset-add>＋ 지금 상태 추가</button>';
  };
  // Design A ("명함 미리보기"): left = how others see you (live), right = the form.
  box.innerHTML = `<div class="pfa">
    <div class="pfa-side">
      <div class="pfa-card">
        <div class="pfa-av" data-pv-av>${avatar({ ...me, online: true }, 'xl', true)}</div>
        <div class="pfa-id"><div class="pfa-name" data-pv-name>${esc(me.display_name)}</div><div class="pfa-sub">@${esc(me.username)}<span data-pv-title>${me.title ? ' · ' + esc(me.title) : ''}</span> ${roleBadge(me.role)}</div></div>
        <div class="pfa-status" data-pv-status></div>
        <div class="pfa-sep"></div>
        <div class="pfa-photo-btns">
          ${store.can('file.upload') ? '<button type="button" class="pfa-btn light" data-photo>사진 올리기</button>' : ''}
          ${me.avatar_file_id ? '<button type="button" class="pfa-btn line" data-photo-del>사진 삭제</button>' : ''}
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden data-photo-file>
        </div>
      </div>
      <div class="card pfa-colors"><div class="pfa-h">아바타 색상</div>
        <div class="pfa-swatches" data-colors>${COLORS.map(c => `<button type="button" data-color="${c}" aria-label="색상 ${c}" class="${c === me.color ? 'on' : ''}" style="background:${c}"></button>`).join('')}</div></div>
    </div>
    <div class="card pfa-form">
      <div class="pfa-grid2">
        <label class="pfa-field">이름<input class="input" id="pf-name" data-k="display_name" value="${esc(me.display_name)}"></label>
        <label class="pfa-field">직함<input class="input" id="pf-title" data-k="title" value="${esc(me.title || '')}"></label>
      </div>
      <label class="pfa-field">이메일<input class="input" id="pf-email" type="email" data-k="email" value="${esc(me.email || '')}"></label>
      <div class="pfa-field">상태
        <div class="pfa-status-row"><button type="button" class="pfa-emoji" data-status-emoji aria-label="상태 이모지 바꾸기">${esc(emoji || '🙂')}</button>
          <input class="input" id="pf-status" data-k="status_text" value="${esc(me.status_text || '')}" placeholder="상태 메시지" aria-label="상태 메시지">
          <button type="button" class="btn ghost" data-status-clear>지우기</button></div>
        <div class="pfa-chips" data-presets></div></div>
      <div class="pfa-foot"><button type="button" class="btn" data-revert>되돌리기</button><button type="button" class="btn primary" data-save>저장</button></div>
    </div>
  </div>`;
  const statusIn = $('#pf-status', box), emojiBtn = $('[data-status-emoji]', box);
  // live preview on the left card
  const drawPreview = () => {
    const name = $('#pf-name', box).value.trim() || me.display_name, title = $('#pf-title', box).value.trim(), text = statusIn.value.trim();
    $('[data-pv-name]', box).textContent = name;
    $('[data-pv-title]', box).textContent = title ? ` · ${title}` : '';
    const st = $('[data-pv-status]', box);
    st.textContent = [emoji, text].filter(Boolean).join(' ');
    st.hidden = !text && !emoji;
    const av = $('[data-pv-av] .avatar', box); if (av) av.style.background = color;
  };
  const setEmoji = (e) => { emoji = e; emojiBtn.textContent = e || '🙂'; emojiBtn.classList.toggle('empty', !e); drawPreview(); drawPresets(); };
  setEmoji(emoji);
  box.oninput = (e) => { if (e.target.matches('[data-k]')) { drawPreview(); if (e.target === statusIn) drawPresets(); } };

  $('[data-photo-file]', box).onchange = async (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    try {
      const blob = await squareImage(f);
      const fd = new FormData(); fd.append('files', new File([blob], 'avatar.jpg', { type: 'image/jpeg' }));
      const [up] = await api.post('/files', fd);
      await saveMe({ avatar_file_id: up.id }, '프로필 사진을 바꿨습니다.');
      profilePanel(box);
    } catch (err) { toastError(err); }
  };
  box.onclick = async (e) => {
    const c = e.target.closest('[data-color]');
    if (c) { color = c.dataset.color; box.querySelectorAll('[data-color]').forEach(b => b.classList.toggle('on', b.dataset.color === color)); drawPreview(); return; }
    if (e.target.closest('[data-revert]')) { profilePanel(box); return; }
    if (e.target.closest('[data-photo]')) { $('[data-photo-file]', box).click(); return; }
    if (e.target.closest('[data-photo-del]')) {
      try { await saveMe({ avatar_file_id: null }, '프로필 사진을 지웠습니다.'); profilePanel(box); } catch (err) { toastError(err); }
      return;
    }
    if (e.target.closest('[data-status-emoji]')) { emojiPicker(emojiBtn, setEmoji); return; }
    if (e.target.closest('[data-status-clear]')) { statusIn.value = ''; setEmoji(''); statusIn.focus(); return; }
    const del = e.target.closest('[data-preset-del]');
    if (del) {
      const p = presets()[Number(del.dataset.presetDel)];
      const own = (store.me.status_presets || []).filter(x => !(x.emoji === p.emoji && x.text === p.text));
      try { await saveMe({ status_presets: own }, null); drawPresets(); } catch (err) { toastError(err); }
      return;
    }
    const pre = e.target.closest('[data-preset]');
    if (pre) { const p = presets()[Number(pre.dataset.preset)]; statusIn.value = p.text; setEmoji(p.emoji); return; }
    if (e.target.closest('[data-preset-add]')) {
      const text = statusIn.value.trim();
      if (!text) { statusIn.focus(); return toast('추가할 상태 메시지를 먼저 입력하세요.', 'error'); }
      if (presets().some(p => p.text === text && p.emoji === emoji)) return toast('이미 목록에 있는 상태입니다.', 'error');
      try { await saveMe({ status_presets: [...(store.me.status_presets || []), { emoji, text }] }, '상태를 목록에 추가했습니다.'); drawPresets(); } catch (err) { toastError(err); }
      return;
    }
    if (e.target.closest('[data-save]')) {
      const body = { color, status_emoji: emoji };
      box.querySelectorAll('[data-k]').forEach(i => { body[i.dataset.k] = i.value; });
      try { await saveMe(body); profilePanel(box); } catch (err) { toastError(err); }
    }
  };
}

// Members page: four layouts picked from the view switcher (시안 A default, C, D, E).
// ?view= and ?q= live in the URL; the last chosen view is also remembered per browser.
const PEOPLE_VIEWS = [['directory', '디렉터리 표'], ['presence', '접속 상태별'], ['teams', '팀별 보드'], ['split', '목록 + 상세']];
const PV_ICO = {
  directory: '<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M6.5 6.5V13"/>',
  presence: '<circle cx="5.5" cy="5.5" r="2.25"/><circle cx="11" cy="10.5" r="2.25"/><path d="M2.5 13c.4-1.6 1.6-2.5 3-2.5M13.5 5.5h-4"/>',
  teams: '<rect x="2" y="3" width="3.5" height="10" rx="1"/><rect x="6.25" y="3" width="3.5" height="7" rx="1"/><rect x="10.5" y="3" width="3.5" height="8.5" rx="1"/>',
  split: '<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M6.5 3v10M3.75 6h1.5M3.75 8.5h1.5"/>',
};
const pvIco = (k, s = 15) => `<svg viewBox="0 0 16 16" width="${s}" height="${s}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${PV_ICO[k]}</svg>`;
const ICO_MSG = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5z"/></svg>';
const ICO_ISS = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="2.5" width="11" height="11" rx="3"/><path d="M5.5 8l1.7 1.7 3.3-3.4"/></svg>';
// No team field on users yet: derive a team column from the job title.
const TEAMS = [
  ['개발', '#2f63c9', /개발|엔지니어|engineer|developer|dev|QA|테스터|프론트|백엔드|인프라/i],
  ['디자인', '#db2777', /디자인|디자이너|design|UX|UI|리서처/i],
  ['기획', '#ca8a04', /기획|PM|PO|매니저|manager|product|프로덕트/i],
  ['운영', '#136f63', /운영|관리자|admin|ops|지원|support|영업|마케팅/i],
];
const teamOf = (u) => (TEAMS.find(([, , re]) => re.test(u.title || '')) || ['기타'])[0];

export async function renderPeople(root) {
  const { loadUsers } = await import('../app.js');
  await loadUsers();
  const users = [...store.users.values()].filter(u => u.active)
    .sort((a, b) => (b.online - a.online) || a.display_name.localeCompare(b.display_name, 'ko'));
  const validView = (v) => PEOPLE_VIEWS.some(([k]) => k === v) ? v : null;
  let savedView = null; try { savedView = validView(localStorage.getItem('th_people_view')); } catch {}
  let view = validView(getQuery().get('view')) || savedView || 'directory';
  let q = getQuery().get('q') || '', filt = getQuery().get('f') || 'all', sel = Number(getQuery().get('u')) || users[0]?.id;
  const issueCache = new Map();

  // 시안 4 "유리 도크": soft color wash behind a translucent bar holding the view switch + search
  const onlineN = users.filter(u => u.online).length;
  root.innerHTML = `<div class="page pp">
    <div class="pp-stage">
      <div class="pp-top"><h1>멤버 <span class="pp-n">${users.length}명</span></h1>${onlineN ? `<span class="pp-online">${onlineN}명 접속 중</span>` : ''}</div>
      <div class="pp-dock">
      <div class="pp-views" role="radiogroup" aria-label="보기 방식">${PEOPLE_VIEWS.map(([k, l]) => `<button type="button" role="radio" data-view="${k}" title="${l}">${pvIco(k)}<span>${l}</span></button>`).join('')}</div>
      <label class="pp-search"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg><input type="search" data-q placeholder="이름, 아이디, 직함 검색" aria-label="멤버 검색" autocomplete="off"></label>
      </div>
    </div>
    <div data-body></div></div>`;
  const qIn = $('[data-q]', root), body = $('[data-body]', root);
  qIn.value = q;
  const syncUrl = queryUpdater(() => ({ view: view === 'directory' ? '' : view, q, f: view === 'directory' && filt !== 'all' ? filt : '', u: view === 'split' && sel ? sel : '' }));

  const match = (u) => !q || `${u.display_name} ${u.username} ${u.title || ''} ${u.status_text || ''}`.toLowerCase().includes(q.toLowerCase());
  const seen = (u) => u.online ? '<span class="pp-seen on">접속 중</span>' : `<span class="pp-seen">${u.last_seen_at ? `마지막 접속 ${ago(u.last_seen_at)}` : '접속 기록 없음'}</span>`;
  const badge = (u) => u.role !== 'member' ? roleBadge(u.role) : '';
  const acts = (u, cls = 'ghost sm') => `${u.id !== store.me.id && store.can('dm.start') ? `<button type="button" class="btn ${cls}" data-dm="${u.id}">${ICO_MSG}<span>메시지</span></button>` : ''}<a class="btn ${cls}" href="#/issues${u.id === store.me.id ? '' : `?assignee=${u.id}`}">${ICO_ISS}<span>담당 이슈</span></a>`;
  const none = '<div class="empty">찾는 멤버가 없습니다.</div>';

  // A: directory table
  const FILTERS = [['all', '전체', () => true], ['online', '접속 중', u => u.online], ['admin', '관리자', u => u.role === 'admin'], ['offline', '오프라인', u => !u.online]];
  // The card and chips stay mounted between filter changes so the chip marker can glide; only the rows are
  // swapped, with the table height tweening and new rows fading up in a short stagger.
  const drawDirectory = (animate = false) => {
    if (!FILTERS.some(([k]) => k === filt)) filt = 'all';
    const fn = FILTERS.find(([k]) => k === filt)[2];
    const list = users.filter(u => fn(u) && match(u));
    if (!$('.pp-a', body)) {
      animate = false;
      body.innerHTML = `<div class="card pp-a">
        <div class="card-head wrap"><div class="pp-chips" role="radiogroup" aria-label="필터">${FILTERS.map(([k, l, f]) => `<button type="button" role="radio" class="pp-chip" data-filt="${k}">${l}<b>${users.filter(f).length}</b></button>`).join('')}</div></div>
        <div class="pp-a-wrap" style="overflow-x:auto"><table class="tbl"><thead><tr><th>이름</th><th>이메일</th><th>직함</th><th>역할</th><th>상태</th><th></th></tr></thead><tbody data-a-rows></tbody></table></div></div>`;
    }
    $$('[data-filt]', body).forEach(b => { const on = b.dataset.filt === filt; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    const wrap = $('.pp-a-wrap', body), tb = $('[data-a-rows]', body);
    const before = wrap.offsetHeight;
    tb.innerHTML = list.map(u => `<tr class="clickable" data-user="${u.id}"><td><div class="row" style="gap:12px"><div class="pp-name1"><b>${esc(u.display_name)}</b><span class="faint small">@${esc(u.username)}</span></div></div></td>
        <td class="pp-mail">${u.email ? `<a href="mailto:${esc(u.email)}">${esc(u.email)}</a>` : '<span class="faint">없음</span>'}</td>
        <td>${esc(u.title || '') || '<span class="faint">없음</span>'}</td><td>${roleBadge(u.role)}</td><td>${seen(u)}</td><td class="pp-act">${acts(u)}</td></tr>`).join('') || `<tr><td colspan="6">${none}</td></tr>`;
    if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const after = wrap.offsetHeight;
    if (before !== after) wrap.animate([{ height: before + 'px' }, { height: after + 'px' }], { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' });
    [...tb.rows].forEach((r, i) => r.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: 260, delay: Math.min(i, 10) * 28, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' }));
  };

  // C: grouped by presence
  const presRow = (u) => `<div class="pp-c-row ${u.online ? '' : 'off'}" data-user="${u.id}" tabindex="0">${avatar(u, 'lg', true)}
    <div class="pp-c-txt"><div class="ellipsis"><b>${esc(u.display_name)}</b> ${badge(u)}</div><div class="ellipsis faint small">${esc(statusOf(u) || u.title || '@' + u.username)}${u.online ? '' : ` / ${u.last_seen_at ? ago(u.last_seen_at) : '접속 기록 없음'}`}</div></div>
    ${u.id !== store.me.id && store.can('dm.start') ? `<button type="button" class="btn ghost icon sm" data-dm="${u.id}" aria-label="${esc(u.display_name)}에게 메시지">${ICO_MSG}</button>` : ''}</div>`;
  const drawPresence = () => {
    const list = users.filter(match), on = list.filter(u => u.online), off = list.filter(u => !u.online);
    body.innerHTML = (on.length ? `<section class="pp-c-sec"><h4 class="pp-c-h"><i class="on"></i>접속 중 <span>${on.length}</span></h4><div class="pp-c-grid">${on.map(presRow).join('')}</div></section>` : '')
      + (off.length ? `<section class="pp-c-sec"><h4 class="pp-c-h"><i></i>오프라인 <span>${off.length}</span></h4><div class="pp-c-grid">${off.map(presRow).join('')}</div></section>` : '') || none;
  };

  // D: board by team
  const drawTeams = () => {
    const cols = [...TEAMS.map(([n, c]) => [n, c]), ['기타', '#7b8780']].map(([n, c]) => {
      const all = users.filter(u => teamOf(u) === n);
      return { n, c, all, list: all.filter(match) };
    }).filter(t => t.all.length);
    body.innerHTML = `<div class="pp-d-cols">${cols.map(t => `<div class="pp-d-col" style="--c:${t.c}">
      <h4><span class="pp-d-sw"></span>${t.n}<small>${t.all.length}명</small></h4>
      <div class="pp-d-stack">${t.all.slice(0, 8).map(u => avatar(u, 'sm')).join('')}</div>
      ${t.list.map(u => `<div class="pp-d-m" data-user="${u.id}" tabindex="0">${avatar(u, '', true)}<div style="min-width:0"><div class="ellipsis"><b>${esc(u.display_name)}</b> ${badge(u)}</div><div class="ellipsis faint small">${esc(u.title || '@' + u.username)}</div></div></div>`).join('') || '<div class="faint small pp-d-none">없음</div>'}
    </div>`).join('')}</div>`;
  };

  // E: list + detail
  const loadIssues = (id) => {
    if (!issueCache.has(id)) issueCache.set(id, api.get(`/issues?assignee=${id}&sort=updated&limit=200`).catch(() => []));
    return issueCache.get(id);
  };
  const drawSplitList = () => {
    const list = users.filter(match);
    $('[data-e-items]', body).innerHTML = list.map(u => `<div class="pp-e-it ${u.id === sel ? 'sel' : ''}" data-sel="${u.id}" tabindex="0">${avatar(u, '', true)}<div style="min-width:0;flex:1"><b class="ellipsis" style="display:block">${esc(u.display_name)}</b><span class="ellipsis faint small" style="display:block">${esc(u.title || '@' + u.username)}</span></div></div>`).join('') || none;
  };
  const drawSplitDetail = async () => {
    const d = $('[data-e-detail]', body); const u = store.users.get(sel);
    if (!u) { d.innerHTML = '<div class="empty">멤버를 고르세요</div>'; return; }
    d.innerHTML = `<div class="pp-e-top">${avatar(u, 'xl', true)}<div style="min-width:0"><h3 class="row" style="gap:8px">${esc(u.display_name)} ${roleBadge(u.role)}</h3>
        <div class="muted">${esc(u.title ? `${u.title} / @${u.username}` : '@' + u.username)}</div><div style="margin-top:4px">${seen(u)}</div></div></div>
      ${statusOf(u) ? `<div class="pp-e-status">${esc(statusOf(u))}</div>` : ''}
      <div class="row wrap" style="gap:8px">${acts(u, 'sm')}</div>
      <div class="pp-e-kv" data-kv><div><b>-</b><span>담당 미완료</span></div><div><b>-</b><span>진행 중</span></div><div><b>-</b><span>최근 7일 완료</span></div></div>
      <div><h5 class="pp-e-h">담당 이슈</h5><div data-iss><div class="faint small">불러오는 중…</div></div></div>
      ${u.email ? `<div class="faint small">✉ ${esc(u.email)}</div>` : ''}`;
    d.classList.remove('pp-in'); void d.offsetWidth; d.classList.add('pp-in');
    const want = sel, issues = await loadIssues(u.id);
    if (want !== sel || !d.isConnected) return;
    const week = Date.now() - 7 * 864e5;
    const open = issues.filter(i => !['done', 'drop'].includes(i.status));
    const kv = [open.length, issues.filter(i => i.status === 'progress').length, issues.filter(i => i.status === 'done' && new Date(i.updated_at).getTime() >= week).length];
    $$('[data-kv] b', d).forEach((b, i) => { b.textContent = kv[i]; });
    $('[data-iss]', d).innerHTML = open.slice(0, 8).map(i => `<a class="pp-e-iss" href="#/issue/${esc(i.key)}"><span class="pp-key">${esc(i.key)}</span><span class="ellipsis grow">${esc(i.title)}</span>${statusBadge(i.status)}</a>`).join('')
      || '<div class="faint small">담당 중인 미완료 이슈가 없습니다.</div>';
  };
  const drawSplit = () => {
    if (!users.some(u => u.id === sel)) sel = users[0]?.id;
    body.innerHTML = `<div class="card pp-e"><div class="pp-e-list" data-e-items></div><div class="pp-e-detail" data-e-detail></div></div>`;
    drawSplitList(); drawSplitDetail();
  };

  const DRAW = { directory: drawDirectory, presence: drawPresence, teams: drawTeams, split: drawSplit };
  const draw = (animate = false) => {
    $$('[data-view]', root).forEach(b => { const on = b.dataset.view === view; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    root.querySelector('.pp').dataset.view = view;
    DRAW[view]();
    if (animate) { body.classList.remove('pp-in'); void body.offsetWidth; body.classList.add('pp-in'); }
  };
  draw();

  qIn.oninput = () => {
    q = qIn.value; syncUrl('type');
    if (view === 'split') drawSplitList(); else DRAW[view]();
  };
  root.onclick = (e) => {
    // Only the view switch buttons — the .pp wrapper also carries data-view (for styling) and used to swallow every click.
    const v = e.target.closest('button[data-view]');
    if (v) { if (v.dataset.view === view) return; view = v.dataset.view; savedView = view; try { localStorage.setItem('th_people_view', view); } catch {} syncUrl(); draw(true); return; }
    const f = e.target.closest('[data-filt]');
    if (f) { filt = f.dataset.filt; syncUrl(); drawDirectory(true); return; }
    const dm = e.target.closest('[data-dm]');
    if (dm) { e.stopPropagation(); import('./chat.js').then(c => c.startDM([Number(dm.dataset.dm)])); return; }
    if (e.target.closest('a')) return;
    const s = e.target.closest('[data-sel]');
    if (s) { sel = Number(s.dataset.sel); syncUrl(); $$('[data-sel]', body).forEach(x => x.classList.toggle('sel', x === s)); drawSplitDetail(); return; }
    const c = e.target.closest('[data-user]'); if (c) openUserCard(Number(c.dataset.user), c);
  };
  root.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.target === qIn) return;
    const t = e.target.closest('[data-sel], [data-user]'); if (t) { e.preventDefault(); t.click(); }
  };
  const cleanup = () => {};
  cleanup.update = (_, qs) => {
    view = validView(qs.get('view')) || savedView || 'directory';
    q = qs.get('q') || ''; filt = qs.get('f') || 'all'; sel = Number(qs.get('u')) || sel;
    qIn.value = q; draw(); return true;
  };
  return cleanup;
}

export function openUserCard(userId, anchor) {
  const u = store.users.get(userId); if (!u) return;
  // Design A "커버 배너": gradient cover in the user's color, big avatar overlapping it, status box, meta rows, two actions.
  const role = { admin: '관리자', member: '일반', guest: '게스트' }[u.role] || u.role;
  const CAL = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
  const MAIL = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>';
  const canDm = u.id !== store.me.id && store.can('dm.start');
  const p = popover(anchor, `<div class="ucard" style="--uc:${esc(u.color || '#3d5a80')}">
    <div class="uc-cover"><span class="uc-role">${esc(role)}</span></div>
    <div class="uc-body">
      <div class="uc-av ${u.online ? 'on' : ''}">${avatar(u, 'xl')}<span class="uc-dot" aria-hidden="true"></span></div>
      <div class="uc-name"><b>${esc(u.display_name)}</b><span>@${esc(u.username)}${u.title ? ' / ' + esc(u.title) : ''}</span></div>
      ${statusOf(u) ? `<div class="uc-status">${u.status_emoji ? `<span class="uc-emo">${esc(u.status_emoji)}</span>` : ''}<span>${esc(u.status_text || '')}</span></div>` : ''}
      <div class="uc-meta">
        <span class="uc-presence ${u.online ? 'on' : ''}"><i></i>${u.online ? '접속 중' : u.last_seen_at ? `마지막 접속 ${ago(u.last_seen_at)}` : '오프라인'}</span>
        ${u.email ? `<span>${MAIL}${esc(u.email)}</span>` : ''}
        <span>${CAL}${fmtDate(u.created_at)} 가입</span>
      </div>
      <div class="uc-acts">
        ${canDm ? `<button type="button" class="btn primary" data-dm>${ICO_MSG}메시지</button>` : ''}
        <a class="btn" href="#/issues${u.id === store.me.id ? '' : `?assignee=${u.id}`}" data-issues>${ICO_ISS}담당 이슈</a>
      </div>
    </div></div>`, { className: 'ucard-pop' });
  p.querySelector('[data-dm]')?.addEventListener('click', () => { closePopover(); import('./chat.js').then(c => c.startDM([u.id])); });
  p.querySelector('[data-issues]')?.addEventListener('click', () => closePopover());
}
