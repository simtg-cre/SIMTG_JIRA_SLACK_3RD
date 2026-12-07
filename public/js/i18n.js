// UI language (ko / en). The app is written in Korean; when English is selected, rendered text nodes and a
// few attributes are translated in place from the dictionary in i18n/en.js (Korean source text → English).
// Originals are remembered, so switching back to Korean restores them without a reload.
// User content (messages, issue descriptions, comments: `.md`) and anything under [translate="no"] is left alone.
import EN from './i18n/en.js';

const KEY = 'th_lang';
export const LANGS = [['ko', '한국어'], ['en', 'English']];
export function currentLang() {
  try { const l = localStorage.getItem(KEY); if (l === 'en' || l === 'ko') return l; } catch {}
  return 'ko';
}
let lang = currentLang();

const HANGUL = /[가-힣]/;
const exact = new Map(Object.entries(EN.exact).map(([k, v]) => [norm(k), v]));
const patterns = EN.patterns.map(([k, v]) => {
  const parts = norm(k).split('{}').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return [new RegExp('^' + parts.join('(.+?)') + '$', 's'), v];
});
function norm(s) { return s.replace(/\s+/g, ' ').trim(); }

const missing = new Set(); // Korean strings with no translation (inspect window.__i18nMissing)
window.__i18nMissing = missing;

function lookup(s) {
  if (exact.has(s)) return exact.get(s);
  for (const [re, v] of patterns) {
    const m = s.match(re);
    if (!m) continue;
    const args = m.slice(1).map(a => translate(a, false) ?? a);
    return typeof v === 'function' ? v(...args) : v.replace(/\{(\d)\}/g, (_, i) => args[Number(i) - 1] ?? '');
  }
  return null;
}

