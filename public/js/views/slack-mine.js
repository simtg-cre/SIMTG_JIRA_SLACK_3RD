// "나와 관련된 글" (#/slack/mine): threads in imported Slack channels that I wrote, replied in or was mentioned in.
// Filter and channel live in the URL (?f=wrote|imention|mention&ch=<id>).
import { api } from '../api.js';
import { store } from '../store.js';
import { $, esc, md, ago, fmtDateTime, iconColor, toast, toastError, menu, swapIn, reduceMotion } from '../ui.js';
import { STAR } from '../favorites.js';
import { getQuery, queryUpdater } from '../router.js';
import { go } from '../app.js';
import { noteHtml, openNoteEditor, NOTE } from './slack-notes.js';
import { openTagEditor, openSimilar, TAG_ICO, CHECK_ICO, SIMILAR_ICO } from './slack-track.js';

// Tracking state row (?s=): 새 답글 / 응답 대기 (my post, nobody answered for 24 h) / 방치 (open, no activity 7 days) / 진행 중 / 해결됨.
const WAIT_H = 24, STALE_D = 7;
const H = 3600e3;

// Card's latest-activity stamp: big date + time to the second, a dot colored by how recent it is.
const pad2 = (n) => String(n).padStart(2, '0');
function stamp(iso) {
  if (!iso) return '';
  const d = new Date(iso); const age = Date.now() - d.getTime();
  const tier = age < 3600e3 ? 'fresh' : age < 7 * 86400e3 ? 'recent' : 'old';
  return `<span class="sm-stamp ${tier}" title="${ago(iso)}"><i></i><span class="d">${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}</span><b>${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}</b></span>`;
}

// Starred message ids (server-side, per user); the '별표' tab and the card star read it.
let starred = new Set();
// My note / reminder per message id (server-side, per user); the '메모' tab and the card note strip read it.
let notes = new Map();
const FILTERS = [
  ['all', '전체', () => true],
  ['star', '별표', t => starred.has(t.message.id)],
  ['note', '메모', t => notes.has(t.message.id)],
  ['wrote', '내가 쓴 글', t => t.wrote || t.replied],
  ['crewait', 'CRE 미응답', t => t.wrote && !t.cre_replied],
  ['imention', '내가 멘션', t => t.i_mentioned],
  ['mention', '나를 멘션', t => t.mentioned],
  ['hidden', '숨김', t => hidden.has(t.message.id)],
];
// Cards removed from the list only show up under '숨김'.
let hidden = new Set();
for (const f of FILTERS) { const fn = f[2]; if (f[0] !== 'hidden') f[2] = (t) => !hidden.has(t.message.id) && fn(t); }
const REMOVE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const RESTORE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5M4 4v4.5h4.5"/></svg>';
const HASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M5 9h14M5 15h14M10 3L8 21M16 3l-2 18"/></svg>';

const who = (m) => m.meta?.slack || (m.user_id ? { name: store.users.get(m.user_id)?.display_name || '?' } : { name: 'TeamHub' });
const face = (s, cls = '') => s.avatar
  ? `<img class="avatar ${cls} sm-av" src="${esc(s.avatar)}" alt="" loading="lazy">`
  : `<span class="avatar ${cls} sm-av" style="background:${iconColor(s.user || s.name)}">${esc((s.name || '?').slice(0, 1))}</span>`;

// Time between my post and the first CRE reply: "12분", "3시간 5분", "2일".
const span = (from, to) => {
  const m = Math.max(0, Math.round((new Date(to) - new Date(from)) / 60000));
  if (m < 60) return `${m}분`;
  if (m < 1440) return `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}`;
  return `${Math.floor(m / 1440)}일`;
};

// Since when my post has been waiting for someone else (null = not waiting): no replies, or the last reply is mine.
const waitingSince = (t, me) => {
  if (!t.wrote || t.resolved) return null;
  if (!t.message.reply_count) return t.message.created_at;
  return t.last_reply?.user === me ? t.last_reply.created_at : null;
};
const ageH = (iso) => (Date.now() - new Date(iso)) / H;
const fmtAge = (iso) => { const h = ageH(iso); return h < 48 ? `${Math.floor(h)}시간` : `${Math.floor(h / 24)}일`; };
const isStale = (t) => (t.wrote || t.replied) && !t.resolved && ageH(t.last_activity_at) >= STALE_D * 24;

