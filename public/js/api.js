// Thin fetch wrapper that attaches the JWT and surfaces server error messages.
let token = null;
try { token = localStorage.getItem('th_token'); } catch {}

export const getToken = () => token;
export function setToken(t) {
  token = t;
  try { t ? localStorage.setItem('th_token', t) : localStorage.removeItem('th_token'); } catch {}
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

export async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (token) opts.headers.Authorization = `Bearer ${token}`;
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch('/api' + url, opts);
  let data = null;
  try { data = await res.json(); } catch {}
  if (res.status === 401 && token && !url.startsWith('/auth/login')) onUnauthorized();
  if (!res.ok) { const e = new Error(data?.error || `요청 실패 (${res.status})`); e.status = res.status; throw e; }
  return data;
}
api.get = (u) => api('GET', u);
api.post = (u, b) => api('POST', u, b ?? {});
api.patch = (u, b) => api('PATCH', u, b);
api.put = (u, b) => api('PUT', u, b);
api.del = (u) => api('DELETE', u);

export const fileUrl = (id) => `/api/files/${id}?token=${encodeURIComponent(token || '')}`;
