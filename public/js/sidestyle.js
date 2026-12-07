// Sidebar section header styles (즐겨찾기 / 프로젝트 / 채널 / 다이렉트 메시지).
// The chosen style lives on <html data-side-style>; CSS shows or hides the shared header parts.
const KEY = 'th_side_style';

export const SIDE_STYLES = [
  { id: 'badge', label: '미니 배지', desc: '원형 색 아이콘' },
  { id: 'dot', label: '컬러 점', desc: '색 점 + 개수' },
  { id: 'label', label: '라벨 + 구분선', desc: '강조색 제목과 옆으로 이어지는 선' },
  { id: 'bar', label: '헤더 바', desc: '제목 줄을 채운 블록' },
  { id: 'tree', label: '색 줄기 + 트리', desc: '색 막대와 하위 항목 가이드 선' },
];

export const SEC_META = {
  favorites: { color: '#f59f00', icon: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>' },
  projects: { color: '#f76707', icon: '<path d="M3 7.2A1.7 1.7 0 0 1 4.7 5.5h4.4l2.1 2.2h8.1A1.7 1.7 0 0 1 21 9.4v8.9a1.7 1.7 0 0 1-1.7 1.7H4.7A1.7 1.7 0 0 1 3 18.3z"/>' },
  channels: { color: '#1c7ed6', icon: '<path d="M9 4 7 20M17 4l-2 16M4 9h16M3 15h16"/>' },
  dms: { color: '#7950f2', icon: '<path d="M4 5h16v11H9l-5 4z"/>' },
};

export const SEC_CHEV = '<svg class="sec-chev" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4.5 6.5L8 10l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Inner parts of a section header button; every style uses the same markup.
export function secTitleInner(key, title, count = 0) {
  const m = SEC_META[key] || { icon: '' };
  return `${SEC_CHEV}<span class="sec-mark" aria-hidden="true"><svg viewBox="0 0 24 24">${m.icon}</svg></span><span class="sec-name">${esc(title)}</span><span class="sec-cnt">${count}</span><span class="sec-rule" aria-hidden="true"></span>`;
}
export const secColor = (key) => SEC_META[key]?.color || 'var(--side-text)';

export function currentSideStyle() {
  let v = null;
  try { v = localStorage.getItem(KEY); } catch {}
  return SIDE_STYLES.some(s => s.id === v) ? v : 'badge';
}
export function applySideStyle(id = currentSideStyle()) {
  document.documentElement.dataset.sideStyle = id;
}
export function setSideStyle(id) {
  if (!SIDE_STYLES.some(s => s.id === id)) return;
  try { localStorage.setItem(KEY, id); } catch {}
  applySideStyle(id);
}

applySideStyle();
