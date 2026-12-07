// Top-bar search trigger. Ten looks, chosen in 설정 > 검색창 (per browser). Opening, Ctrl K and the
// "#채널에서 검색" context label (views/search.js updateSearchTrigger) behave the same in every look.
import { store } from './store.js';
import { $, esc, reduceMotion } from './ui.js';
import { openSearch, updateSearchTrigger } from './views/search.js';

export const SEARCH_STYLES = [
  { id: 'ink', label: '잉크 필', desc: '테두리 없이 한 톤 진한 면. 조용하고 단단한 기본형' },
  { id: 'pine', label: '파인 캡슐', desc: '테두리만 있는 둥근 캡슐과 호박색 돋보기' },
  { id: 'rotate', label: '예시 회전', desc: '검색할 수 있는 것의 예시가 위로 넘어가며 바뀜' },
  { id: 'prompt', label: '프롬프트', desc: '고정폭 글꼴과 깜빡이는 커서. / 키로도 열림' },
  { id: 'icon', label: '아이콘 우선', desc: '평소엔 작은 버튼, 마우스를 올리면 넓어짐' },
  { id: 'underline', label: '밑줄', desc: '상자 없이 밑줄 한 줄. 마우스를 올리면 강조색 줄이 채워짐' },
  { id: 'card', label: '떠 있는 카드', desc: '흰 카드와 은은한 그림자, 청록 돋보기 타일' },
  { id: 'button', label: '검색 버튼 결합', desc: '입력칸 오른쪽 끝에 검색 버튼이 붙은 모양' },
  { id: 'chips', label: '빠른 칩', desc: 'is:open · #채널 · @사람 칩을 누르면 그 조건으로 바로 열림' },
  { id: 'signal', label: '시그널', desc: '연한 호박색 면과 호박색 돋보기 타일' },
];
const DEFAULT_STYLE = 'ink';
const KEY = 'th_search_style';

export function currentSearchStyle() {
  try { const v = localStorage.getItem(KEY); if (SEARCH_STYLES.some(s => s.id === v)) return v; } catch {}
  return DEFAULT_STYLE;
}

const mag = '<svg class="sb-i" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="7" cy="7" r="4.4"/><path d="M10.4 10.4l3.2 3.2"/></svg>';
const chev = '<svg class="sb-i sm" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6.5l3 3 3-3"/></svg>';
const label = (def) => `<span class="ph" data-label data-default="${esc(def)}">${esc(def)}</span>`;

/** Inner markup of the trigger for a look (also used for the previews on the settings page). */
export function searchTriggerInner(style) {
  switch (style) {
    case 'pine': return `${mag}${label('TeamHub 검색')}<span class="keys"><kbd>Ctrl K</kbd></span>`;
    case 'rotate': return `<span class="scope">전체${chev}</span><span class="ph sb-rot-wrap"><span class="rot" data-rot><span>${rotItem(examples()[0])}</span></span>${label('').replace('class="ph"', 'class="sb-ctx"')}</span><span class="keys"><kbd>Ctrl K</kbd></span>`;
    case 'prompt': return `<span class="gt">&gt;</span><span class="caret" aria-hidden="true"></span>${label('검색하거나 명령 입력')}<span class="keys"><kbd>/</kbd></span>`;
    case 'icon': return `${mag}${label('검색')}<span class="keys"><kbd>Ctrl K</kbd></span>`;
    case 'underline': return `${mag}${label('이슈, 메시지, 채널, 사람 검색')}<span class="keys"><kbd>Ctrl K</kbd></span>`;
    case 'card': return `<span class="sb-tile">${mag}</span>${label('무엇이든 검색')}<span class="keys"><kbd>Ctrl</kbd><kbd>K</kbd></span>`;
    case 'button': return `${label('이슈, 메시지, 채널, 사람 검색')}<span class="sb-go">${mag}검색</span>`;
    case 'chips': return `${mag}${label('검색')}<span class="sb-qchips"><span data-q="is:open ">is:open</span><span data-q="#">#채널</span><span data-q="@">@사람</span></span>`;
    case 'signal': return `<span class="sb-tile">${mag}</span>${label('찾을 내용을 입력하세요')}<span class="keys"><kbd>Ctrl K</kbd></span>`;
    default: return `${mag}${label('이슈, 메시지, 채널, 사람 검색')}<span class="keys"><kbd>Ctrl</kbd><kbd>K</kbd></span>`;
  }
}

// ---- 예시 회전: examples come from the workspace so they're things that actually work
function examples() {
  const p = [...(store.projects?.values?.() || [])].find(x => !x.archived);
  const c = [...(store.channels?.values?.() || [])].find(x => x.type !== 'dm' && !x.archived && x.name);
  const u = [...(store.users?.values?.() || [])].find(x => x.active && x.id !== store.me?.id);
  return [
    p && [`${p.key}-1`, ' 이슈로 바로 이동'],
    c && [`#${c.name}`, ' 채널 메시지'],
    u && [`@${u.display_name}`, ' 사람 찾기'],
    ['is:open', ' 미완료 이슈만'],
    ['>', ' 이슈 만들기 같은 명령'],
  ].filter(Boolean);
}
const rotItem = ([b, t]) => `<b>${esc(b)}</b>${esc(t)}`;
let rotTimer = null, rotN = 0;
function startRotation() {
  clearInterval(rotTimer); rotTimer = null;
  if (currentSearchStyle() !== 'rotate' || reduceMotion()) return;
  rotTimer = setInterval(() => {
    const box = $('#search-trigger [data-rot]');
    if (!box) { clearInterval(rotTimer); rotTimer = null; return; }
    if (document.hidden || $('#search-trigger').classList.contains('has-ctx')) return;
    const ex = examples(); rotN = (rotN + 1) % ex.length;
    const old = box.firstElementChild;
    const nu = document.createElement('span'); nu.className = 'in'; nu.innerHTML = rotItem(ex[rotN]);
    box.appendChild(nu);
    requestAnimationFrame(() => requestAnimationFrame(() => { old?.classList.add('out'); nu.classList.remove('in'); }));
    setTimeout(() => old?.remove(), 500);
  }, 2600);
}

/** (Re)draw the top-bar trigger in the chosen look. */
export function mountSearchTrigger() {
  const old = $('#search-trigger'); if (!old) return;
  const style = currentSearchStyle();
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'search-trigger';
  btn.className = `sb sb-${style}`;
  btn.setAttribute('aria-label', '검색 (Ctrl K)');
  btn.innerHTML = searchTriggerInner(style);
  // 빠른 칩: a chip opens the palette with its filter / prefix already typed
  btn.onclick = (e) => openSearch(e.target.closest('[data-q]')?.dataset.q || '');
  old.replaceWith(btn);
  rotN = 0;
  updateSearchTrigger();
  startRotation();
}

export function setSearchStyle(id) {
  try { localStorage.setItem(KEY, id); } catch {}
  mountSearchTrigger();
}
