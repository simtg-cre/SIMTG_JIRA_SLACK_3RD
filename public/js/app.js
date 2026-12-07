import { currentLang, setLang, langLabel, langFlag, LANGS } from './i18n.js'; // first: translates the UI when English is selected
import { api, setToken, getToken, setUnauthorizedHandler } from './api.js';
import { loadFavorites, isFav, starButton } from './favorites.js';
import { store } from './store.js';
import { applyFont, currentFont } from './fonts.js';
import { $, $$, esc, el, avatar, toast, toastError, modal, menu, popover, closePopover, md, ago, hydrateIssueChips, pageOut, pageIn, reduceMotion, animateTabs } from './ui.js';
import { renderLogin } from './views/login.js';
import { renderDashboard, renderMyIssues } from './views/dashboard.js';
import { renderProject, openCreateProject, renderProjects } from './views/project.js';
import { openIssue, openCreateIssue } from './views/issue.js';
import { renderChannel, openCreateChannel, renderBrowseChannels, openNewDM } from './views/chat.js';
import { renderSlackMine } from './views/slack-mine.js';
import { renderSlackReminders } from './views/slack-reminders.js';
import { renderPeople } from './views/profile.js';
import { openSearch, updateSearchTrigger } from './views/search.js';
import { openQuickCreate } from './views/quickcreate.js';
import { mountSearchTrigger } from './searchbar.js';
import { secTitleInner, secColor, SEC_CHEV } from './sidestyle.js';
import { renderSettings, currentTheme, applyTheme, themeLabel, themeSwatch, themeBase, THEMES } from './views/settings.js';
import { currentHash, parseHash, navigate, setQuery, getQuery, setNavigateHandler } from './router.js';
// Sidebar nav badges: round colored circle + white line glyph (SVG, crisp at any size).
const navBadge = (bg, d) => `<span class="ico nav-badge" style="--nb:${bg}"><svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg></span>`;
const NAV_BADGE = {
  home: navBadge('#e8590c', '<path d="M3.5 10.2 12 3.5l8.5 6.7V19a1.5 1.5 0 0 1-1.5 1.5h-4.2v-5.8H9.2v5.8H5A1.5 1.5 0 0 1 3.5 19z"/>'),
  search: navBadge('#1971c2', '<circle cx="10.8" cy="10.8" r="6.3"/><path d="M15.5 15.5 20.5 20.5"/>'),
  folder: navBadge('#e09f00', '<path d="M3 7.2A1.7 1.7 0 0 1 4.7 5.5h4.4l2.1 2.2h8.1A1.7 1.7 0 0 1 21 9.4v8.9a1.7 1.7 0 0 1-1.7 1.7H4.7A1.7 1.7 0 0 1 3 18.3z"/>'),
  alarm: navBadge('#e03131', '<circle cx="12" cy="13" r="7"/><path d="M12 9.5V13l2.5 2M5 3.5 2.5 6M19 3.5 21.5 6"/>'),
  at: navBadge('#7048e8', '<circle cx="12" cy="12" r="3.6"/><path d="M15.6 12v1.6a2.4 2.4 0 0 0 4.8 0V12a8.4 8.4 0 1 0-3.3 6.7"/>'),
  star: navBadge('#f08c00', '<path d="M12 3.6l2.5 5.2 5.7.7-4.2 3.9 1.1 5.6L12 16.3 6.9 19l1.1-5.6-4.2-3.9 5.7-.7z"/>'),
};


store.on('favorites', () => renderSidebar());
applyFont(currentFont()); // refresh saved font (head script already applied it before first paint)

let cleanup = null;
let ignoreRevoke = false;
export const setIgnoreRevoke = (v) => { ignoreRevoke = v; };

// ---------------------------------------------------------------- boot
async function boot() {
  try { store.site = await api.get('/auth/config'); } catch {}
  document.title = store.site.site_name;
  setUnauthorizedHandler(() => logout(true));
  if (getToken()) {
    try { const { user } = await api.get('/auth/me'); return await onLoggedIn(user); }
    catch { setToken(null); }
  }
  if (await autoLogin()) return;
  renderLogin(onLoggedIn);
}

// On this PC (localhost) the server signs in as the admin directly: no login screen.
async function autoLogin() {
  if (!store.site.auto_login) return false;
  try { const r = await api.post('/auth/local', {}); setToken(r.token); await onLoggedIn(r.user); return true; }
  catch { return false; }
}

export async function onLoggedIn(user) {
  store.me = user;
  await Promise.all([loadUsers(), loadChannels(), loadProjects(), loadMeta(), loadNotifications(), loadFavorites()]);
  renderShell();
  connectSocket();
  setNavigateHandler(({ silent }) => route({ silent }));
  window.addEventListener('popstate', onRouteEvent);
  window.addEventListener('hashchange', onRouteEvent);
  routedHash = renderedHash = renderedRoute = null;
  // First paint after a reload restores the page as-is: no slide/fade (e.g. an open thread panel would "re-open").
  document.documentElement.classList.add('booting');
  Promise.resolve(route()).finally(() => setTimeout(() => document.documentElement.classList.remove('booting'), 700));
}

export function logout(expired = false) {
  setToken(null);
  store.socket?.disconnect();
  store.me = null;
  window.removeEventListener('popstate', onRouteEvent);
  window.removeEventListener('hashchange', onRouteEvent);
  setNavigateHandler(null);
  closeIssueView();
  routedHash = renderedHash = renderedRoute = null;
  delete $('#content')?.dataset.rendered;
  cleanup?.(); cleanup = null;
  $$('.modal-backdrop').forEach(m => m.remove());
  location.hash = '';
  if (expired && store.site.auto_login) return void autoLogin().then(ok => ok || renderLogin(onLoggedIn));
  if (expired) toast('세션이 만료되었습니다. 다시 로그인하세요.', 'error');
  renderLogin(onLoggedIn);
}

