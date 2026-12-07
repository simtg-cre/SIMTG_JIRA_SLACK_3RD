// Personal settings page (#/settings/<section>). Display settings apply to this browser only.
import { $, esc, toast, swapIn, animateTabs, iconColor } from '../ui.js';
import { LANGS, currentLang, setLang, langFlag } from '../i18n.js';
import { FONTS, currentFont, applyFont, loadAllFonts } from '../fonts.js';
import { SEARCH_STYLES, currentSearchStyle, setSearchStyle, searchTriggerInner } from '../searchbar.js';
import { SIDE_STYLES, currentSideStyle, setSideStyle, secTitleInner, secColor } from '../sidestyle.js';
import { profilePanel } from './profile.js';
import { slackPanel } from './slack-settings.js';
import { jiraPanel } from './jira-settings.js';
import { crePanel } from './cre-settings.js';
import { store } from '../store.js';
import { parseHash, navigate } from '../router.js';

// Theme preference. Each entry: [id, label, base scheme, thumbnail colors {side, main, line, accent}].
// html[data-theme] always holds the base scheme (light|dark) so every dark-mode rule keeps working;
// named palettes add html[data-palette=<id>], whose token overrides live in app.css ("theme palettes").
// "system" follows the OS setting and tracks its changes live.
export const THEMES = [
  ['dark', '블랙', 'dark', { side: '#000000', main: '#141414', line: '#383838', accent: '#ffffff' }],
  ['light', '화이트', 'light', { side: '#ffffff', main: '#f5f5f5', line: '#d4d4d4', accent: '#111111' }],
  ['system', '시스템', 'system', null],
  ['ocean', '오션', 'light', { side: '#0f2342', main: '#eef3f9', line: '#c5d3e6', accent: '#1f63c6' }],
  ['lavender', '라벤더', 'light', { side: '#2a1f45', main: '#f3f1f9', line: '#d6cfe9', accent: '#6d4fc2' }],
  ['rose', '로즈', 'light', { side: '#3d1a28', main: '#f9f0f2', line: '#ebcdd6', accent: '#c13c66' }],
  ['sand', '샌드', 'light', { side: '#34281b', main: '#f5f0e6', line: '#e0d4bf', accent: '#a45f1c' }],
  ['slate', '슬레이트', 'light', { side: '#1e242c', main: '#f1f3f5', line: '#d3d8de', accent: '#3d5a80' }],
  ['midnight', '미드나잇', 'dark', { side: '#070b16', main: '#111827', line: '#2a3654', accent: '#6c9bff' }],
  ['graphite', '그래파이트', 'dark', { side: '#0d0d0f', main: '#1a1a1d', line: '#3a3a40', accent: '#a7b4c4' }],
  ['grape', '그레이프', 'dark', { side: '#120a1c', main: '#1d1429', line: '#3d2d52', accent: '#b98af2' }],
  ['ember', '엠버', 'dark', { side: '#140c07', main: '#1f1611', line: '#46342a', accent: '#f08a4b' }],
  ['contrast', '고대비', 'dark', { side: '#000000', main: '#000000', line: '#5c5c5c', accent: '#ffd400' }],
];
const darkMq = matchMedia('(prefers-color-scheme: dark)');
const byId = (pref) => THEMES.find(([k]) => k === pref);
const scheme = (pref) => { const b = byId(pref)?.[2] || 'light'; return b === 'system' ? (darkMq.matches ? 'dark' : 'light') : b; };
export const themeSwatch = (pref) => byId(pref)?.[3] || null;
export const themeBase = (pref) => byId(pref)?.[2] || 'light';
export function currentTheme() {
  try { const t = localStorage.getItem('th_theme'); if (byId(t)) return t; } catch {}
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}
export const themeLabel = (pref = currentTheme()) => byId(pref)?.[1] || pref;
export function applyTheme(pref) {
  if (!byId(pref)) pref = 'dark';
  const root = document.documentElement;
  root.dataset.theme = scheme(pref);
  if (['light', 'dark', 'system'].includes(pref)) delete root.dataset.palette; else root.dataset.palette = pref;
  try { localStorage.setItem('th_theme', pref); localStorage.setItem('th_theme_base', themeBase(pref)); } catch {}
}
darkMq.addEventListener?.('change', () => { if (currentTheme() === 'system') document.documentElement.dataset.theme = scheme('system'); });

