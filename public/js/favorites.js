// Per-user favorites (starred channels / projects). Stored on the server so they follow the user across devices.
// Listen with store.on('favorites', fn) to redraw when they change.
import { api } from './api.js';
import { store } from './store.js';
import { toast, toastError, confirmDialog } from './ui.js';

store.favorites = { channels: [], projects: [] };

export async function loadFavorites() {
  try { store.favorites = await api.get('/favorites'); } catch { store.favorites = { channels: [], projects: [] }; }
}
export const isFav = (kind, id) => (store.favorites?.[kind + 's'] || []).includes(Number(id));

export async function toggleFav(kind, id) {
  id = Number(id);
  const key = kind + 's', on = !isFav(kind, id);
  const item = kind === 'channel' ? store.channels.get(id) : store.projects.get(id);
  const name = item ? (kind === 'channel' ? (item.type === 'dm' ? store.channelLabel(item) : '#' + item.name) : item.name) : (kind === 'channel' ? '이 채널' : '이 프로젝트');
  const ok = await confirmDialog(on ? `${name}을(를) 즐겨찾기에 추가할까요?` : `${name}을(를) 즐겨찾기에서 뺄까요?`,
    { title: on ? '즐겨찾기 추가' : '즐겨찾기 해제', okText: on ? '추가' : '해제', danger: !on });
  if (!ok) return !on;
  const prev = store.favorites;
  store.favorites = { ...prev, [key]: on ? [...prev[key], id] : prev[key].filter(x => x !== id) }; // optimistic
  store.emit('favorites');
  try {
    store.favorites = await (on ? api.put(`/favorites/${kind}/${id}`) : api.del(`/favorites/${kind}/${id}`));
    toast(on ? '즐겨찾기에 추가했습니다.' : '즐겨찾기에서 뺐습니다.', 'ok');
  } catch (e) { store.favorites = prev; toastError(e); }
  store.emit('favorites');
  return on;
}

export const STAR = '<svg class="star" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 1.9l1.85 3.9 4.25.55-3.12 2.93.8 4.22L8 11.4l-3.78 2.1.8-4.22L1.9 6.35l4.25-.55z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const label = (on) => (on ? '즐겨찾기 해제' : '즐겨찾기에 추가');

// Star toggle. `inline` = inside a sidebar link (a span, so it is not a button nested in <a>).
export function starButton(kind, id, { inline = false, cls = '' } = {}) {
  const on = isFav(kind, id);
  return inline
    ? `<span class="fav-btn ${on ? 'on' : ''} ${cls}" role="button" data-fav="${kind}:${id}" aria-pressed="${on}" title="${label(on)}" aria-label="${label(on)}">${STAR}</span>`
    : `<button type="button" class="fav-btn ${on ? 'on' : ''} ${cls}" data-fav="${kind}:${id}" aria-pressed="${on}" title="${label(on)}" aria-label="${label(on)}">${STAR}</button>`;
}
// Refresh every star for (kind, id) currently on screen.
export function syncStars() {
  document.querySelectorAll('[data-fav]').forEach(b => {
    const [k, id] = b.dataset.fav.split(':'), on = isFav(k, id);
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    b.title = label(on); b.setAttribute('aria-label', label(on));
  });
}
store.on('favorites', syncStars);

// Delegated click handler: any [data-fav] in the document toggles (and never follows a surrounding link).
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-fav]'); if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const [k, id] = b.dataset.fav.split(':');
  toggleFav(k, id);
}, true);
