// URL helpers. Every page / meaningful view state lives in the hash (#/path?query)
// so that browser back/forward, refresh and shared links all restore the same screen.

let onNavigate = null;
export const setNavigateHandler = (fn) => { onNavigate = fn; };

export const currentHash = () => location.hash || '#/';

export function parseHash(h = currentHash()) {
  const i = h.indexOf('?');
  return { path: i < 0 ? h : h.slice(0, i), query: new URLSearchParams(i < 0 ? '' : h.slice(i + 1)) };
}

export const getQuery = () => parseHash().query;

export function buildHash(path, params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '' || v === false || (Array.isArray(v) && !v.length)) continue;
    qs.set(k, Array.isArray(v) ? v.join(',') : v === true ? '1' : String(v));
  }
  const s = qs.toString();
  return path + (s ? `?${s}` : '');
}

/**
 * Change the URL without a full page reload.
 * - replace: overwrite the current history entry (e.g. while typing in a search box)
 * - silent:  the caller already updated the screen, so don't run the router
 */
export function navigate(hash, { replace = false, silent = false } = {}) {
  if (hash === currentHash()) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', hash);
  onNavigate?.({ silent });
}

/** Update the query string of the current page (path unchanged). */
export function setQuery(params, opts = { silent: true }) {
  navigate(buildHash(parseHash().path, params), opts);
}

/** Debounced replace-style query updates for text inputs, push-style for discrete choices. */
export function queryUpdater(getParams) {
  let t, idle, typing = false;
  return (kind = 'push') => {
    clearTimeout(t); clearTimeout(idle);
    if (kind === 'type') {
      // first keystroke of a burst creates a history entry, following keystrokes overwrite it
      if (!typing) { typing = true; setQuery(getParams(), { silent: true }); }
      else t = setTimeout(() => setQuery(getParams(), { silent: true, replace: true }), 250);
      idle = setTimeout(() => { typing = false; }, 1500);
      return;
    }
    typing = false;
    setQuery(getParams(), { silent: true });
  };
}