export async function loadUsers() { const list = await api.get('/users'); store.users = new Map(list.map(u => [u.id, u])); }
export async function loadChannels() { const list = await api.get('/channels'); store.channels = new Map(list.map(c => [c.id, c])); }
export async function loadProjects() {
  const list = await api.get('/projects');
  store.projects = new Map(list.map(p => [p.id, p]));
  for (const id of store.projects.keys()) store.socket?.emit('project:subscribe', id);
}
async function loadMeta() { store.meta = await api.get('/meta'); }
async function loadNotifications() {
  const r = await api.get('/notifications');
  store.notifications = r.items; store.unreadNotifications = r.unread;
}

// ---------------------------------------------------------------- shell
function renderShell() {
  $('#root').innerHTML = `
  <div id="app">
    <aside class="sidebar">
      <a class="ws" href="#/" title="홈으로 이동"><div class="logo">${esc(store.site.site_name[0] || 'T')}</div><div class="name grow ellipsis">${esc(store.site.site_name)}</div></a>
      <button type="button" class="side-pin" id="side-pin" aria-pressed="true" title="사이드바 숨기기"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3" width="11" height="10" rx="2"/><path d="M6.5 3v10M11 6.5L9.5 8l1.5 1.5"/></svg></button>
      <div class="side-tabs seg-slide" id="side-tabs" role="tablist" aria-label="사이드바 탭"></div>
      <div class="scroll" id="side-scroll"></div>
      <div class="me">
        <button type="button" class="me-btn" id="me-menu" aria-haspopup="menu" aria-expanded="false" title="계정 메뉴">
          <span id="me-avatar"></span>
          <span class="me-text"><span class="who ellipsis" id="me-name"></span></span>
          <svg class="me-chev" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M5 6l3-3 3 3M5 10l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>
    </aside>
    <div class="side-edge" id="side-edge" aria-hidden="true"></div>
    <div class="main">
      <header class="topbar">
        <button class="btn ghost icon mobile-only" id="nav-toggle" aria-label="메뉴">☰</button>
        <span class="grow"></span>
        <button class="btn primary sm" id="quick-create">＋ 만들기</button>
        <button class="btn ghost icon bell" id="bell" aria-label="알림">🔔<span class="badge hidden" id="bell-badge"></span></button>
      </header>
      <div class="content" id="content"></div>
      <button type="button" class="to-top" id="to-top" title="맨 위로" aria-label="맨 위로" tabindex="-1"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg></button>
    </div>
  </div>`;
  // Back-to-top: appears at the bottom right once a page is scrolled down, glides back up on click.
  {
    const content = $('#content'), top = $('#to-top');
    const sync = () => { const on = content.scrollTop > 400; top.classList.toggle('show', on); top.tabIndex = on ? 0 : -1; };
    content.addEventListener('scroll', sync, { passive: true });
    new MutationObserver(() => requestAnimationFrame(sync)).observe(content, { childList: true });
    top.onclick = () => content.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
  }
  renderSidebar();
  renderMe();
  updateBell();
  mountSearchTrigger();
  $('#bell').onclick = openNotifications;
  setupSidebarPin();
  $('#me-menu').onmousedown = (e) => { e.currentTarget._wasOpen = e.currentTarget.classList.contains('open'); };
  $('#me-menu').onclick = (e) => openAccountMenu(e.currentTarget);
  $('#quick-create').onclick = () => openQuickCreate();
  $('.sidebar').addEventListener('click', (e) => { if (e.target.closest('a.nav-item, a.ws')) document.body.classList.remove('nav-open', 'side-peek'); });
}