// Translate a whole string; null when there is nothing to do or no entry.
export function translate(s, record = true) {
  if (!s || !HANGUL.test(s)) return null;
  const t = norm(s);
  let r = lookup(t);
  if (r != null) return r;
  // leading icons/symbols and trailing punctuation: "🔒 비공개", "＋ 만들기", "프로젝트 /"
  const m = t.match(/^([^\p{L}\p{N}"'‘(]*)(.*?)([\s:/…,.!?]*)$/u);
  if (m && (m[1] || m[3]) && m[2]) { r = lookup(m[2]); if (r != null) return m[1] + r + m[3]; }
  // "A / B" chains
  if (t.includes(' / ')) {
    const parts = t.split(' / ');
    const out = parts.map(p => translate(p, false));
    if (out.some(x => x != null)) return parts.map((p, i) => out[i] ?? p).join(' / ');
  }
  if (record && lang === 'en') missing.add(t);
  return null;
}
// For code that builds strings itself (e.g. confirm text): t('저장') → 'Save' in English mode.
export const t = (s) => (lang === 'en' ? translate(s) ?? s : s);

// ---------------------------------------------------------------- DOM pass
const ATTRS = ['placeholder', 'title', 'aria-label'];
const SKIP = 'script, style, code, pre, textarea, [translate="no"], [contenteditable="true"]';
function skipped(el) {
  if (!el) return true;
  if (el.closest(SKIP)) return true;
  const md = el.closest('.md');
  return !!md && !md.closest('.msg.system, .ephemeral');
}
const orig = new WeakMap(); // Text node → original (Korean) value

function doText(n) {
  const cur = n.nodeValue;
  const base = (n.__th === cur && orig.has(n)) ? orig.get(n) : cur;
  orig.set(n, base);
  let out = base;
  if (lang === 'en' && HANGUL.test(base) && !skipped(n.parentElement)) {
    const r = translate(base);
    if (r != null) out = base.match(/^\s*/)[0] + r + base.match(/\s*$/)[0];
  }
  n.__th = out;
  if (out !== cur) n.nodeValue = out;
}
function doAttrs(el) {
  if (!el.__tha) el.__tha = {};
  for (const a of ATTRS) {
    if (!el.hasAttribute(a)) continue;
    const cur = el.getAttribute(a), rec = el.__tha[a];
    const base = rec && rec.out === cur ? rec.base : cur;
    let out = base;
    if (lang === 'en' && HANGUL.test(base) && !el.closest('[translate="no"]')) out = translate(base) ?? base; // placeholders of inputs/textareas too
    el.__tha[a] = { base, out };
    if (out !== cur) el.setAttribute(a, out);
  }
}
function walk(root) {
  if (root.nodeType === 3) { doText(root); return; }
  if (root.nodeType !== 1) return;
  if (root.matches(SKIP)) return;
  doAttrs(root);
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n;
  while ((n = tw.nextNode())) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
}

let active = false; // after the first switch to English, keep tracking so switching back restores
const mo = new MutationObserver((muts) => {
  if (!active) return;
  for (const m of muts) {
    if (m.type === 'childList') m.addedNodes.forEach(walk);
    else if (m.type === 'characterData') { if (m.target.__th !== m.target.nodeValue) doText(m.target); }
    else if (m.type === 'attributes') { const rec = m.target.__tha?.[m.attributeName]; if (!rec || rec.out !== m.target.getAttribute(m.attributeName)) doAttrs(m.target); }
  }
});
mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });

export function setLang(l) {
  lang = l === 'en' ? 'en' : 'ko';
  try { localStorage.setItem(KEY, lang); } catch {}
  document.documentElement.lang = lang;
  if (lang === 'en') active = true;
  if (active) walk(document.documentElement);
  window.dispatchEvent(new CustomEvent('th:lang', { detail: lang }));
}
export const langLabel = (l = lang) => LANGS.find(x => x[0] === l)[1];
// Vector flags (emoji flags don't render on Windows).
const TRI = (x, y, r, broken) => `<g transform="translate(${x} ${y}) rotate(${r})">${[-1.5, 0, 1.5].map((dy, i) => broken[i] ? `<rect x="-2.4" y="${dy - .5}" width="2" height="1"/><rect x=".4" y="${dy - .5}" width="2" height="1"/>` : `<rect x="-2.4" y="${dy - .5}" width="4.8" height="1"/>`).join('')}</g>`;
const FLAGS = {
  ko: `<rect width="30" height="20" fill="#fff"/><g transform="translate(15 10) rotate(33.7)"><circle r="5" fill="#0047a0"/><path d="M-5 0A5 5 0 0 1 5 0A2.5 2.5 0 0 1 0 0A2.5 2.5 0 0 0-5 0z" fill="#cd2e3a"/></g><g fill="#111">${TRI(6.4, 5, -56.3, [0, 0, 0])}${TRI(23.6, 15, -56.3, [1, 1, 1])}${TRI(23.6, 5, 56.3, [1, 0, 1])}${TRI(6.4, 15, 56.3, [0, 1, 0])}</g>`,
  en: `<rect width="30" height="20" fill="#b22234"/>${[1, 3, 5, 7, 9, 11].map(i => `<rect y="${(i * 20 / 13).toFixed(2)}" width="30" height="${(20 / 13).toFixed(2)}" fill="#fff"/>`).join('')}<rect width="13" height="10.77" fill="#3c3b6e"/><g fill="#fff">${[[2, 2], [5, 2], [8, 2], [11, 2], [3.5, 4.4], [6.5, 4.4], [9.5, 4.4], [2, 6.8], [5, 6.8], [8, 6.8], [11, 6.8], [3.5, 9], [6.5, 9], [9.5, 9]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r=".65"/>`).join('')}</g>`,
};
export const langFlag = (l = lang) => `<svg class="flag" viewBox="0 0 30 20" width="21" height="14" aria-hidden="true">${FLAGS[l] || ''}</svg>`;
export const toggleLang = () => setLang(lang === 'en' ? 'ko' : 'en');

if (lang === 'en') { document.documentElement.lang = 'en'; active = true; walk(document.documentElement); }
