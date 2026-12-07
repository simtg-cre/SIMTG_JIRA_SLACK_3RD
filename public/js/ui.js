// UI helpers: escaping, formatting, markdown-lite, modals, popovers, toasts.
import { store } from './store.js';
import { fileUrl } from './api.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// ---------------------------------------------------------------- formatting
const pad = (n) => String(n).padStart(2, '0');
export function fmtTime(iso) { const d = new Date(iso); return `${d.getHours() < 12 ? '오전' : '오후'} ${(d.getHours() % 12) || 12}:${pad(d.getMinutes())}`; }
export function fmtDate(iso) { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`; }
export function fmtDateTime(iso) { return `${fmtDate(iso)} ${fmtTime(iso)}`; }
export function fmtDay(iso) {
  const d = new Date(iso); const t = new Date();
  const y = new Date(); y.setDate(t.getDate() - 1);
  const date = `${d.getFullYear() !== t.getFullYear() ? d.getFullYear() + '년 ' : ''}${d.getMonth() + 1}월 ${d.getDate()}일 (${'일월화수목금토'[d.getDay()]})`;
  // Today / yesterday keep the word and also show the real date: "오늘 · 11월 28일 (토)"
  if (d.toDateString() === t.toDateString()) return `오늘 · ${date}`;
  if (d.toDateString() === y.toDateString()) return `어제 · ${date}`;
  return date;
}
export function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return '방금 전';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}일 전`;
  return fmtDate(iso);
}
export function fmtSize(n) { if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; }

// ---------------------------------------------------------------- domain renderers
// Generic person silhouette (head + shoulders) instead of name initials; the user's color stays as the background.
// Fills the whole tile: head sits high, shoulders run off the bottom and both sides (clipped by the tile's rounded corners).
const PERSON_SVG = '<svg class="av-person" viewBox="0 0 24 24" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><circle cx="12" cy="9.2" r="5.2" fill="currentColor"/><path d="M-1 26c0-6.4 5.8-10.6 13-10.6S25 19.6 25 26z" fill="currentColor"/></svg>';
export function avatar(userOrId, size = '', showPresence = false) {
  const u = typeof userOrId === 'object' && userOrId ? userOrId : store.users.get(userOrId);
  if (!u) return `<span class="avatar ${size}" style="background:#64748b">${PERSON_SVG}</span>`;
  const dot = showPresence ? `<span class="dot ${u.online ? 'on' : ''}"></span>` : '';
  const face = u.avatar_file_id ? `<img class="av-img" src="${fileUrl(u.avatar_file_id)}" alt="" loading="lazy" draggable="false">` : PERSON_SVG;
  return `<span class="avatar ${size}" style="background:${esc(u.color || '#4f46e5')}" title="${esc(u.display_name)}">${face}${dot}</span>`;
}
/** Status line: emoji + message ("🏖 휴가 중"), empty string when none. */
export const statusOf = (u) => [u?.status_emoji, u?.status_text].filter(Boolean).join(' ');
export const userName = (id) => store.users.get(id)?.display_name || (id ? '(알 수 없음)' : '미지정');

export const meta = () => store.meta;
export function statusBadge(s) { return `<span class="status ${esc(s)}">${esc(store.meta.STATUS_LABEL[s] || s)}</span>`; }
const TYPE_CHAR = { epic: '⚡', story: 'S', task: '✓', bug: '!', subtask: '↳' };
export function typeIcon(t) { return `<span class="type-ico ${esc(t)}" title="${esc(store.meta.TYPE_LABEL[t] || t)}">${TYPE_CHAR[t] || '?'}</span>`; }
const PRIO_CHAR = { highest: '⇈', high: '↑', medium: '=', low: '↓', lowest: '⇊' };
export function prioIcon(p) { return `<span class="prio ${esc(p)}" title="${esc(store.meta.PRIORITY_LABEL[p] || p)}">${PRIO_CHAR[p] || ''}</span>`; }
export function roleBadge(role) { return `<span class="role-badge ${esc(role)}">${esc({ admin: '관리자', member: '일반', guest: '게스트' }[role] || role)}</span>`; }