export async function renderSlackMine(root) {
  // Cards whose replies are expanded inline (#7), the loaded threads, and which show every reply.
  const expanded = new Set(), showAll = new Set(), threads = new Map();
  let data, filter = 'all', ch = 0, person = '', stateF = 'all', tagF = '';
  const isWaiting = (t) => { const w = waitingSince(t, data?.slack_user); return !!w && ageH(w) >= WAIT_H; };
  const STATES = [
    ['all', '전체', () => true],
    ['new', '새 답글', t => t.new_replies > 0],
    ['wait', '응답 대기', t => isWaiting(t)],
    ['stale', '방치', t => isStale(t)],
    ['open', '진행 중', t => !t.resolved],
    ['done', '해결됨', t => t.resolved],
  ];
  const readQuery = (q) => {
    filter = FILTERS.some(f => f[0] === q.get('f')) ? q.get('f') : 'all';
    ch = Number(q.get('ch')) || 0;
    person = q.get('p') || '';
    stateF = STATES.some(x => x[0] === q.get('s')) ? q.get('s') : 'all';
    tagF = q.get('t') || '';
    query = q.get('q') || '';
    const qi = root.querySelector('[data-q]'); if (qi && qi.value !== query) qi.value = query;
  };
  let query = '';
  readQuery(getQuery());
  root.innerHTML = `<div class="page sm-page">

    <div class="br-bar">
      <div class="br-seg seg-slide" data-filters role="tablist"></div>
      <span class="grow"></span>
      <label class="br-search sm-search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input data-q placeholder="글 검색" aria-label="글 검색"></label>
      <select class="input sm-chsel" data-person aria-label="멘션한 사람"></select>
      <select class="input sm-chsel" data-tag aria-label="태그"></select>
      <select class="input sm-chsel" data-ch aria-label="채널"></select>
    </div>
    <div class="sm-statebar"><div class="br-seg seg-slide sm-states" data-states role="tablist" aria-label="상태"></div></div>
    <div data-list><div class="empty">불러오는 중…</div></div></div>`;
  const syncUrl = queryUpdater(() => ({ f: filter === 'all' ? '' : filter, s: stateF === 'all' ? '' : stateF, t: tagF, ch: ch || '', p: person, q: query }));
  root.querySelector('[data-q]').value = query;
  const listBox = $('[data-list]', root);
  const chSel = $('[data-ch]', root);
  const pSel = $('[data-person]', root);
  const tagSel = $('[data-tag]', root);

  // Person filter (?p=<Slack user id>): threads where I mentioned that person or that person mentioned me.
  const people = (t) => [...(t.mentioned_users || []), ...(t.mentioner_users || [])];
  const personName = () => data?.threads.flatMap(people).find(u => u.id === person)?.name || '';
  // Text search: message, mentioned replies, author, channel and the people on the card.
  const haystack = (t) => t._hay ||= [t.message.body, who(t.message).name, data.channels.find(c => c.id === t.channel_id)?.name,
    ...t.mention_replies.flatMap(r => [r.body, who(r).name]), ...people(t).map(u => u.name)].join(' ').toLowerCase();
  const matches = (t) => {
    const q = query.trim().toLowerCase(); if (!q) return true;
    const hay = haystack(t) + ' ' + (notes.get(t.message.id)?.body || '').toLowerCase();
    return q.split(/\s+/).every(w => hay.includes(w));
  };
  const inChannel = (t) => (!ch || t.channel_id === ch) && (!person || people(t).some(u => u.id === person)) && (!tagF || (t.tags || []).includes(tagF)) && matches(t);
  const stateFn = () => STATES.find(x => x[0] === stateF)[2];
  const drawBars = () => {
    const fbox = $('[data-filters]', root);
    if (!fbox.querySelector('[data-f]')) fbox.insertAdjacentHTML('beforeend', FILTERS.map(([k, t]) => `<button type="button" data-f="${k}" role="tab">${t}<b></b></button>`).join(''));
    for (const [k, , fn] of FILTERS) {
      const b = fbox.querySelector(`[data-f="${k}"]`), on = filter === k;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on);
      b.querySelector('b').textContent = data ? data.threads.filter(t => inChannel(t) && fn(t)).length : '';
    }
    // State row counts follow the chosen tab above.
    const sbox = $('[data-states]', root), tabFn = FILTERS.find(f => f[0] === filter)[2];
    if (!sbox.querySelector('[data-s]')) sbox.insertAdjacentHTML('beforeend', STATES.map(([k, t]) => `<button type="button" data-s="${k}" role="tab" class="st-${k}">${t}<b></b></button>`).join(''));
    for (const [k, , fn] of STATES) {
      const b = sbox.querySelector(`[data-s="${k}"]`), on = stateF === k;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on);
      const n = data ? data.threads.filter(t => inChannel(t) && tabFn(t) && fn(t)).length : '';
      b.querySelector('b').textContent = n; b.classList.toggle('has', !!n && k !== 'all' && k !== 'open' && k !== 'done');
    }
    const tagCount = new Map();
    for (const t of data?.threads || []) for (const g of t.tags || []) tagCount.set(g, (tagCount.get(g) || 0) + 1);
    if (tagF && !tagCount.has(tagF)) tagCount.set(tagF, 0);
    const topts = `<option value="">모든 태그</option>${[...tagCount].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([g, n]) => `<option value="${esc(g)}">#${esc(g)} (${n})</option>`).join('')}`;
    if (tagSel.innerHTML !== topts) tagSel.innerHTML = topts;
    tagSel.value = tagF; tagSel.hidden = tagCount.size === 0;
    const opts = `<option value="0">모든 채널</option>${(data?.channels || []).map(c => `<option value="${c.id}">#${esc(c.name)} (${c.count})</option>`).join('')}`;
    if (chSel.innerHTML !== opts) chSel.innerHTML = opts;
    chSel.value = String(ch);
    // Everyone I mentioned or who mentioned me (within the chosen channel), most threads first.
    const count = new Map();
    for (const t of data?.threads || []) {
      if (ch && t.channel_id !== ch) continue;
      for (const u of new Map(people(t).map(u => [u.id, u])).values()) { const c = count.get(u.id) || { ...u, n: 0 }; c.n++; count.set(u.id, c); }
    }
    if (person && !count.has(person) && personName()) count.set(person, { id: person, name: personName(), n: 0 });
    // CRE engineers first (Slack profile title), then by thread count.
    const popts = `<option value="">모든 사람</option>${[...count.values()].sort((a, b) => (b.cre ? 1 : 0) - (a.cre ? 1 : 0) || b.n - a.n || a.name.localeCompare(b.name))
      .map(u => `<option value="${esc(u.id)}">${u.cre ? 'CRE ' : '@'}${esc(u.name)} (${u.n})</option>`).join('')}`;
    if (pSel.innerHTML !== popts) pSel.innerHTML = popts;
    pSel.value = person;
  };

  // Who called whom: caller on the left, the one called on the right (나 → @박종하 / @Seo Youngil → 나).
  const ME = '<span class="sm-me">나</span>', ARROW = '<span class="sm-arrow">→</span>';
  const names = (list = []) => list.length
    ? `${list.slice(0, 4).map(u => `<button type="button" class="sm-who-tag ${u.id === person ? 'on' : ''}" data-p="${esc(u.id)}">@${esc(u.name)}</button>`).join('')}${list.length > 4 ? `<span class="sm-more">+${list.length - 4}</span>` : ''}` : '';
  const tags = (t) => [
    t.wrote && '<span class="sm-tag wrote">내가 작성</span>',
    !t.wrote && t.replied && '<span class="sm-tag replied">답글 참여</span>',
    t.i_mentioned && `<span class="sm-tag imention" title="내가 멘션">${ME}${ARROW}${names(t.mentioned_users) || '멘션'}</span>`,
    t.mentioned && `<span class="sm-tag mention" title="멘션됨">${names(t.mentioner_users) || '멘션'}${ARROW}${ME}</span>`,
    t.cre_replied && `<span class="sm-tag cre-ok">CRE 답변 ${esc(t.cre_replied.users.map(u => u.name).join(', '))}<span class="sm-cre-first">첫 응답 ${span(t.message.created_at, t.cre_replied.first_at)}</span></span>`,
    !t.cre_replied && t.wrote && '<span class="sm-tag cre-wait">CRE 미응답</span>',
    t.resolved && `<span class="sm-tag resolved">${CHECK_ICO}해결됨</span>`,
    isWaiting(t) && `<span class="sm-tag waiting">응답 대기 ${fmtAge(waitingSince(t, data.slack_user))}</span>`,
    isStale(t) && `<span class="sm-tag stale">방치 ${Math.floor(ageH(t.last_activity_at) / 24)}일</span>`,
    ...(t.tags || []).map(g => `<button type="button" class="sm-utag ${g === tagF ? 'on' : ''}" data-tagf="${esc(g)}" style="--ic:${iconColor(g)}">#${esc(g)}</button>`),
  ].filter(Boolean).join('');
  // #1: a thread counts as seen when I open it or expand its replies.
  const markSeen = (t) => {
    if (!t?.new_replies) return;
    t.new_replies = 0; draw();
    api.post(`/slack/seen/${t.message.id}`).catch(() => {});
  };

  // #7: the thread's replies inside the card (latest 5, or all).
  const threadHtml = (m) => {
    if (!expanded.has(m.id)) return '';
    const th = threads.get(m.id);
    if (!th) return '<div class="sm-thread"><div class="sm-thread-load">불러오는 중…</div></div>';
    const all = th.replies.filter(r => !r.deleted), list = showAll.has(m.id) ? all : all.slice(-5);
    return `<div class="sm-thread">${all.length > list.length ? `<button type="button" class="sm-thread-more" data-more>이전 답글 ${all.length - list.length}개 더 보기</button>` : ''}
      ${list.map(r => { const rs = who(r); return `<div class="sm-thread-row">${face(rs, 'xs')}<div class="sm-thread-main"><div class="sm-who"><b>${esc(rs.name)}</b><span class="sm-when">${fmtDateTime(r.created_at)}</span></div><div class="sm-body md">${md(r.body)}</div></div></div>`; }).join('') || '<div class="sm-thread-load">답글이 없습니다.</div>'}</div>`;
  };
  const toggleThread = async (t) => {
    const mid = t.message.id;
    if (expanded.has(mid)) { expanded.delete(mid); draw(); return; }
    expanded.add(mid); markSeen(t); draw();
    try { threads.set(mid, await api.get(`/channels/${t.channel_id}/messages/${mid}/thread`)); }
    catch (e) { expanded.delete(mid); toastError(e); }
    draw();
  };

  // Open the thread straight in the Slack desktop app (slack:// deep link), no web page in between.
  const slackLink = (t, c) => {
    const ts = t.message.meta?.slack?.ts;
    if (!data.team_id || !c?.slack_id || !ts) return `#/channel/${t.channel_id}/${t.message.id}`;
    return `slack://channel?team=${data.team_id}&id=${c.slack_id}&message=${ts}${t.message.reply_count ? `&thread_ts=${ts}` : ""}`;
  };
  const openCard = (href) => { if (href.startsWith("slack://")) location.href = href; else go(href); };

  const card = (t) => {
    const m = t.message, s = who(m), c = data.channels.find(x => x.id === t.channel_id);
    const reps = (m.reply_slack || []).map(r => face(r, 'xs')).join('');
    const reply = (r) => { const rs = who(r); return `
      <div class="sm-reply">${face(rs, 'xs')}<b>${esc(rs.name)}</b><span class="sm-reply-body">${md(r.body.replace(/\s+/g, ' '))}</span><span class="sm-when">${ago(r.created_at)}</span></div>`; };
    const byMe = (r) => r.meta?.slack?.user === data.slack_user;
    const toMe = t.mention_replies.filter(r => !byMe(r)).map(reply).join('');
    const fromMe = t.mention_replies.filter(byMe).map(reply).join('');
    // Last reply of the thread: shown unless I wrote it, the thread is expanded, or it is already listed above.
    const lastReplyHtml = (t) => {
      const lr = t.last_reply;
      if (!lr || lr.user === data.slack_user || expanded.has(m.id) || t.mention_replies.some(r => r.created_at === lr.created_at)) return '';
      return `<div class="sm-last"><span class="sm-last-label">마지막 글</span>${face(lr, 'xs')}<b>${esc(lr.name)}</b><span class="sm-reply-body">${md(lr.body.replace(/\s+/g, ' '))}</span><span class="sm-when">${ago(lr.created_at)}</span></div>`;
    };
    const on = starred.has(m.id);
    const cls = [on && 'starred', t.resolved && 'resolved', t.new_replies && 'has-new', isStale(t) && 'stale'].filter(Boolean).join(' ');
    return `<div class="sm-card ${cls}" role="link" tabindex="0" data-go="${esc(slackLink(t, c))}" data-mid="${m.id}">
      <div class="sm-top">${stamp(t.last_activity_at)}${on ? `<span class="sm-star" title="별표" aria-label="별표">${STAR}</span>` : ''}<span class="sm-ch" style="--ic:${iconColor(c?.name || '')}">${HASH}${esc(c?.name || '')}</span>${tags(t)}<span class="grow"></span>${t.new_replies ? `<span class="sm-new">새 답글 ${t.new_replies}</span>` : ''}<button type="button" class="sm-act" data-note-edit title="메모 / 알림" aria-label="메모 / 알림">${NOTE}</button>${hidden.has(m.id) ? `<button type="button" class="sm-act" data-unhide title="목록에 다시 표시" aria-label="목록에 다시 표시">${RESTORE}</button>` : `<button type="button" class="sm-act sm-hide" data-hide title="목록에서 제거" aria-label="목록에서 제거">${REMOVE}</button>`}</div>
      <div class="sm-msg">${face(s)}<div class="sm-main"><div class="sm-who"><b>${esc(s.name)}</b><span class="sm-when">${fmtDateTime(m.created_at)}</span></div>
        <div class="sm-body md">${md(m.body)}</div></div></div>
      ${toMe ? `<div class="sm-replies">${toMe}</div>` : ''}${fromMe ? `<div class="sm-replies mine">${fromMe}</div>` : ''}
      ${noteHtml(notes.get(m.id))}
      ${lastReplyHtml(t)}
      ${m.reply_count ? `<div class="sm-foot"><span class="sm-reps">${reps}</span><span class="sm-cnt">${m.reply_count}개의 댓글</span><span class="sm-when">마지막 답글 ${ago(m.last_reply_at)}</span><button type="button" class="sm-expand ${expanded.has(m.id) ? 'on' : ''}" data-expand aria-expanded="${expanded.has(m.id)}">${expanded.has(m.id) ? '답글 접기' : '답글 펼치기'}<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>${threadHtml(m)}` : ''}
    </div>`;
  };

  const draw = () => {
    drawBars();
    if (!data) return;
    if (!data.linked) { listBox.innerHTML = '<div class="empty">연결된 Slack 계정이 없습니다.</div>'; return; }
    const fn = FILTERS.find(f => f[0] === filter)[2], sf = stateFn();
    // New replies first, then waiting / stale, then the rest; resolved at the bottom (each group keeps latest-activity order).
    const rank = (t) => t.resolved ? 3 : t.new_replies ? 0 : isWaiting(t) || isStale(t) ? 1 : 2;
    const rows = data.threads.filter(t => inChannel(t) && fn(t) && sf(t)).map((t, i) => [t, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]);
    listBox.innerHTML = rows.length ? `<div class="sm-list">${rows.map(card).join('')}</div>` : '<div class="empty">관련된 글이 없습니다.</div>';
    highlight(listBox);
  };

  // Mark every search word inside the rendered cards (text nodes only, so links / mentions keep working).
  const highlight = (box) => {
    const words = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
    if (!words.length) return;
    const re = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|'), 'gi');
    for (const scope of box.querySelectorAll('.sm-body, .sm-reply, .sm-who b, .sm-ch, .sm-tag')) {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) { re.lastIndex = 0; if (re.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode); }
      for (const n of nodes) {
        re.lastIndex = 0;
        const frag = document.createDocumentFragment(), s = n.nodeValue;
        let last = 0;
        for (const m of s.matchAll(re)) {
          frag.append(s.slice(last, m.index));
          const mark = document.createElement('mark'); mark.className = 'sm-hl'; mark.textContent = m[0];
          frag.append(mark); last = m.index + m[0].length;
        }
        frag.append(s.slice(last));
        n.replaceWith(frag);
      }
    }
  };

  const load = async () => {
    const [d, st, nt, hd] = await Promise.all([
      api.get('/slack/mine').catch((e) => { toastError(e); return { linked: true, channels: [], threads: [] }; }),
      api.get('/stars').catch(() => ({ messages: [] })),
      api.get('/slack/notes').catch(() => ({ notes: [] })),
      api.get('/slack/hidden').catch(() => ({ messages: [] })),
    ]);
    data = d; starred = new Set(st.messages); setNotes(nt.notes); hidden = new Set(hd.messages);
    if (ch && !data.channels.some(c => c.id === ch)) ch = 0;
    if (person && !personName()) person = '';
    draw();
  };

  root.onclick = (e) => {
    const f = e.target.closest('[data-f]');
    if (f) {
      if (f.dataset.f !== filter) {
        const idx = (k) => FILTERS.findIndex(x => x[0] === k), dir = Math.sign(idx(f.dataset.f) - idx(filter));
        filter = f.dataset.f; syncUrl(); draw(); swapIn(listBox, dir); // list slides in from the side of the new tab
      }
      return;
    }
    const sb = e.target.closest('[data-s]');
    if (sb) {
      if (sb.dataset.s !== stateF) {
        const idx = (k) => STATES.findIndex(x => x[0] === k), dir = Math.sign(idx(sb.dataset.s) - idx(stateF));
        stateF = sb.dataset.s; syncUrl(); draw(); swapIn(listBox, dir);
      }
      return;
    }
    const tf = e.target.closest('[data-tagf]');
    if (tf) { tagF = tagF === tf.dataset.tagf ? '' : tf.dataset.tagf; syncUrl(); draw(); swapIn(listBox); return; }
    const p = e.target.closest('[data-p]');
    if (p) { person = person === p.dataset.p ? '' : p.dataset.p; syncUrl(); draw(); root.querySelector('.sm-page')?.scrollIntoView({ block: 'start' }); return; }
    if (e.target.closest('[data-clear-p]')) { person = ''; syncUrl(); draw(); return; }
    const ex = e.target.closest('[data-expand]');
    if (ex) { const mid = Number(ex.closest('[data-mid]').dataset.mid); const t = data.threads.find(x => x.message.id === mid); if (t) toggleThread(t); return; }
    const more = e.target.closest('[data-more]');
    if (more) { showAll.add(Number(more.closest('[data-mid]').dataset.mid)); draw(); return; }
    if (e.target.closest('a[href], button')) return; // links inside a message keep working
    if (e.target.closest('.sm-thread')) return; // reading expanded replies never opens Slack
    const hb = e.target.closest('[data-hide], [data-unhide]');
    if (hb) { setHidden(Number(hb.closest('[data-mid]').dataset.mid), hb.matches('[data-hide]')); return; }
    const ne = e.target.closest('[data-note-edit]');
    if (ne) { editNote(Number(ne.closest('[data-mid]').dataset.mid)); return; }
    const c = e.target.closest('[data-go]'); if (c && !getSelection().toString()) { markSeen(threadOf(c)); openCard(c.dataset.go); }
  };
  const threadOf = (el) => data?.threads.find(x => x.message.id === Number(el.closest('[data-mid]')?.dataset.mid));
  root.onkeydown = (e) => { const c = e.target.closest?.('[data-go]'); if (c && e.key === 'Enter') { markSeen(threadOf(c)); openCard(c.dataset.go); } };
  // #3: resolved / back to open.
  const setResolved = async (t, on) => {
    t.resolved = on; draw();
    try { await api.put(`/slack/resolved/${t.message.id}`, { resolved: on }); toast(on ? '해결됨으로 표시했습니다.' : '진행 중으로 되돌렸습니다.', 'ok'); }
    catch (e) { t.resolved = !on; toastError(e); draw(); }
  };
  const editTags = async (t) => {
    const list = await openTagEditor(t.message, t.tags || []);
    if (!list) return;
    t.tags = list; draw();
  };
  // Right-click a card: star / unstar it, so it can be found again under the '별표' tab.
  const setNotes = (list = []) => { notes = new Map(list.map(n => [n.message_id, n])); };
  const editNote = async (mid) => {
    const list = await openNoteEditor(mid, notes.get(mid));
    if (!list) return;
    setNotes(list); draw();
    const n = notes.get(mid);
    toast(!n ? '메모를 삭제했습니다.' : n.remind_at ? '메모와 알림을 저장했습니다.' : '메모를 저장했습니다.', 'ok');
  };
  // Remove a card from the list (or put it back). The card folds away first; the toast offers 되돌리기.
  const setHidden = async (mid, on, { undo = true } = {}) => {
    const card = listBox.querySelector(`.sm-card[data-mid="${mid}"]`);
    if (card && !reduceMotion()) {
      const h = card.offsetHeight; card.style.overflow = 'hidden';
      await card.animate([{ opacity: 1, height: h + 'px', marginBottom: '0px' }, { opacity: 0, height: '0px', marginBottom: '-10px', paddingTop: '0px', paddingBottom: '0px' }],
        { duration: 220, easing: 'cubic-bezier(.4,0,.2,1)' }).finished.catch(() => {});
      card.style.display = 'none';
    }
    on ? hidden.add(mid) : hidden.delete(mid); draw();
    try {
      hidden = new Set((await (on ? api.put(`/slack/hidden/${mid}`) : api.del(`/slack/hidden/${mid}`))).messages);
      if (undo) toast(on ? '목록에서 제거했습니다. 눌러서 되돌리기' : '목록에 다시 표시했습니다.', 'ok', on ? () => setHidden(mid, false, { undo: false }) : null);
    } catch (e) { on ? hidden.delete(mid) : hidden.add(mid); toastError(e); }
    draw();
  };
  const toggleStar = async (mid) => {
    const on = !starred.has(mid);
    on ? starred.add(mid) : starred.delete(mid); draw(); // optimistic
    try {
      starred = new Set((await (on ? api.put(`/stars/${mid}`) : api.del(`/stars/${mid}`))).messages);
      toast(on ? '별표 표시했습니다.' : '별표를 해제했습니다.', 'ok');
    } catch (e) { on ? starred.delete(mid) : starred.add(mid); toastError(e); }
    draw();
  };
  root.oncontextmenu = (e) => {
    const c = e.target.closest('[data-mid]'); if (!c || getSelection().toString()) return;
    e.preventDefault();
    const mid = Number(c.dataset.mid), on = starred.has(mid), th = threadOf(c);
    const at = document.createElement('div');
    at.style.cssText = `position:fixed;left:${e.clientX}px;top:${e.clientY}px;width:0;height:0`;
    document.body.appendChild(at);
    menu(at, [{ label: on ? '별표 해제' : '별표 표시', icon: STAR, onClick: () => toggleStar(mid) },
      { label: notes.has(mid) ? '메모 / 알림 편집' : '메모 / 알림 추가', icon: NOTE, onClick: () => editNote(mid) },
      th && { label: th.resolved ? '진행 중으로 되돌리기' : '해결됨으로 표시', icon: CHECK_ICO, onClick: () => setResolved(th, !th.resolved) },
      th && { label: th.tags?.length ? '태그 편집' : '태그 추가', icon: TAG_ICO, onClick: () => editTags(th) },
      th && { label: '비슷한 글 찾기', icon: SIMILAR_ICO, onClick: () => openSimilar(th.message) },
      { sep: true },
      hidden.has(mid) ? { label: '목록에 다시 표시', icon: RESTORE, onClick: () => setHidden(mid, false) } : { label: '목록에서 제거', icon: REMOVE, danger: true, onClick: () => setHidden(mid, true) }], { className: 'sm-menu' });
    at.remove();
  };
  chSel.onchange = () => { ch = Number(chSel.value) || 0; syncUrl(); draw(); swapIn(listBox); };
  pSel.onchange = () => { person = pSel.value; syncUrl(); draw(); swapIn(listBox); };
  tagSel.onchange = () => { tagF = tagSel.value; syncUrl(); draw(); swapIn(listBox); };
  root.querySelector('[data-q]').oninput = (e) => { query = e.target.value; syncUrl('type'); draw(); };

  // New Slack messages arrive in the background: refresh when one lands in an imported channel.
  let t = null;
  const refresh = () => { clearTimeout(t); t = setTimeout(() => { threads.clear(); load().then(() => Promise.all([...expanded].map(async mid => { const x = data.threads.find(y => y.message.id === mid); if (x) threads.set(mid, await api.get(`/channels/${x.channel_id}/messages/${mid}/thread`).catch(() => ({ replies: [] }))); })).then(draw)); }, 800); };
  store.socket?.on('message:new', refresh);
  // A reminder fired: reload notes so the card shows it as done.
  const onNotif = (n) => { if (n.type === 'reminder') api.get('/slack/notes').then(r => { setNotes(r.notes); draw(); }).catch(() => {}); };
  store.socket?.on('notification', onNotif);

  drawBars();
  await load();
  const cleanup = () => { clearTimeout(t); store.socket?.off('message:new', refresh); store.socket?.off('notification', onNotif); };
  cleanup.update = (_, qs) => { readQuery(qs); draw(); return true; };
  return cleanup;
}
