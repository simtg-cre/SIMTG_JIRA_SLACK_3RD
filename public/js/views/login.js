import { api, setToken } from '../api.js';
import { store } from '../store.js';
import { $, esc } from '../ui.js';
import { currentLang, setLang } from '../i18n.js';

export function renderLogin(onLoggedIn) {
  $('#root').innerHTML = `
  <div class="auth-wrap">
    <section class="auth-side">
      <div class="brand"><div class="logo">${esc(store.site.site_name[0] || 'T')}</div>${esc(store.site.site_name)}</div>
      <div>
        <h2 class="wordmark">${esc(store.site.site_name)}<span class="dot">.</span></h2>
      </div>
    </section>
    <div class="auth-main">
    <div class="lang-switch" role="group" aria-label="Language" translate="no">${[['ko', '한국어'], ['en', 'EN']].map(([k, l]) => `<button type="button" data-lang="${k}" aria-pressed="${currentLang() === k}">${l}</button>`).join('')}</div>
    <form class="auth-card col" style="gap:14px" autocomplete="on">
      <div class="logo">${esc(store.site.site_name[0] || 'T')}</div>
      <div><h1>로그인</h1></div>
      <label class="field">아이디 또는 이메일<input class="input" name="username" required autocomplete="username"></label>
      <label class="field">비밀번호<input class="input" name="password" type="password" required autocomplete="current-password"></label>
      <div class="error-text" id="auth-err"></div>
      <button class="btn primary" style="height:40px;justify-content:center">로그인</button>
    </form>
    </div>
  </div>`;
  $('.lang-switch').onclick = (e) => {
    const b = e.target.closest('[data-lang]'); if (!b) return;
    setLang(b.dataset.lang);
    document.querySelectorAll('.lang-switch [data-lang]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  };
  const form = $('.auth-card');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const btn = $('button', form); btn.disabled = true;
    try {
      const r = await api.post('/auth/login', data);
      setToken(r.token);
      await onLoggedIn(r.user);
    } catch (err) { $('#auth-err').textContent = err.message; btn.disabled = false; }
  };
}