// ---------------------------------------------------------------- markdown-lite (escape first, then format)
export function md(text) {
  if (!text) return '';
  const blocks = [];
  let s = String(text).replace(/```(?:\w*\n)?([\s\S]*?)```/g, (_, code) => { blocks.push(code); return `\u0000${blocks.length - 1}\u0000`; });
  s = esc(s);
  const inlines = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => { inlines.push(c); return `\u0001${inlines.length - 1}\u0001`; });
  // Links become placeholders first so bold/italic markers can never land inside an <a> or its href.
  const links = [];
  const link = (url, label) => { links.push(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`); return `\u0002${links.length - 1}\u0002`; };
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (_, label, url) => link(url, label));
  s = s.replace(/(https?:\/\/[^\s<\u0002]+[^\s<.,;:!?)\]'"*_~\u0002])/g, (u) => link(u, u));
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
       .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<i>$2</i>')
       .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?]|$)/g, '$1<i>$2</i>')
       .replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
  const me = store.me?.username?.toLowerCase();
  s = s.replace(/(^|[^\w&])@([a-zA-Z0-9._-]{3,32})/g, (m, pre, name) => {
    const u = [...store.users.values()].find(x => x.username.toLowerCase() === name.toLowerCase());
    if (u) return `${pre}<span class="mention ${name.toLowerCase() === me ? 'me' : ''}" data-user="${u.id}">@${esc(u.display_name)}</span>`;
    if (['channel', 'here', 'everyone', 'group'].includes(name)) return `${pre}<span class="mention">@${name}</span>`;
    return m;
  });
  // Names that are not TeamHub users (e.g. Slack people / groups such as @김민서, @team-cre) still read as mentions.
  s = s.replace(/(^|[^\w&>"])@([가-힣][가-힣a-zA-Z0-9._-]{0,31}|team-[a-zA-Z0-9._-]{1,30})/g, (m, pre, name) => `${pre}<span class="mention">@${name}</span>`);
  const keys = store.projectKeys();
  if (keys.length) {
    const re = new RegExp(`(^|[^\\w/-])((?:${keys.join('|')})-\\d+)(?![\\w-])`, 'gi');
    s = s.replace(re, (m, pre, key) => `${pre}<a class="issue-chip" data-issue-key="${key.toUpperCase()}" href="#/issue/${key.toUpperCase()}"><span class="k">${key.toUpperCase()}</span></a>`);
  }
  s = s.replace(/(^|\s)#([a-z0-9가-힣._-]{2,40})/g, (m, pre, name) => {
    const ch = [...store.channels.values()].find(c => c.name === name);
    return ch ? `${pre}<a href="#/channel/${ch.id}">#${name}</a>` : m;
  });
  // line-level: quotes and bullet lists
  const lines = s.split('\n');
  const out = [];
  let inList = false;
  for (const line of lines) {
    const q = line.match(/^&gt;\s?(.*)$/);
    const li = line.match(/^\s*[-*•]\s+(.*)$/);
    if (li) { if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${li[1]}</li>`); continue; }
    if (inList) { out.push('</ul>'); inList = false; }
    out.push(q ? `<blockquote>${q[1]}</blockquote>` : line + '\n');
  }
  if (inList) out.push('</ul>');
  s = out.join('').replace(/\n$/, '');
  s = s.replace(/<\/blockquote>\n?/g, '</blockquote>').replace(/<\/ul>\n?/g, '</ul>');
  s = s.replace(/\u0001(\d+)\u0001/g, (_, i) => `<code>${inlines[i]}</code>`);
  s = s.replace(/\u0000(\d+)\u0000\n?/g, (_, i) => `<pre>${esc(blocks[i])}</pre>`);
  s = s.replace(/\u0002(\d+)\u0002/g, (_, i) => links[i]);
  // Re-serialise through the parser so every message is balanced HTML (an unclosed tag can't leak into the next one).
  const t = document.createElement('template');
  t.innerHTML = s;
  return t.innerHTML;
}

// Decorate issue chips with live status (cached).
const issueCache = new Map();
export async function hydrateIssueChips(root) {
  for (const a of $$('a.issue-chip[data-issue-key]:not([data-h])', root)) {
    a.dataset.h = '1';
    const key = a.dataset.issueKey;
    let p = issueCache.get(key);
    if (!p) { p = (await import('./api.js')).api.get(`/issues/key/${key}`).catch(() => null); issueCache.set(key, p); setTimeout(() => issueCache.delete(key), 30000); }
    p.then(i => {
      if (!i) { a.classList.add('missing'); a.title = '이슈를 찾을 수 없거나 접근 권한이 없습니다'; return; }
      a.title = `${i.title} / ${store.meta.STATUS_LABEL[i.status]}`;
      a.classList.toggle('done', i.status === 'done' || i.status === 'drop');
      if (!a.querySelector('.type-ico')) a.insertAdjacentHTML('afterbegin', typeIcon(i.type));
    });
  }
}
export const invalidateIssue = (key) => issueCache.delete(key);

// ---------------------------------------------------------------- motion
// Popups animate in via CSS; leave() adds "leaving" (exit animation in CSS) and detaches the node when it ends.
export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export function leave(node, ms = 180) {
  if (!node) return Promise.resolve();
  if (!node.isConnected || reduceMotion()) { node.remove(); return Promise.resolve(); }
  if (node._leaving) return node._leaving;
  node.style.animation = ''; // a morphed popover pins animation:none inline; let the exit animation run
  node.classList.add('leaving');
  node._leaving = new Promise(res => {
    let done = false;
    const fin = () => { if (done) return; done = true; node.remove(); res(); };
    node.addEventListener('animationend', (e) => { if (e.target === node) fin(); });
    setTimeout(fin, ms + 80);
  });
  return node._leaving;
}
// Page transition for the main content area: quick fade-out, then rise-in of the new page.
export function pageOut(node) {
  if (reduceMotion() || !node.firstElementChild) return Promise.resolve();
  const a = node.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-4px)' }], { duration: 110, easing: 'ease-in', fill: 'forwards' });
  return a.finished.catch(() => {});
}
// ---- tabs: the active marker slides from the previously active tab to the new one.
// Works for tab bars re-rendered by the router too: the last marker position is remembered per tab group.
// Tab bars, segmented switches and filter-chip groups all get the same sliding marker.
const TAB_GROUPS = '.tabs, .dash-tabs, .set-nav, .pp-chips, .pp-views, [data-slide-group]';
const ACTIVE_ITEM = 'a.active, button.on, button.active, [role="radio"][aria-checked="true"], [role="tab"][aria-selected="true"]';
const lastInk = new Map();
const tabGroupKey = (bar) => bar.dataset.tabsKey || `${bar.className.split(' ')[0]}|${(location.hash.split('?')[0] || '#/').replace(/\/[^/]*$/, '')}`;
export function animateTabs(root = document) {
  const bars = root.matches?.(TAB_GROUPS) ? [root] : [...root.querySelectorAll(TAB_GROUPS)];
  for (const bar of bars) {
    const act = bar.querySelector(ACTIVE_ITEM);
    let ink = bar.querySelector(':scope > .tab-ink');
    if (!act) { ink?.remove(); continue; }
    if (!ink) { ink = document.createElement('span'); ink.className = 'tab-ink'; ink.setAttribute('aria-hidden', 'true'); bar.prepend(ink); }
    bar.classList.add('has-ink');
    const to = { x: act.offsetLeft, y: act.offsetTop, w: act.offsetWidth, h: act.offsetHeight };
    const key = tabGroupKey(bar), from = lastInk.get(key) || ink._at;
    const place = (r) => { ink.style.transform = `translate(${r.x}px, ${r.y}px)`; ink.style.width = r.w + 'px'; ink.style.height = r.h + 'px'; };
    if (from && !reduceMotion() && (from.x !== to.x || from.y !== to.y || from.w !== to.w)) {
      ink.style.transition = 'none'; place(from); void ink.offsetWidth; ink.style.transition = '';
    }
    place(to);
    ink._at = to; lastInk.set(key, to);
  }
}
/** Content of an in-place tab switch slides in from the side it came from (dir: -1 left, 1 right). */
export function swapIn(node, dir = 0) {
  if (!node || reduceMotion()) return;
  node.getAnimations?.().forEach(a => a.cancel());
  node.animate([{ opacity: 0, transform: `translateX(${dir * 14}px)` }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
}
addEventListener('resize', () => { for (const bar of document.querySelectorAll(TAB_GROUPS)) { const i = bar.querySelector(':scope > .tab-ink'); if (i) i._at = null; } animateTabs(); });
// Keep every marker in sync automatically: whenever groups are (re)rendered or their selection changes, slide.
let inkFrame = 0;
new MutationObserver((muts) => {
  if (inkFrame) return;
  if (!muts.some(m => m.type === 'childList' ? [...m.addedNodes].some(n => n.nodeType === 1 && !n.classList?.contains('tab-ink')) : m.target.closest?.(TAB_GROUPS))) return;
  inkFrame = requestAnimationFrame(() => { inkFrame = 0; animateTabs(); });
}).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-checked', 'aria-selected'] });

export function pageIn(node) {
  node.getAnimations().forEach(a => a.cancel());
  if (reduceMotion()) return;
  node.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
}

// ---------------------------------------------------------------- toasts
// Sonner-style stack: toasts overlap as a deck (newest in front), the deck fans out on hover
// and auto-dismiss timers pause while the pointer is over it.
const TOAST_ICON = {
  ok: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="currentColor"/><path d="M6 10.4l2.6 2.6L14 7.6" fill="none" stroke="var(--toast-bg)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  error: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="currentColor"/><path d="M10 5.5v5.5" stroke="var(--toast-bg)" stroke-width="2" stroke-linecap="round"/><circle cx="10" cy="14.2" r="1.15" fill="var(--toast-bg)"/></svg>',
};
const TOAST = { visible: 3, peek: 14, gap: 10, shrink: 0.05 };
let toastsExpanded = false;

function toastBox() {
  const box = $('#toasts');
  if (box && !box._bound) {
    box._bound = true;
    box.addEventListener('mouseenter', () => { toastsExpanded = true; liveToasts().forEach(pauseToast); layoutToasts(); });
    box.addEventListener('mouseleave', () => { toastsExpanded = false; liveToasts().forEach(resumeToast); layoutToasts(); });
  }
  return box;
}
const liveToasts = () => [...($('#toasts')?.children || [])].filter(t => !t._out).reverse(); // newest first

function layoutToasts() {
  const box = $('#toasts'); if (!box) return;
  const list = liveToasts();
  const frontH = list[0]?._h || 0;
  let y = 0;
  list.forEach((t, i) => {
    const hidden = !toastsExpanded && i >= TOAST.visible;
    if (t._entering) { if (toastsExpanded) y += t._h + TOAST.gap; return; } // keeps its start position until the next frame
    if (toastsExpanded) {
      t.style.transform = `translateY(${-y}px)`;
      t.style.height = `${t._h}px`;
      y += t._h + TOAST.gap;
    } else {
      t.style.transform = `translateY(${-Math.min(i, TOAST.visible) * TOAST.peek}px) scale(${1 - Math.min(i, TOAST.visible) * TOAST.shrink})`;
      t.style.height = `${i ? frontH : t._h}px`; // cards behind take the front card's height so they peek evenly
    }
    t.style.opacity = hidden ? '0' : '1';
    t.style.zIndex = String(100 - i);
    t.style.pointerEvents = hidden ? 'none' : '';
    t.classList.toggle('behind', !toastsExpanded && i > 0);
  });
  // the container covers the deck so hovering anywhere on it keeps it expanded
  box.style.height = list.length ? `${toastsExpanded ? y - TOAST.gap : frontH + Math.min(list.length - 1, TOAST.visible - 1) * TOAST.peek}px` : '0';
}

function pauseToast(t) { if (!t._timer) return; clearTimeout(t._timer); t._timer = null; t._left -= Date.now() - t._start; }
function resumeToast(t) { if (t._out || t._timer) return; t._start = Date.now(); t._timer = setTimeout(() => dismissToast(t), Math.max(800, t._left)); }

function dismissToast(t) {
  if (t._out) return;
  t._out = true; clearTimeout(t._timer);
  t.classList.add('out');
  layoutToasts();
  if (liveToasts().length === 0) { toastsExpanded = false; }
  setTimeout(() => { t.remove(); layoutToasts(); }, reduceMotion() ? 0 : 320);
}

export function toast(msg, type = '', onClick = null, title = '') {
  const box = toastBox(); if (!box) return;
  const head = title || msg, desc = title ? msg : '';
  const t = el(`<div class="toast ${type}" role="${type === 'error' ? 'alert' : 'status'}">
    ${TOAST_ICON[type] ? `<span class="toast-ico">${TOAST_ICON[type]}</span>` : ''}
    <div class="toast-text"><div class="tt">${esc(head)}</div>${desc ? `<div class="td">${esc(desc)}</div>` : ''}</div></div>`);
  if (onClick) t.classList.add('clickable');
  t.onclick = () => { onClick?.(); dismissToast(t); };
  box.appendChild(t);
  t._h = t.offsetHeight;          // natural height, measured before the deck squeezes it
  t._entering = true;             // starts below the stack…
  t.style.transform = 'translateY(110%)'; t.style.opacity = '0'; t.style.height = `${t._h}px`; t.style.zIndex = '101';
  t._left = type === 'error' ? 6000 : 4000;
  if (toastsExpanded) t._timer = null; else resumeToast(t);
  requestAnimationFrame(() => requestAnimationFrame(() => { t._entering = false; layoutToasts(); })); // …and slides into place
  layoutToasts();
}
export const toastError = (e) => toast(e?.message || String(e), 'error');

// ---------------------------------------------------------------- modal
export function modal({ title = '', body = '', size = '', foot = null, onClose = null, headExtra = '', locked = false }) {
  const bd = el(`<div class="modal-backdrop"><div class="modal ${size}" role="dialog" aria-modal="true">
    ${title !== null ? `<div class="modal-head"><h2 class="grow">${title}</h2>${headExtra}${locked ? '' : '<button class="btn ghost icon" data-close aria-label="닫기">✕</button>'}</div>` : ''}
    <div class="modal-body"></div>${foot !== null ? '<div class="modal-foot"></div>' : ''}</div></div>`);
  const m = bd.firstElementChild;
  const b = $('.modal-body', m);
  if (typeof body === 'string') b.innerHTML = body; else if (body) b.appendChild(body);
  if (foot !== null) { const f = $('.modal-foot', m); if (typeof foot === 'string') f.innerHTML = foot; else f.appendChild(foot); }
  let closed = false;
  const close = () => { if (closed) return; closed = true; leave(bd); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e) => { if (!locked && e.key === 'Escape' && !document.querySelector('.popover:not(.leaving)') && bd === $$('.modal-backdrop:not(.leaving)').at(-1)) close(); };
  bd.addEventListener('mousedown', (e) => { if (!locked && e.target === bd) close(); });
  bd.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
  // Enter in a single-line field triggers the primary footer button (forms here have no inline submit button).
  m.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.target.matches('.modal-body input:not([type=checkbox]):not([type=file])')) {
      const ok = m.querySelector('.modal-foot [data-ok]');
      if (ok) { e.preventDefault(); ok.click(); }
    }
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(bd);
  setTimeout(() => $('[autofocus], input:not([type=hidden]), textarea', m)?.focus(), 30);
  return { el: m, body: b, close };
}

export function confirmDialog(message, { okText = '확인', danger = false, title = '확인' } = {}) {
  return new Promise(resolve => {
    let result = false;
    const m = modal({
      title: esc(title), body: `<p style="margin:0;white-space:pre-wrap">${esc(message)}</p>`,
      foot: `<button class="btn" data-close>취소</button><button class="btn ${danger ? 'danger solid' : 'primary'}" data-ok>${esc(okText)}</button>`,
      onClose: () => resolve(result),
    });
    $('[data-ok]', m.el).onclick = () => { result = true; m.close(); };
    $('[data-ok]', m.el).focus();
  });
}

export function promptDialog(title, { value = '', placeholder = '', okText = '확인', multiline = false } = {}) {
  return new Promise(resolve => {
    let result = null;
    const m = modal({
      title: esc(title),
      body: multiline ? `<textarea class="input" rows="4" placeholder="${esc(placeholder)}">${esc(value)}</textarea>` : `<input class="input" value="${esc(value)}" placeholder="${esc(placeholder)}">`,
      foot: `<button class="btn" data-close>취소</button><button class="btn primary" data-ok>${esc(okText)}</button>`,
      onClose: () => resolve(result),
    });
    const inp = $('input, textarea', m.el);
    const ok = () => { result = inp.value; m.close(); };
    $('[data-ok]', m.el).onclick = ok;
    if (!multiline) inp.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
  });
}

// ---------------------------------------------------------------- segmented controls: sliding selection thumb
// Any group matching SEG_SELECTOR (or carrying .seg-slide) gets one absolutely positioned thumb that glides to
// the selected button (.on / .sel / aria-checked="true"). Works whether a view toggles classes or re-renders.
// (groups listed in TAB_GROUPS above already get the .tab-ink marker, so they are not repeated here)
const SEG_SELECTOR = '.seg-slide, .proj-chips';
const SEG_ACTIVE = '.on, .sel, [aria-checked="true"]';
function placeSegThumb(g) {
  let thumb = g.querySelector(':scope > .seg-thumb');
  const first = !thumb;
  if (first) { thumb = document.createElement('span'); thumb.className = 'seg-thumb'; thumb.setAttribute('aria-hidden', 'true'); g.prepend(thumb); g.classList.add('seg-ready'); }
  const btn = [...g.children].find(c => c !== thumb && c.matches(SEG_ACTIVE));
  if (!btn || !btn.offsetWidth) { thumb.style.opacity = '0'; return; }
  const key = `${btn.offsetLeft},${btn.offsetTop},${btn.offsetWidth},${btn.offsetHeight}`;
  if (thumb._key === key) return;
  const jump = first || thumb.style.opacity === '0';
  if (jump) thumb.classList.add('no-anim');
  thumb._key = key;
  Object.assign(thumb.style, { opacity: '1', width: btn.offsetWidth + 'px', height: btn.offsetHeight + 'px', transform: `translate(${btn.offsetLeft}px, ${btn.offsetTop}px)` });
  if (jump) { void thumb.offsetWidth; thumb.classList.remove('no-anim'); }
}
let segQueued = false;
const syncSegs = () => {
  if (segQueued) return; segQueued = true;
  requestAnimationFrame(() => { segQueued = false; document.querySelectorAll(SEG_SELECTOR).forEach(placeSegThumb); });
};
new MutationObserver((muts) => {
  // ignore the thumb's own style writes
  if (muts.every(m => m.target.classList?.contains('seg-thumb'))) return;
  syncSegs();
}).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-checked'] });
addEventListener('resize', () => { document.querySelectorAll(SEG_SELECTOR + ' > .seg-thumb').forEach(t => { t._key = ''; }); syncSegs(); });
document.fonts?.ready?.then(syncSegs);

// ---------------------------------------------------------------- popover menu
let openPop = null;
let lastClosed = null; // { p, t, rect } — lets the next popover morph out of the one just closed
export function closePopover() {
  const p = openPop; openPop = null;
  if (p) { lastClosed = { p, anchor: p._anchor, t: performance.now(), rect: p.getBoundingClientRect() }; leave(p, 120); }
  p?._onClose?.();
}
// Morph (Stripe-style): switching menus moves/resizes one panel instead of closing and reopening,
// and the new content slides in from the direction the panel travelled.
function morphFrom(p, a) {
  if (!p.isConnected) return;
  const b = p.getBoundingClientRect();
  const dx = a.left - b.left, dy = a.top - b.top;
  const ease = 'cubic-bezier(.2,.8,.2,1)';
  const anim = p.animate([
    { transform: `translate(${dx}px, ${dy}px)`, width: a.width + 'px', height: a.height + 'px' },
    { transform: 'none', width: b.width + 'px', height: b.height + 'px' },
  ], { duration: 260, easing: ease });
  const dir = Math.sign(-dx);
  [...p.children].forEach(c => c.animate([{ opacity: 0, transform: `translateX(${dir * 24}px)` }, { opacity: 1, transform: 'none' }], { duration: 240, easing: ease }));
  // Keep the CSS open animation off afterwards, otherwise dropping .morph would replay it (the popup "opens twice").
  anim.finished.catch(() => {}).then(() => { p.style.animation = 'none'; p.classList.remove('morph'); });
}
document.addEventListener('mousedown', (e) => { if (openPop && !openPop.contains(e.target)) closePopover(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openPop) { e.stopPropagation(); closePopover(); } }, true);

export function popover(anchor, content, { align = 'left', className = '', minWidth = 0 } = {}) {
  closePopover();
  const recent = lastClosed && performance.now() - lastClosed.t < 300 ? lastClosed : null;
  lastClosed = null;
  const p = el(`<div class="popover ${className}"></div>`);
  p._anchor = anchor;
  // Clicking the trigger of the popup that is open closes it (mousedown already started the exit)
  // instead of reopening the same popup. The caller gets a detached element it can safely wire up.
  if (recent && recent.anchor === anchor) {
    if (typeof content === 'string') p.innerHTML = content; else p.appendChild(content);
    return p;
  }
  const from = recent && !reduceMotion() ? recent : null;
  if (from) from.p.remove(); // the old panel becomes the new one
  if (from) {
    p.classList.add('morph');
    queueMicrotask(() => morphFrom(p, from.rect)); // after callers finish repositioning
  }
  if (minWidth) p.style.minWidth = minWidth + 'px';
  if (typeof content === 'string') p.innerHTML = content; else p.appendChild(content);
  document.body.appendChild(p);
  const r = anchor.getBoundingClientRect();
  // Layout size, not getBoundingClientRect(): the open animation starts scaled down (.92),
  // which made popovers near the right edge measure too small and spill off-screen.
  const pr = { width: p.offsetWidth, height: p.offsetHeight };
  let top = r.bottom + 4;
  if (top + pr.height > innerHeight - 8) { top = Math.max(8, r.top - pr.height - 4); p.classList.add('up'); }
  let left = align === 'right' ? r.right - pr.width : r.left;
  left = Math.min(Math.max(8, left), innerWidth - pr.width - 8);
  p.style.top = top + 'px'; p.style.left = left + 'px';
  openPop = p;
  return p;
}

// Menu of {label, icon, onClick, danger, sep}
export function menu(anchor, items, opts) {
  const html = items.filter(Boolean).map((it, i) => it.sep ? '<div class="sep"></div>'
    : `<div class="item ${it.danger ? 'danger' : ''} ${it.selected ? 'sel' : ''}" data-i="${i}">${it.icon || ''}<span>${it.html || esc(it.label)}</span></div>`).join('');
  const p = popover(anchor, html, opts);
  const list = items.filter(Boolean);
  p.onclick = (e) => { const d = e.target.closest('[data-i]'); if (!d) return; closePopover(); list[Number(d.dataset.i)].onClick?.(); };
  return p;
}

// Searchable user picker.
export function pickUser(anchor, { onPick, allowNone = false, filter = null, title = '' } = {}) {
  const wrap = el(`<div style="width:260px"><div style="padding:4px"><input class="input" placeholder="${esc(title || '사용자 검색')}"></div><div class="list"></div></div>`);
  const input = $('input', wrap); const list = $('.list', wrap);
  const render = () => {
    const q = input.value.toLowerCase();
    const users = [...store.users.values()].filter(u => u.active && (!filter || filter(u)) &&
      (u.display_name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q))).slice(0, 50);
    list.innerHTML = (allowNone ? `<div class="item" data-id="">${avatar(null, 'sm')} 미지정</div>` : '') +
      users.map(u => `<div class="item" data-id="${u.id}">${avatar(u, 'sm', true)} <span>${esc(u.display_name)}</span> <span class="faint small">@${esc(u.username)}</span></div>`).join('') ||
      '<div class="empty small">결과 없음</div>';
  };
  input.oninput = render; render();
  const p = popover(anchor, wrap);
  setTimeout(() => input.focus(), 10);
  list.onclick = (e) => { const d = e.target.closest('[data-id]'); if (!d) return; closePopover(); onPick(d.dataset.id ? Number(d.dataset.id) : null); };
  input.onkeydown = (e) => { if (e.key === 'Enter') { const f = $('[data-id]', list); f?.click(); } };
  return p;
}

export const EMOJIS = ['👍', '❤️', '😂', '🎉', '🙏', '👀', '🔥', '✅', '😄', '😮', '😢', '😡', '👏', '💯', '🚀', '🤔', '👌', '🙌', '💡', '⚠️', '❌', '⭐', '☕', '🐛'];
// Reaction picker grouped by kind; the first tab is "자주 쓰는" (recent picks first, then the defaults).
const EMOJI_GROUPS = [
  ['smile', '😀', '표정', '😀 😄 😁 😆 😂 🤣 😊 🙂 😉 😍 🥰 😘 😎 🤩 🥳 😏 🤔 🤨 😐 😶 🙄 😬 😮 😯 😲 😳 🥺 😢 😭 😤 😡 🤯 😱 😴 🤤 😷 🤗 🫡 🤫 🤭'],
  ['hand', '👍', '손짓', '👍 👎 👌 ✌️ 🤞 🤟 🤘 👏 🙌 🙏 🤝 👋 ✋ 🖐️ 👊 ✊ 💪 👆 👇 👉 👈 ☝️ 🫶 ✍️ 🙇'],
  ['heart', '❤️', '하트·기호', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 ✅ ☑️ ❌ ⭕ ❗ ❓ ⚠️ 🚫 ⭐ ✨ 🔥 💥 🎯 🆗 🆕 🔴 🟡 🟢'],
  ['work', '💼', '업무·사물', '💼 📌 📎 📝 📅 📊 📈 📉 💻 🖥️ ⌨️ 🔧 🔨 🛠️ ⚙️ 🔍 💡 🔒 🔑 📦 🚀 🐛 🧪 📣 🔔 ⏰ ⏳ ☕ 🍵'],
  ['party', '🎉', '축하', '🎉 🎊 🥳 🥂 🍾 🎁 🎈 🎂 🏆 🥇 🏅 👑 💐 🌟 🙌 👏'],
  ['nature', '🌿', '자연·음식', '🌞 🌙 🌈 ☁️ 🌧️ ❄️ 🌊 🌸 🌻 🌿 🍀 🐶 🐱 🐻 🐼 🦊 🐸 🍎 🍕 🍔 🍜 🍣 🍰 🍩 🍺 🍻'],
].map(([id, icon, label, list]) => ({ id, icon, label, list: list.split(' ') }));
const recentEmojis = () => { try { return JSON.parse(localStorage.getItem('th_recent_emoji') || '[]'); } catch { return []; } };
const frequentEmojis = () => [...new Set([...recentEmojis(), ...EMOJIS])].slice(0, 24);
let lastEmojiTab = 'frequent';
export function emojiPicker(anchor, onPick) {
  const tabs = [{ id: 'frequent', icon: '🕘', label: '자주 쓰는' }, ...EMOJI_GROUPS];
  const grid = (id) => (id === 'frequent' ? frequentEmojis() : EMOJI_GROUPS.find(g => g.id === id).list)
    .map(e => `<button type="button" data-e="${e}" title="${e}">${e}</button>`).join('');
  const p = popover(anchor, `<div class="emoji-picker">
    <div class="emoji-tabs" role="tablist">${tabs.map(t => `<button type="button" role="tab" data-tab="${t.id}" aria-selected="${t.id === lastEmojiTab}" title="${t.label}">${t.icon}</button>`).join('')}</div>
    <div class="emoji-label">${tabs.find(t => t.id === lastEmojiTab).label}</div>
    <div class="emoji-grid">${grid(lastEmojiTab)}</div></div>`, { className: 'emoji-pop' });
  const show = (id) => {
    lastEmojiTab = id;
    $$('[data-tab]', p).forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === id)));
    $('.emoji-label', p).textContent = tabs.find(t => t.id === id).label;
    const g = $('.emoji-grid', p);
    g.innerHTML = grid(id);
    if (!reduceMotion()) g.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: 'ease-out' });
  };
  p.onmousedown = (e) => { if (e.target.closest('[data-tab]')) e.preventDefault(); };
  p.onclick = (e) => {
    const t = e.target.closest('[data-tab]'); if (t) { show(t.dataset.tab); return; }
    const b = e.target.closest('[data-e]'); if (!b) return;
    try { localStorage.setItem('th_recent_emoji', JSON.stringify([b.dataset.e, ...recentEmojis().filter(x => x !== b.dataset.e)].slice(0, 16))); } catch {}
    closePopover(); onPick(b.dataset.e);
  };
}

// ---------------------------------------------------------------- custom dropdown
// Every <select class="input"> is progressively enhanced: the native select stays in the DOM (hidden) as the
// source of truth, so existing code that reads .value, listens for 'change' or uses FormData keeps working.
const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const indexDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');

export function enhanceSelect(sel) {
  if (sel._dd || sel.multiple) return;
  const btn = el('<button type="button" class="input dd-trigger" aria-haspopup="listbox" aria-expanded="false"><span class="dd-label"></span><span class="dd-chev"></span></button>');
  const label = btn.firstElementChild;
  btn.style.cssText = sel.style.cssText;
  sel.classList.add('dd-native');
  sel.after(btn);
  sel._dd = btn;

  const sync = () => {
    const o = sel.options[sel.selectedIndex];
    label.textContent = o?.textContent || '';
    label.style.cssText = o?.style.cssText || '';
    btn.title = o?.textContent || '';
    btn.disabled = sel.disabled;
  };
  // keep the trigger in sync when code assigns .value / .selectedIndex directly
  Object.defineProperty(sel, 'value', { configurable: true, get() { return valueDesc.get.call(this); }, set(v) { valueDesc.set.call(this, v); sync(); } });
  Object.defineProperty(sel, 'selectedIndex', { configurable: true, get() { return indexDesc.get.call(this); }, set(v) { indexDesc.set.call(this, v); sync(); } });
  new MutationObserver(sync).observe(sel, { attributes: true, attributeFilter: ['disabled'], childList: true, subtree: true, characterData: true });
  sel.addEventListener('change', sync);
  sync();

  let pop = null, active = -1;
  const opts = () => [...sel.options];
  const setActive = (i) => {
    const items = pop ? [...pop.querySelectorAll('.item')] : [];
    items.forEach((it, k) => it.classList.toggle('active', k === i));
    active = i; items[i]?.scrollIntoView({ block: 'nearest' });
  };
  const move = (dir) => {
    const list = opts(); if (!list.length) return;
    let i = active;
    for (let n = 0; n < list.length; n++) { i = (i + dir + list.length) % list.length; if (!list[i].disabled) break; }
    setActive(i);
  };
  const choose = (i) => {
    const o = opts()[i]; if (!o || o.disabled) return;
    closePopover(); btn.focus();
    if (o.value === sel.value && sel.selectedIndex === i) return;
    sel.selectedIndex = i;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const open = () => {
    if (sel.disabled) return;
    const html = opts().map((o, i) => `<div class="item ${i === sel.selectedIndex ? 'sel' : ''} ${o.disabled ? 'disabled' : ''}" role="option" data-i="${i}"><span style="${esc(o.style.cssText)}">${esc(o.textContent)}</span><span class="dd-check">✓</span></div>`).join('');
    pop = popover(btn, html || '<div class="empty small" style="padding:8px">항목 없음</div>', { className: 'dd-menu', minWidth: btn.offsetWidth });
    pop.setAttribute('role', 'listbox');
    pop._onClose = () => { pop = null; active = -1; btn.setAttribute('aria-expanded', 'false'); };
    btn.setAttribute('aria-expanded', 'true');
    setActive(sel.selectedIndex);
    pop.onmousedown = (e) => e.preventDefault(); // keep focus on the trigger
    pop.onclick = (e) => { const d = e.target.closest('[data-i]'); if (d) choose(Number(d.dataset.i)); };
    pop.onmousemove = (e) => { const d = e.target.closest('[data-i]'); if (d && Number(d.dataset.i) !== active) setActive(Number(d.dataset.i)); };
  };

  let wasOpen = false;
  btn.addEventListener('mousedown', () => { wasOpen = !!pop; }); // runs before the document handler closes it
  btn.addEventListener('click', () => { if (wasOpen) { wasOpen = false; return; } pop ? closePopover() : open(); });
  // clicking a wrapping <label> forwards a click to the (hidden) native select
  sel.addEventListener('click', (e) => { e.preventDefault(); btn.focus(); if (!pop) open(); });
  btn.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (!pop) {
      if (['ArrowDown', 'ArrowUp'].includes(e.key) || (e.altKey && e.key === 'ArrowDown')) { e.preventDefault(); open(); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Home') { e.preventDefault(); active = -1; move(1); }
    else if (e.key === 'End') { e.preventDefault(); active = 0; move(-1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); choose(active); }
    else if (e.key === 'Tab') closePopover();
  });
  btn.addEventListener('blur', () => setTimeout(() => { if (pop && document.activeElement !== btn) closePopover(); }, 0));
}

function enhanceAll(root) {
  if (root.nodeType !== 1) return;
  if (root.matches('select.input')) enhanceSelect(root);
  root.querySelectorAll('select.input').forEach(enhanceSelect);
}
enhanceAll(document.body);
new MutationObserver((muts) => { for (const m of muts) m.addedNodes.forEach(enhanceAll); })
  .observe(document.body, { childList: true, subtree: true });

// Stable "random" icon color per key (same key -> same color on every render).
const ICON_COLORS = ['#ef4444', '#f97316', '#f59e0b', '#84cc16', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899'];
export function iconColor(key) {
  let h = 2166136261;
  for (const ch of String(key)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return ICON_COLORS[(h >>> 0) % ICON_COLORS.length];
}