// Pin / unpin + edge peek (Arc / Notion style). Unpinned: the sidebar leaves the layout and floats in
// when the pointer touches the left edge or the ☰ button; desktop only, remembered per browser.
function setupSidebarPin() {
  const body = document.body, sb = $('.sidebar'), edge = $('#side-edge'), pinBtn = $('#side-pin'), tg = $('#nav-toggle');
  let showT = 0, hideT = 0;
  const isMobile = () => matchMedia('(max-width: 900px)').matches;
  const unpinned = () => body.classList.contains('side-unpinned');
  const sync = () => {
    pinBtn.title = unpinned() ? '사이드바 고정' : '사이드바 숨기기';
    pinBtn.setAttribute('aria-pressed', String(!unpinned()));
  };
  const save = (v) => { try { localStorage.setItem('th_side_pinned', v ? '1' : '0'); } catch {} };
  const peek = () => { clearTimeout(hideT); clearTimeout(showT); showT = setTimeout(() => body.classList.add('side-peek'), 80); };
  const unpeek = () => {
    clearTimeout(showT); clearTimeout(hideT);
    hideT = setTimeout(() => { if (!document.querySelector('.account-menu:not(.leaving)')) body.classList.remove('side-peek'); }, 250);
  };
  const setPinned = (pin) => {
    clearTimeout(showT); clearTimeout(hideT);
    const w = sb.offsetWidth, peeking = body.classList.contains('side-peek');
    save(pin);
    if (!pin) {
      const done = () => {
        body.classList.add('side-unpinned', 'side-instant'); body.classList.remove('side-peek'); sync();
        void sb.offsetWidth; requestAnimationFrame(() => body.classList.remove('side-instant')); // switch to floating mode without a slide
      };
      if (reduceMotion() || isMobile()) return done();
      const a = sb.animate([{ marginLeft: '0px' }, { marginLeft: -w + 'px' }], { duration: 220, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
      a.finished.then(() => { done(); a.cancel(); }, done);
    } else {
      const from = sb.getBoundingClientRect(), fromCs = getComputedStyle(sb);
      const fromRadius = fromCs.borderRadius, fromShadow = fromCs.boxShadow;
      body.classList.remove('side-unpinned', 'side-peek'); sync();
      if (reduceMotion() || isMobile()) return;
      if (!peeking) { sb.animate([{ marginLeft: -w + 'px' }, { marginLeft: '0px' }], { duration: 440, easing: 'cubic-bezier(.34,1.3,.64,1)' }); return; }
      // Pinning from the floating (peek) card — the usual case, since the pin button lives in the sidebar:
      // the card settles into the full-height rail while the page slides over to make room.
      const to = sb.getBoundingClientRect(), ease = 'cubic-bezier(.2,.8,.2,1)', main = $('.main');
      sb.style.zIndex = '3';
      sb.animate([
        { transform: `translateY(${from.top - to.top}px) scaleY(${from.height / to.height})`, borderRadius: fromRadius, boxShadow: fromShadow === 'none' ? '0 0 0 rgba(0,0,0,0)' : fromShadow },
        { transform: 'none', borderRadius: '0px', boxShadow: '0 18px 48px -12px rgba(0,0,0,0)' },
      ], { duration: 320, easing: ease });
      sb.style.transformOrigin = 'top';
      main.animate([{ marginLeft: -w + 'px' }, { marginLeft: '0px' }], { duration: 360, easing: ease })
        .finished.catch(() => {}).then(() => { sb.style.zIndex = ''; sb.style.transformOrigin = ''; });
    }
  };
  let saved = '1'; try { saved = localStorage.getItem('th_side_pinned') ?? '1'; } catch {}
  body.classList.toggle('side-unpinned', saved === '0');
  sync();
  pinBtn.onclick = () => setPinned(unpinned());
  tg.onclick = () => { if (!isMobile() && unpinned()) setPinned(true); else body.classList.toggle('nav-open'); };
  tg.onmouseenter = () => { if (!isMobile() && unpinned()) peek(); };
  tg.onmouseleave = () => { if (unpinned()) unpeek(); };
  edge.onmouseenter = peek;
  edge.onmouseleave = () => clearTimeout(showT);
  sb.onmouseenter = () => clearTimeout(hideT);
  sb.onmouseleave = () => { if (unpinned()) unpeek(); };
  // While peeking, going home (workspace logo or the 홈 item) pins the sidebar back in place.
  // Registered before the generic sidebar click handler, so side-peek is still set here (no slide-in replay).
  sb.addEventListener('click', (e) => {
    if (!isMobile() && unpinned() && e.target.closest('a.ws, a.nav-item[href="#/"]')) setPinned(true);
  });
}

// Collapsible sidebar sections (accordion). Collapsed keys are remembered per browser.
const collapsedSecs = new Set((() => { try { return JSON.parse(localStorage.getItem('th_side_collapsed') || '[]'); } catch { return []; } })());
function sideSection(key, title, actions, items, badge = 0) {
  const open = !collapsedSecs.has(key);
  let i = 0;
  const staggered = items.replace(/<(a|div) class="nav-item/g, (_, tag) => `<${tag} style="--i:${Math.min(i++, 12)}" class="nav-item`);
  const count = (items.match(/class="nav-item(?![^"]*faint)/g) || []).length;
  return `<div class="section ${open ? 'open' : ''}" style="--sc:${secColor(key)}">
    <div class="section-title"><button type="button" class="sec-tg" data-sec="${key}" aria-expanded="${open}">${secTitleInner(key, title, count)}${badge ? `<span class="sec-badge">${badge}</span>` : ''}</button><span class="sec-acts">${actions}</span></div>
    <div class="sec-body"><div>${staggered}</div></div>
  </div>`;
}
function toggleSection(btn) {
  const k = btn.dataset.sec, open = btn.closest('.section').classList.toggle('open');
  btn.setAttribute('aria-expanded', String(open));
  if (open) collapsedSecs.delete(k); else collapsedSecs.add(k);
  try { localStorage.setItem('th_side_collapsed', JSON.stringify([...collapsedSecs])); } catch {}
}

// Account menu modeled on Claude's sidebar: the whole profile row is the trigger, and the menu opens
// upward at the sidebar's width with the account email on top, navigation in the middle, sign-out last.
const ICO = {
  settings: '<path d="M8 10a2 2 0 100-4 2 2 0 000 4z"/><path d="M13 8c0-.4 0-.7-.1-1l1.4-1.1-1.3-2.3-1.7.6a5 5 0 00-1.7-1L9.3 1.5H6.7l-.3 1.7a5 5 0 00-1.7 1l-1.7-.6L1.7 5.9 3.1 7a5 5 0 000 2l-1.4 1.1 1.3 2.3 1.7-.6a5 5 0 001.7 1l.3 1.7h2.6l.3-1.7a5 5 0 001.7-1l1.7.6 1.3-2.3L12.9 9c.1-.3.1-.6.1-1z"/>',
  user: '<circle cx="8" cy="5.5" r="2.75"/><path d="M2.75 14c.6-2.6 2.7-4 5.25-4s4.65 1.4 5.25 4"/>',
  globe: '<circle cx="8" cy="8" r="6.25"/><path d="M1.75 8h12.5M8 1.75c1.8 1.7 2.7 3.8 2.7 6.25S9.8 12.55 8 14.25C6.2 12.55 5.3 10.45 5.3 8S6.2 3.45 8 1.75z"/>',
  people: '<circle cx="6" cy="5.5" r="2.5"/><path d="M1.5 13.5c.5-2.2 2.2-3.5 4.5-3.5s4 1.3 4.5 3.5"/><path d="M10.5 3.2a2.5 2.5 0 010 4.6M12 10.3c1.3.5 2.2 1.6 2.5 3.2"/>',
  sun: '<circle cx="8" cy="8" r="2.75"/><path d="M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9"/>',
  moon: '<path d="M13.5 9.5A5.5 5.5 0 016.5 2.5a5.5 5.5 0 107 7z"/>',
  monitor: '<rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.25"/><path d="M5.5 13.75h5M8 11v2.75"/>',
  chev: '<path d="M6 4l4 4-4 4"/>',
  key: '<circle cx="5.5" cy="10.5" r="3"/><path d="M7.6 8.4L13.5 2.5M11.5 4.5l1.5 1.5M10 6l1.2 1.2"/>',
  logout: '<path d="M6 2.5H3.5a1 1 0 00-1 1v9a1 1 0 001 1H6M10.5 11l3-3-3-3M13.5 8H6"/>',
};
const ico = (k) => `<svg class="am-ico" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${ICO[k]}</svg>`;

function openAccountMenu(btn) {
  if (btn._wasOpen) { btn._wasOpen = false; return; } // second click on the row closes (mousedown already did)
  const me = store.me;
  const items = [
    ['settings', '설정', '#/settings'],
    ['user', '내 프로필', '#/settings/profile'],
  ].filter(Boolean);
  const THEME_ICO = { system: 'monitor' };
  const themeIco = (k) => THEME_ICO[k] || (themeBase(k) === 'dark' ? 'moon' : 'sun');
  const thumb = (k) => {
    const pane = (t) => { const s = themeSwatch(t); return `<span class="tp" style="--t-side:${s.side};--t-main:${s.main};--t-line:${s.line};--t-acc:${s.accent}"><span class="ts"></span><span class="tm"><i></i><i></i><i></i></span></span>`; };
    return `<span class="thumb">${k === 'system' ? pane('light') + `<span class="half">${pane('dark')}</span>` : pane(k)}</span>`;
  };
  // 시안 B: the theme row opens a small card beside the menu with a preview thumbnail per theme.
  const themeCard = () => `<div class="am-theme-card" role="dialog" aria-label="테마">
    <div class="am-tc-title">테마</div>
    <div class="am-tc-grid" role="radiogroup">${THEMES.map(([k, l]) => `<button type="button" role="radio" aria-checked="${currentTheme() === k}" class="${currentTheme() === k ? 'sel' : ''}" data-theme-k="${k}">${thumb(k)}<span class="lbl">${l}</span></button>`).join('')}</div>
</div>`;
  const themeRowInner = () => `${ico(themeIco(currentTheme()))}<span class="grow">테마</span><span class="am-val">${esc(themeLabel())}${ico('chev')}</span>`;
  const langRowInner = () => `${ico('globe')}<span class="grow">언어</span><span class="am-val" translate="no">${langFlag()}${esc(langLabel())}${ico('chev')}</span>`;
  const langCard = () => `<div class="am-theme-card am-lang-card" role="dialog" aria-label="언어">
    <div class="am-tc-title">언어</div>
    <div class="am-lang-list" role="radiogroup" translate="no">${LANGS.map(([k, l]) => `<button type="button" role="radio" aria-checked="${currentLang() === k}" class="${currentLang() === k ? 'sel' : ''}" data-lang-k="${k}">${langFlag(k)}<span class="grow">${esc(l)}</span><span class="am-lang-check">✓</span></button>`).join('')}</div>
</div>`;
  const html = `
    <div class="am-head ellipsis">${esc(me.email || '@' + me.username)}</div>
    ${items.map(([i, l, h]) => `<a class="item" href="${h}" data-go>${ico(i)}<span>${esc(l)}</span></a>`).join('')}
    <div class="item am-theme" data-theme-row role="button" tabindex="0" aria-haspopup="dialog" aria-expanded="false">${themeRowInner()}</div>
    <div class="item am-theme" data-lang-row role="button" tabindex="0" aria-haspopup="dialog" aria-expanded="false">${langRowInner()}</div>
    <div class="sep"></div>
    <div class="item" data-logout>${ico('logout')}<span>로그아웃</span></div>`;
  const sideW = btn.closest('.sidebar').getBoundingClientRect().width;
  const p = popover(btn, html, { className: 'account-menu', minWidth: sideW - 16 });
  p.style.width = (sideW - 16) + 'px';
  // popover() measured before width was fixed; re-anchor to sit just above the row, aligned with the sidebar inset.
  const r = btn.getBoundingClientRect();
  p.style.left = (btn.closest('.sidebar').getBoundingClientRect().left + 8) + 'px';
  p.style.top = Math.max(8, r.top - p.getBoundingClientRect().height - 6) + 'px';
  p.classList.add('up');
  btn.setAttribute('aria-expanded', 'true');
  btn.classList.add('open');
  p._onClose = () => { btn.setAttribute('aria-expanded', 'false'); btn.classList.remove('open'); };
  const row = $('[data-theme-row]', p);
  const langRow = $('[data-lang-row]', p);
  // One side card at a time (theme or language), placed beside the row that opened it.
  const toggleCard = (r, make, open) => {
    const cur = $('.am-theme-card', p), mine = !!cur && cur._row === r;
    if (open === undefined) open = !mine;
    cur?.remove();
    [row, langRow].forEach(x => { x.classList.remove('hot'); x.setAttribute('aria-expanded', 'false'); });
    if (!open) return;
    r.classList.add('hot'); r.setAttribute('aria-expanded', 'true');
    r.insertAdjacentHTML('afterend', make());
    const card = $('.am-theme-card', p); card._row = r;
    // sit to the right of the menu, bottom-aligned with the theme row; stack above the menu when there's no room
    const pr = p.getBoundingClientRect(), rr = r.getBoundingClientRect();
    card.style.left = 'calc(100% + 8px)';
    card.style.top = `${Math.max(8 - pr.top, rr.bottom - pr.top - card.offsetHeight + 6)}px`;
    if (pr.right + 8 + card.offsetWidth > innerWidth - 8) { card.style.left = '0'; card.style.top = `${-card.offsetHeight - 8}px`; card.classList.add('stacked'); }
    $('button.sel', card)?.focus({ preventScroll: true });
  };
  const toggleThemeCard = (open) => toggleCard(row, themeCard, open);
  const toggleLangCard = (open) => toggleCard(langRow, langCard, open);
  langRow.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); toggleLangCard(true); } });
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); toggleThemeCard(true); }
  });
  p.addEventListener('keydown', (e) => {
    const c = e.target.closest('.am-theme-card');
    if (e.key === 'ArrowLeft' && c) { const r = c._row; toggleCard(r, null, false); r.focus(); }
  });
  p.onclick = (e) => {
    const pick = e.target.closest('[data-theme-k]');
    if (pick) {
      applyTheme(pick.dataset.themeK);
      $$('[data-theme-k]', p).forEach(b => { const on = b === pick; b.classList.toggle('sel', on); b.setAttribute('aria-checked', String(on)); });
      row.innerHTML = themeRowInner();
      return;
    }
    const lk = e.target.closest('[data-lang-k]');
    if (lk) {
      setLang(lk.dataset.langK);
      $$('[data-lang-k]', p).forEach(b => { const on = b === lk; b.classList.toggle('sel', on); b.setAttribute('aria-checked', String(on)); });
      langRow.innerHTML = langRowInner();
      return;
    }
    if (e.target.closest('.am-theme-card')) return;
    if (e.target.closest('[data-theme-row]')) { toggleThemeCard(); return; }
    if (e.target.closest('[data-lang-row]')) { toggleLangCard(); return; }
    if (e.target.closest('[data-go]')) { closePopover(); document.body.classList.remove('nav-open'); return; } // href handles navigation
    if (e.target.closest('[data-logout]')) { closePopover(); logout(); }
  };
}

export function renderMe() {
  if (!$('#me-avatar')) return;
  $('#me-avatar').innerHTML = avatar({ ...store.me, online: true }, 'lg', true);
  $('#me-name').textContent = store.me.display_name;
}

// Sidebar tabs: Jira (projects / issues) and Slack (channels / DMs).
const SIDE_TAB_LOGO = {
  jira: `<svg class="side-tab-logo" viewBox="0 0 24 24" aria-hidden="true"><path fill="#2684FF" d="M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z"/></svg>`,
  slack: `<svg class="side-tab-logo" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#E01E5A" d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z"/>
    <path fill="#36C5F0" d="M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z"/>
    <path fill="#2EB67D" d="M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z"/>
    <path fill="#ECB22E" d="M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"/></svg>`,
};
// Opening a page that belongs to one side switches to that tab; otherwise the last chosen tab stays.
let sideTab = (() => { try { return localStorage.getItem('th_side_tab') === 'slack' ? 'slack' : 'jira'; } catch { return 'jira'; } })();
let sideTabHash = null, sideTabSwap = false;
const routeTab = (h) => /^#\/(channels?|slack)(\/|$)/.test(h) ? 'slack' : /^#\/(projects?|issues)(\/|$)/.test(h) ? 'jira' : null;
function setSideTab(t, animate = true) {
  if (t === sideTab) return;
  sideTab = t; sideTabSwap = animate;
  try { localStorage.setItem('th_side_tab', t); } catch {}
  renderSidebar();
}

export function renderSidebar() {
  const box = $('#side-scroll');
  if (!box) return;
  updateSearchTrigger(); // C: the search trigger names the current channel / project
  const h = parseHash().path;
  if (h !== sideTabHash) {
    sideTabHash = h;
    const rt = routeTab(h);
    if (rt && rt !== sideTab) { sideTab = rt; sideTabSwap = true; try { localStorage.setItem('th_side_tab', rt); } catch {} }
  }
  const act = (prefix, exact = false) => (exact ? h === prefix : h.startsWith(prefix)) ? 'active' : '';
  const chans = [...store.channels.values()].filter(c => c.type !== 'dm' && !c.archived && c.slack_scope !== 'mine').sort((a, b) => a.name.localeCompare(b.name));
  const projects = [...store.projects.values()].filter(p => !p.archived).sort((a, b) => a.name.localeCompare(b.name));
  const pjItem = (p) => `<a class="nav-item ${act(`#/project/${p.id}/`)}" href="#/project/${p.id}/board"><span class="ico">${p.visibility === 'private' ? '🔒' : '▣'}</span><span class="ellipsis">${esc(p.name)}</span><span class="faint small nav-key">${esc(p.key)}</span>${starButton('project', p.id, { inline: true })}</a>`;
  const chItem = (c) => {
    const label = store.channelLabel(c);
    const cur = store.currentChannelId === c.id;
    const unread = !cur && c.unread > 0;
    const badge = !cur && (c.type === 'dm' ? c.unread : c.mentions) > 0 ? `<span class="badge">${c.type === 'dm' ? c.unread : c.mentions}</span>` : '';
    const ico = c.type === 'dm'
      ? (c.members.length <= 2 ? avatar(c.members.find(x => x !== store.me.id) || store.me.id, 'sm', true) : `<span class="ico">👥</span>`)
      : `<span class="ico">${c.type === 'private' ? '🔒' : '#'}</span>`;
    return `<a class="nav-item ${act(`#/channel/${c.id}`) && (h === `#/channel/${c.id}` || h.startsWith(`#/channel/${c.id}/`)) ? 'active' : ''} ${unread ? 'unread' : ''}" href="#/channel/${c.id}">${ico}<span class="ellipsis">${esc(label)}</span>${badge}${starButton('channel', c.id, { inline: true })}</a>`;
  };
  // Favorites: a "즐겨찾기" row (round star badge) with the starred items of the current tab listed beneath it.
  const favItems = (sideTab === 'jira'
    ? store.favorites.projects.map(id => store.projects.get(id)).filter(p => p && !p.archived).map(pjItem)
    : store.favorites.channels.map(id => store.channels.get(id)).filter(c => c && !c.archived).map(chItem)
  ).join('');
  const slackUnread = [...store.channels.values()].reduce((a, c) => a + (store.currentChannelId === c.id ? 0 : c.type === 'dm' ? c.unread : c.mentions), 0);
  const tabs = $('#side-tabs');
  if (tabs) {
    tabs.innerHTML = [['jira', 'Jira', 0], ['slack', 'Slack', slackUnread]].map(([k, l, n]) =>
      `<button type="button" role="tab" data-side-tab="${k}" class="${sideTab === k ? 'on' : ''}" aria-selected="${sideTab === k}">${SIDE_TAB_LOGO[k]}${l}${n ? `<span class="side-tab-badge">${n > 99 ? '99+' : n}</span>` : ''}</button>`).join('');
    tabs.onclick = (e) => { const b = e.target.closest('[data-side-tab]'); if (b) setSideTab(b.dataset.sideTab); };
  }
  const favSection = favItems ? (() => {
      const open = !collapsedSecs.has('favorites');
      let i = 0;
      const rows = favItems.replace(/<(a|div) class="nav-item/g, (_, tag) => `<${tag} style="--i:${Math.min(i++, 12)}" class="nav-item`);
      return `<div class="section fav-sec ${open ? 'open' : ''}">
        <button type="button" class="nav-item fav-head" data-sec="favorites" aria-expanded="${open}">${NAV_BADGE.star}<span>즐겨찾기</span><span class="fav-cnt">${i}</span>${SEC_CHEV}</button>
        <div class="sec-body"><div><div class="side-favs" aria-label="즐겨찾기">${rows}</div></div></div></div>`;
    })() : '';
  const hasSlack = [...store.channels.values()].some(c => c.slack_scope && !c.archived);
  const body = sideTab === 'jira' ? `
    <a class="nav-item ${h === '#/' || h === '' ? 'active' : ''}" href="#/">${NAV_BADGE.home}홈</a>
    <a class="nav-item ${act('#/issues')}" href="#/issues">${NAV_BADGE.search}전체 검색</a>
    <a class="nav-item ${act('#/projects', true)}" href="#/projects">${NAV_BADGE.folder}모든 프로젝트</a>
    ${favSection}
    ${sideSection('projects', '프로젝트',
      store.can('project.create') ? '<button data-act="new-project" title="프로젝트 만들기">＋</button>' : '',
      projects.map(pjItem).join(''))}` : `
    ${hasSlack ? `<a class="nav-item ${act('#/slack/mine', true)}" href="#/slack/mine">${NAV_BADGE.at}나와 관련된 글</a><a class="nav-item ${act('#/slack/reminders', true)}" href="#/slack/reminders">${NAV_BADGE.alarm}알림 목록</a>` : ''}
    ${favSection}
    ${sideSection('channels', '채널',
      `${store.can('channel.create') ? '<button data-act="new-channel" title="채널 만들기">＋</button>' : ''}<button data-act="browse" title="채널 둘러보기">⋯</button>`,
      chans.map(chItem).join('') + '<a class="nav-item faint" href="#/channels"><span class="ico">＋</span><span class="small">채널 둘러보기</span></a>',
      chans.filter(c => store.currentChannelId !== c.id && c.unread > 0).length)}`;
  box.innerHTML = `<div class="side-pane${sideTabSwap && !reduceMotion() ? ' swap' : ''}">${body}</div>`;
  if (sideTabSwap) box.scrollTop = 0;
  sideTabSwap = false;
  box.onclick = (e) => {
    const sec = e.target.closest('[data-sec]'); if (sec) { toggleSection(sec); return; }
    const b = e.target.closest('[data-act]'); if (!b) return;
    e.preventDefault();
    ({ 'new-project': openCreateProject, 'new-channel': openCreateChannel, browse: () => go('#/channels'), 'new-dm': openNewDM })[b.dataset.act]?.();
  };
  const totalUnread = [...store.channels.values()].reduce((a, c) => a + (c.type === 'dm' ? c.unread : c.mentions), 0) + store.unreadNotifications;
  document.title = (totalUnread ? `(${totalUnread}) ` : '') + store.site.site_name;
}

// ---------------------------------------------------------------- notifications
function updateBell() {
  const b = $('#bell-badge'); if (!b) return;
  b.textContent = store.unreadNotifications > 99 ? '99+' : store.unreadNotifications;
  b.classList.toggle('hidden', !store.unreadNotifications);
}

function openNotifications() {
  const ICON = { mention: '💬', assign: '👤', comment: '🗨️', issue: '🧩', dm: '✉️', thread: '🧵', channel: '#', project: '📁' };
  const m = modal({
    title: '알림', size: 'mid',
    headExtra: `<button class="btn sm" data-readall>모두 읽음</button><button class="btn sm ghost" data-clear>읽은 알림 삭제</button>`,
    body: `<div class="col" style="gap:0">${store.notifications.map(n => `
      <a class="row" href="${esc(n.link || '#/')}" data-nid="${n.id}" style="padding:10px 8px;border-bottom:1px solid var(--border);color:inherit;align-items:flex-start;${n.read ? 'opacity:.6' : ''}">
        <span style="font-size:18px">${ICON[n.type] || '🔔'}</span>
        <div class="grow"><div style="font-weight:${n.read ? 400 : 700}">${esc(n.title)}</div>${n.body ? `<div class="muted small md ellipsis">${esc(n.body.slice(0, 140))}</div>` : ''}<div class="faint small">${ago(n.created_at)}</div></div>
        ${n.read ? '' : '<span class="badge" style="background:var(--accent);min-width:8px;height:8px;padding:0"></span>'}
      </a>`).join('') || '<div class="empty">새 알림이 없습니다.</div>'}</div>`,
  });
  m.body.onclick = (e) => {
    const a = e.target.closest('[data-nid]'); if (!a) return;
    api.post('/notifications/read', { ids: [Number(a.dataset.nid)] }).catch(() => {});
    const n = store.notifications.find(x => x.id === Number(a.dataset.nid));
    if (n && !n.read) { n.read = 1; store.unreadNotifications = Math.max(0, store.unreadNotifications - 1); updateBell(); }
    m.close();
  };
  $('[data-readall]', m.el).onclick = async () => {
    await api.post('/notifications/read', {}); store.notifications.forEach(n => n.read = 1); store.unreadNotifications = 0; updateBell(); m.close();
  };
  $('[data-clear]', m.el).onclick = async () => {
    await api.del('/notifications'); store.notifications = store.notifications.filter(n => !n.read); m.close(); openNotifications();
  };
}

// ---------------------------------------------------------------- socket
function connectSocket() {
  const s = io({ auth: { token: getToken() }, transports: ['websocket', 'polling'] });
  store.socket = s;
  s.on('connect_error', (err) => { if (err.message === 'unauthorized') logout(true); });
  // Subscribe to live issue events of every project we can see (small/medium teams).
  s.on('connect', () => { for (const id of store.projects.keys()) s.emit('project:subscribe', id); store.emit('socket:connect'); });
  s.on('session:revoked', () => { if (!ignoreRevoke) logout(true); });
  s.on('me:updated', (me) => {
    const roleChanged = me.role !== store.me.role;
    store.me = { ...store.me, ...me };
    renderMe(); renderSidebar();
    toast(roleChanged ? `역할이 변경되었습니다: ${me.role}` : '권한 정보가 업데이트되었습니다.', 'ok');
    store.emit('perms:changed');
  });
  s.on('notification', (n) => {
    store.notifications.unshift(n); store.unreadNotifications++; updateBell();
    const sameChannel = n.link && location.hash.startsWith(n.link.split('/').slice(0, 3).join('/')) && document.hasFocus() && n.type !== 'assign';
    if (!sameChannel) {
      toast(n.body || '', '', () => go(n.link), n.title);
      if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
        const dn = new Notification(n.title, { body: n.body || '', tag: `th-${n.id}` });
        dn.onclick = () => { window.focus(); go(n.link); };
      }
    }
    renderSidebar();
  });
  s.on('presence', ({ user_id, online }) => {
    const u = store.users.get(user_id); if (u) u.online = online;
    store.emit('presence', { user_id, online });
    renderSidebar();
  });
  s.on('channel:joined', (ch) => { store.channels.set(ch.id, ch); renderSidebar(); });
  s.on('channel:removed', ({ id }) => {
    store.channels.delete(id); renderSidebar();
    if (store.currentChannelId === id) { toast('채널에 더 이상 접근할 수 없습니다.', 'error'); go('#/'); }
  });
  s.on('channel:updated', async ({ id }) => {
    try { const ch = await api.get(`/channels/${id}`); if (store.channels.has(id) || ch.is_member) store.channels.set(id, ch); renderSidebar(); store.emit('channel:updated', ch); } catch {}
  });
  s.on('channel:activity', ({ channel_id, thread }) => {
    const ch = store.channels.get(channel_id);
    if (!ch || thread || store.currentChannelId === channel_id) return;
    ch.unread++; renderSidebar();
  });
  for (const ev of ['message:new', 'message:updated', 'typing', 'issue:updated', 'issue:created', 'issue:deleted', 'issue:comment', 'issue:reaction', 'issues:refresh', 'project:updated']) {
    s.on(ev, (d) => store.emit(ev, d));
  }
  s.on('message:new', (m) => {
    const ch = store.channels.get(m.channel_id);
    if (ch && !m.parent_id) { ch.last_message_at = m.created_at; if (ch.type === 'dm') renderSidebar(); }
  });
  if ('Notification' in window && Notification.permission === 'default') {
    setTimeout(() => Notification.requestPermission().catch(() => {}), 4000);
  }
}