// Every setting is its own tab with its own URL (#/settings/<id>), grouped in the left nav.
const GROUPS = [
  ['계정', [['profile', '프로필', profilePanel]]],
  ['화면', [['theme', '테마', themePanel], ['language', '언어', languagePanel], ['font', '글꼴', fontPanel], ['search', '검색창', searchPanel], ['sidebar', '사이드바', sidebarPanel]]],
  ['연동', [['jira', 'Jira 프로젝트', jiraPanel, 'settings.manage'], ['slack', 'Slack 채널', slackPanel, 'settings.manage'],['cre', 'CRE 엔지니어', crePanel]]],
];
// Tabs with a 4th entry need that permission; the rest are personal settings everyone has.
const visibleGroups = () => GROUPS.map(([g, items]) => [g, items.filter(it => !it[3] || store.can(it[3]))]).filter(([, items]) => items.length);
const NAV_ICON = {
  profile: '<circle cx="8" cy="5.5" r="2.75"/><path d="M2.75 14c.6-2.6 2.7-4 5.25-4s4.65 1.4 5.25 4"/>',
  theme: '<circle cx="8" cy="8" r="5.75"/><path d="M8 2.25v11.5A5.75 5.75 0 008 2.25z" fill="currentColor" stroke="none"/>',
  language: '<circle cx="8" cy="8" r="5.75"/><path d="M2.25 8h11.5M8 2.25c1.7 1.6 2.5 3.5 2.5 5.75S9.7 12.15 8 13.75C6.3 12.15 5.5 10.25 5.5 8S6.3 3.85 8 2.25z"/>',
  font: '<path d="M2.5 13l3.25-9h.5L9.5 13M3.7 10h4.6"/><path d="M13.5 13V9.75a1.75 1.75 0 00-3.4-.6M13.5 11.25c-2.6-.4-3.5.4-3.5 1.05 0 .5.4.95 1.15.95 1.2 0 2.35-.8 2.35-2"/>',
  search: '<circle cx="7" cy="7" r="4.4"/><path d="M10.4 10.4l3.2 3.2"/>',
  sidebar: '<rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.75"/><path d="M6.25 2.75v10.5M3.9 5.5h.9M3.9 7.75h.9"/>',
  cre: '<circle cx="6" cy="5.25" r="2.25"/><path d="M2 13c.5-2.3 2.1-3.5 4-3.5s3.5 1.2 4 3.5M10.5 8.25l1.5 1.5 2.5-3"/>',
  jira: '<path d="M8 2.25l5.75 5.75L8 13.75 2.25 8z"/><path d="M8 5.5L10.5 8 8 10.5 5.5 8z"/>',
  slack: '<path d="M6.5 2.5v4M9.5 9.5v4M2.5 9.5h4M9.5 6.5h4"/><circle cx="9.5" cy="3.75" r="1.25"/><circle cx="12.25" cy="9.5" r="1.25"/><circle cx="6.5" cy="12.25" r="1.25"/><circle cx="3.75" cy="6.5" r="1.25"/>',
};
const navIcon = (k) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${NAV_ICON[k] || ''}</svg>`;
const sectionsOf = (groups) => groups.flatMap(([g, items]) => items.map(([id, label, render]) => ({ id, label, render, group: g })));
const ALIASES = { display: 'theme' }; // older links
const DISPLAY_NOTE = '';

export async function renderSettings(root, section) {
  const GROUPS = visibleGroups(), SECTIONS = sectionsOf(GROUPS);
  let id = ALIASES[section] || section;
  if (!SECTIONS.some(s => s.id === id)) id = SECTIONS[0].id;
  if (parseHash().path !== `#/settings/${id}`) navigate(`#/settings/${id}`, { replace: true, silent: true }); // canonical URL
  root.innerHTML = `<div class="page set-page">
    <div class="page-head"><h1 class="grow">설정</h1></div>
    <div class="set-layout">
      <nav class="set-nav" aria-label="설정 항목">${GROUPS.map(([g, items]) => `<div class="set-group"><div class="set-gt">${g}</div>${items.map(([k, l]) => `<a class="set-link" href="#/settings/${k}" data-set="${k}"><span class="set-ico" style="--ic:${iconColor(k)}">${navIcon(k)}</span><span class="set-lbl">${l}</span></a>`).join('')}</div>`).join('')}</nav>
      <section class="set-panel" data-section></section>
    </div></div>`;
  const panel = $('[data-section]', root);
  let cur = null;
  const show = (sid) => {
    const dir = cur ? Math.sign(SECTIONS.findIndex(s => s.id === sid) - SECTIONS.findIndex(s => s.id === cur)) : 0;
    root.querySelectorAll('[data-set]').forEach(a => { const on = a.dataset.set === sid; a.classList.toggle('active', on); on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'); });
    panel.onclick = null; panel.innerHTML = '';
    SECTIONS.find(s => s.id === sid).render(panel);
    if (cur && cur !== sid) { swapIn(panel, dir); animateTabs($('.set-nav', root)); }
    cur = sid;
    root.querySelector('.set-nav a.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  show(id);
  const cleanup = () => {};
  // switching tabs swaps only the panel (the URL still changes, so back/forward walks the tabs)
  cleanup.update = ([sec]) => { const sid = ALIASES[sec] || sec; if (!SECTIONS.some(s => s.id === sid)) return false; show(sid); return true; };
  return cleanup;
}

const themeThumb = (k) => {
  const pane = (t) => { const s = themeSwatch(t); return `<span class="tp" style="--t-side:${s.side};--t-main:${s.main};--t-line:${s.line};--t-acc:${s.accent}"><span class="ts"></span><span class="tm"><i></i><i></i><i></i></span></span>`; };
  return `<span class="thumb">${k === 'system' ? pane('light') + `<span class="half">${pane('dark')}</span>` : pane(k)}</span>`;
};

function themePanel(box) {
  const group = (title, filter) => `<div class="set-sub">${title}</div><div class="am-tc-grid set-theme-grid" role="radiogroup" aria-label="${title}">${THEMES.filter(filter).map(([k, l]) =>
    `<button type="button" role="radio" aria-checked="${currentTheme() === k}" class="${currentTheme() === k ? 'sel' : ''}" data-theme-k="${k}">${themeThumb(k)}<span class="lbl">${l}</span></button>`).join('')}</div>`;
  box.innerHTML = `<div class="card"><div class="card-head"><h3>테마</h3></div><div class="card-body">
    ${group('기본', ([k]) => ['light', 'dark', 'system'].includes(k))}
    ${group('밝은 테마', ([k, , b]) => b === 'light' && k !== 'light')}
    ${group('어두운 테마', ([k, , b]) => b === 'dark' && k !== 'dark')}

  </div></div>`;
  box.onclick = (e) => {
    const b = e.target.closest('[data-theme-k]'); if (!b) return;
    applyTheme(b.dataset.themeK);
    box.querySelectorAll('[data-theme-k]').forEach(x => { const on = x === b; x.classList.toggle('sel', on); x.setAttribute('aria-checked', String(on)); });
  };
}

function languagePanel(box) {
  box.innerHTML = `<div class="card"><div class="card-head"><h3>언어</h3></div><div class="card-body">
    <div class="set-list" role="radiogroup" aria-label="언어" translate="no">${LANGS.map(([k, l]) => `<button type="button" role="radio" class="set-opt ${k === currentLang() ? 'sel' : ''}" aria-checked="${k === currentLang()}" data-lang="${k}"><span class="set-flag">${langFlag(k)}</span><b>${l}</b><span class="set-check">✓</span></button>`).join('')}</div>
    ${DISPLAY_NOTE}</div></div>`;
  box.onclick = (e) => {
    const b = e.target.closest('[data-lang]'); if (!b) return;
    setLang(b.dataset.lang);
    box.querySelectorAll('[data-lang]').forEach(x => { const on = x === b; x.classList.toggle('sel', on); x.setAttribute('aria-checked', String(on)); });
  };
}

function fontPanel(box) {
  // one dropdown to pick + one preview of the chosen font (not the whole list laid out)
  box.innerHTML = `<div class="card"><div class="card-head"><h3>글꼴</h3></div><div class="card-body col" style="gap:14px">
    <label class="field">글꼴 선택<select class="input" id="font-sel" data-font-sel>${FONTS.map(f => `<option value="${f.id}" style="font-family:${esc(f.stack)}" ${f.id === currentFont() ? 'selected' : ''}>${esc(f.label)}${f.note ? ` / ${esc(f.note)}` : ''}</option>`).join('')}</select></label>
    <div class="font-preview" data-font-preview aria-live="polite"></div>
    ${DISPLAY_NOTE}</div></div>`;
  loadAllFonts(); // so each dropdown option shows in its own face
  // Picking a font only restyles this preview; the app font changes after the user confirms with 적용.
  const preview = $('[data-font-preview]', box), sel = $('[data-font-sel]', box);
  const draw = (id) => {
    const f = FONTS.find(x => x.id === id) || FONTS[0];
    const pending = f.id !== currentFont();
    preview.classList.toggle('pending', pending);
    preview.innerHTML = `<div class="fp-head"><b>${esc(f.label)}</b>${f.note ? `<span class="fp-note">${esc(f.note)}</span>` : ''}<span class="fp-on ${pending ? 'pv' : ''}">${pending ? '미리보기' : '적용 중'}</span></div>
      <div class="fp-body" style="font-family:${esc(f.stack)}">
        <div class="fp-title">스프린트 2 회고 정리</div>
        <p>DEMO-4 이슈를 검토 중으로 옮겼습니다. 보드에서 카드를 끌어 놓으면 상태가 바로 바뀝니다.</p>
        <div class="fp-meta">가나다라마바사 / ABCDEFG abcdefg / 0123456789</div>
      </div>
      ${pending ? `<div class="fp-confirm"><span>이 글꼴을 적용할까요?</span><button type="button" class="btn sm" data-fp-cancel>취소</button><button type="button" class="btn primary sm" data-fp-apply>적용</button></div>` : ''}`;
    swapIn(preview, 0);
  };
  draw(currentFont());
  sel.onchange = () => draw(sel.value);
  preview.onclick = (e) => {
    if (e.target.closest('[data-fp-apply]')) {
      applyFont(sel.value); draw(sel.value);
      toast(`${FONTS.find(f => f.id === sel.value).label} 글꼴을 적용했습니다.`, 'ok');
    } else if (e.target.closest('[data-fp-cancel]')) {
      sel.value = currentFont(); sel.dispatchEvent(new Event('change'));
    }
  };
}

function searchPanel(box) {
  box.innerHTML = `<div class="card"><div class="card-head"><h3>검색창</h3></div><div class="card-body">
    <div class="sb-picker" role="radiogroup" aria-label="검색창 모양">${SEARCH_STYLES.map(s => `
      <button type="button" role="radio" class="sb-opt ${s.id === currentSearchStyle() ? 'sel' : ''}" aria-checked="${s.id === currentSearchStyle()}" data-sb="${s.id}">
        <span class="sb-prev" aria-hidden="true"><span class="sb sb-${s.id}">${searchTriggerInner(s.id)}</span></span>
        <span class="sb-meta"><b>${esc(s.label)}</b><span>${esc(s.desc)}</span></span>
      </button>`).join('')}</div>
    ${DISPLAY_NOTE}</div></div>`;
  box.onclick = (e) => {
    const b = e.target.closest('[data-sb]'); if (!b) return;
    setSearchStyle(b.dataset.sb);
    box.querySelectorAll('[data-sb]').forEach(x => { const on = x === b; x.classList.toggle('sel', on); x.setAttribute('aria-checked', String(on)); });
    toast(`검색창을 ${SEARCH_STYLES.find(s => s.id === b.dataset.sb).label} 모양으로 바꿨습니다.`, 'ok');
  };
}

function sidePreview(id) {
  const sec = (key, title, items) => `<div class="section open" style="--sc:${secColor(key)}"><div class="section-title"><span class="sec-tg">${secTitleInner(key, title, items.length)}</span></div>
    <div class="sec-body"><div>${items.map(([g, l], i) => `<div class="nav-item ${i === 0 && key === 'channels' ? 'active' : ''}"><span class="ico">${g}</span>${esc(l)}</div>`).join('')}</div></div></div>`;
  return `<div class="sidebar ss-prev" data-ss="${id}" aria-hidden="true">${sec('favorites', '즐겨찾기', [['▣', 'CRE']])}${sec('channels', '채널', [['#', 'general'], ['#', 'random']])}${sec('dms', '다이렉트 메시지', [['@', '김서연']])}</div>`;
}
function sidebarPanel(box) {
  box.innerHTML = `<div class="card"><div class="card-head"><h3>사이드바</h3></div><div class="card-body">
    <div class="ss-picker" role="radiogroup" aria-label="사이드바 섹션 모양">${SIDE_STYLES.map(s => `
      <button type="button" role="radio" class="ss-opt ${s.id === currentSideStyle() ? 'sel' : ''}" aria-checked="${s.id === currentSideStyle()}" data-ss-pick="${s.id}">
        ${sidePreview(s.id)}
        <span class="ss-meta"><b>${esc(s.label)}</b><span>${esc(s.desc)}</span></span>
      </button>`).join('')}</div></div></div>`;
  box.onclick = (e) => {
    const b = e.target.closest('[data-ss-pick]'); if (!b) return;
    setSideStyle(b.dataset.ssPick);
    box.querySelectorAll('[data-ss-pick]').forEach(x => { const on = x === b; x.classList.toggle('sel', on); x.setAttribute('aria-checked', String(on)); });
    toast(`사이드바를 ${SIDE_STYLES.find(s => s.id === b.dataset.ssPick).label} 모양으로 바꿨습니다.`, 'ok');
  };
}