// ---------------------------------------------------------------- router
// Every page has its own URL (#/path?query). Navigation pushes history entries, and
// popstate/hashchange re-renders from the URL, so browser back/forward always works.
export function go(hash) { if (currentHash() === hash) route({ force: true }); else location.hash = hash; }
export { navigate, setQuery, getQuery };

const routes = [
  [/^#?\/?$/, () => renderDashboard],
  [/^#\/issues$/, () => renderMyIssues],
  [/^#\/projects$/, () => renderProjects],
  [/^#\/project\/(\d+)(?:\/(\w+))?$/, () => renderProject],
  [/^#\/channel\/(\d+)(?:\/(\d+))?$/, () => renderChannel],
  [/^#\/channels$/, () => renderBrowseChannels],
  [/^#\/slack\/mine$/, () => renderSlackMine],
  [/^#\/slack\/reminders$/, () => renderSlackReminders],
  [/^#\/profile$/, () => (root) => renderSettings(root, 'profile')], // old link → #/settings/profile
  [/^#\/settings(?:\/(\w+))?$/, () => renderSettings],
  [/^#\/(?:members|people)$/, () => renderPeople],
];
const ISSUE_RE = /^#\/issue\/([A-Za-z0-9]+-\d+)$/;

let lastBaseHash = '#/';   // last non-issue page (rendered behind the issue modal)
let renderedHash = null;   // hash currently rendered in #content
let renderedRoute = null;  // route regex currently rendered
let routedHash = null;     // last hash the router handled
let issueView = null;      // { key, handle, depth, hasBase }
let suppressIssueClose = false;
let routeSeq = 0;

function onRouteEvent() { route(); }

async function route({ force = false, silent = false } = {}) {
  const hash = currentHash();
  if (!force && hash === routedHash) return;
  routedHash = hash;
  const { path, query } = parseHash(hash);

  const im = path.match(ISSUE_RE);
  if (im) return routeIssue(im[1].toUpperCase(), query, hash);

  closeIssueView();
  lastBaseHash = hash;
  if (silent) { renderedHash = hash; renderSidebar(); return; }
  if (!force && hash === renderedHash) return;
  await renderRoute(hash, { force });
}

// Issue detail is a modal over the previous page, but still a real URL/history entry.
async function routeIssue(key, query, hash) {
  const tab = query.get('tab') === 'activity' ? 'activity' : 'comments';
  // Stamp the history entry with how many issue entries sit on top of the base page,
  // so closing the modal can return to exactly that page with history.go(-depth).
  let st = history.state;
  if (!st || st.issueDepth == null) {
    const prev = issueView;
    st = { issueDepth: (prev?.depth || 0) + 1, hasBase: prev ? prev.hasBase : renderedHash != null };
    history.replaceState(st, '', hash);
  }
  if (!$('#content').dataset.rendered) await renderRoute(lastBaseHash);

  if (issueView && issueView.key === key && issueView.handle) {
    Object.assign(issueView, { depth: st.issueDepth, hasBase: st.hasBase });
    issueView.handle.setTab(tab);
    return;
  }
  closeIssueView();
  const view = { key, handle: null, depth: st.issueDepth, hasBase: st.hasBase };
  issueView = view;
  const handle = await openIssue(key, {
    tab,
    onTab: (t) => setQuery({ tab: t === 'comments' ? '' : t }, { silent: false }),
    onClose: () => {
      if (suppressIssueClose) return;
      // Defer: a link inside the modal may be navigating right now.
      setTimeout(() => {
        if (issueView === view) issueView = null;
        if (!ISSUE_RE.test(parseHash().path)) return;
        if (view.hasBase && history.length > view.depth) history.go(-view.depth);
        else { history.replaceState(null, '', lastBaseHash); routedHash = lastBaseHash; route({ force: lastBaseHash !== renderedHash }); }
      }, 0);
    },
  });
  if (issueView === view) view.handle = handle;
  else if (handle) { suppressIssueClose = true; handle.close(); suppressIssueClose = false; }
}

function closeIssueView() {
  if (!issueView) return;
  const v = issueView; issueView = null;
  suppressIssueClose = true;
  try { v.handle?.close(); } finally { suppressIssueClose = false; }
}

async function renderRoute(hash, { force = false } = {}) {
  const { path, query } = parseHash(hash);
  const content = $('#content');
  for (const [re, get] of routes) {
    const m = path.match(re);
    if (!m) continue;
    // Same page, different params (thread, filters…): let the view update itself in place.
    if (!force && renderedRoute === re && typeof cleanup?.update === 'function') {
      try {
        if (await cleanup.update(m.slice(1), query) !== false) { renderedHash = hash; renderSidebar(); animateTabs(content); return; }
      } catch {}
    }
    cleanup?.(); cleanup = null;
    store.currentChannelId = null;
    content.dataset.rendered = '1';
    renderedHash = hash; renderedRoute = re;
    const my = ++routeSeq;
    renderSidebar();
    await pageOut(content);                 // fade the old page out before swapping
    if (my !== routeSeq) return;            // a newer navigation took over
    content.getAnimations().forEach(a => a.cancel());
    // Stay invisible while the new page loads (no flash of a placeholder between fade-out and fade-in);
    // the loading text only shows up when loading actually takes a while.
    content.style.opacity = '0';
    content.innerHTML = '<div class="empty">불러오는 중…</div>';
    const slow = setTimeout(() => { if (my === routeSeq) content.style.opacity = ''; }, 400);
    let c = null;
    try { c = await get()(content, ...m.slice(1)); }
    catch (e) { if (my === routeSeq) content.innerHTML = `<div class="page"><div class="card"><div class="empty">⚠️ ${esc(e.message)}</div></div></div>`; }
    clearTimeout(slow);
    if (my === routeSeq) content.style.opacity = '';
    if (my !== routeSeq) { c?.(); return; } // a newer navigation took over
    cleanup = c;
    renderSidebar();
    hydrateIssueChips(content);
    animateTabs(content); // tab marker slides from the previous tab (remembered across re-renders)
    pageIn(content);
    return;
  }
  cleanup?.(); cleanup = null;
  store.currentChannelId = null;
  content.dataset.rendered = '1';
  renderedHash = hash; renderedRoute = null;
  content.innerHTML = '<div class="page"><div class="empty">페이지를 찾을 수 없습니다.</div></div>';
  pageIn(content);
}

// ---------------------------------------------------------------- global shortcuts
// The page's own search/filter text box: explicit [data-page-search] first, then the usual search inputs.
const PAGE_SEARCH = '[data-page-search], input[type="search"], input[data-q], input[data-f="q"]';
function pageSearchInput() {
  const content = $('#content'); if (!content) return null;
  return [...content.querySelectorAll(PAGE_SEARCH)].find(i => !i.disabled && i.offsetParent !== null) || null;
}
// show the shortcut inside page search boxes as a small "/" key that hides while typing
new MutationObserver(() => {
  const content = $('#content'); if (!content) return;
  for (const i of content.querySelectorAll(PAGE_SEARCH)) {
    if (i._slash || i.closest('.sb, .modal')) continue;
    i._slash = true;
    const k = document.createElement('kbd'); k.className = 'slash-key'; k.textContent = '/'; k.setAttribute('aria-hidden', 'true');
    // the wrapper takes over the input's own sizing so the layout around it doesn't move
    const wrap = document.createElement('span'); wrap.className = 'slash-wrap';
    const parentW = i.parentElement.clientWidth, block = getComputedStyle(i).display === 'block' || (parentW && i.offsetWidth >= parentW - 2);
    if (block) wrap.classList.add('block');
    if (i.style.width) { wrap.style.width = i.style.width; wrap.style.flex = 'none'; i.style.width = '100%'; }
    if (i.style.maxWidth) { wrap.style.maxWidth = i.style.maxWidth; i.style.maxWidth = ''; }
    for (const m of ['margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight']) if (i.style[m]) { wrap.style[m] = i.style[m]; i.style[m] = ''; }
    i.replaceWith(wrap); wrap.append(i, k);
    if (!i.getAttribute('aria-keyshortcuts')) i.setAttribute('aria-keyshortcuts', '/');
  }
}).observe(document.getElementById('root') || document.body, { childList: true, subtree: true });
document.addEventListener('keydown', (e) => {
  if (!store.me) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); }
  // "/" jumps into the page's own search box (members, board, issue search, admin…) when the page has one,
  // otherwise opens the global search. Ignored while typing somewhere or when a dialog is open.
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing
    && !e.target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') && !$('.modal-backdrop')) {
    e.preventDefault();
    const box = pageSearchInput();
    if (box) { box.focus(); box.select?.(); box.closest('label, .search, .pp-search')?.classList.add('slash-hit'); setTimeout(() => box.closest('.slash-hit')?.classList.remove('slash-hit'), 500); }
    else openSearch();
  }
});
document.addEventListener('click', (e) => {
  const m = e.target.closest('.mention[data-user]');
  if (m) import('./views/profile.js').then(v => v.openUserCard(Number(m.dataset.user), m));
});

export { md };
boot();
