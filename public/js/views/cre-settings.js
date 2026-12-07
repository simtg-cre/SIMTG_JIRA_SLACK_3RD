// Settings > 연동 > CRE 엔지니어 (#/settings/cre): mark which Slack people are CRE engineers.
// Starts from the Slack profile title ("CRE / 엔지니어"); each switch saves this user's own mark.
import { api } from '../api.js';
import { esc, toast, toastError, iconColor } from '../ui.js';

export function crePanel(box) {
  box.innerHTML = `<div class="card sk-card">
    <div class="card-head"><h3>CRE 엔지니어</h3><span class="sk-team" data-count></span><span class="grow"></span>
      <label class="br-search cre-search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input data-q placeholder="이름 또는 직함" aria-label="이름 또는 직함"></label></div>
    <ul class="sk-list" data-list>${'<li class="sk-row sk-skel"><span></span><span></span></li>'.repeat(6)}</ul>
  </div>`;
  const list = box.querySelector('[data-list]');
  const qIn = box.querySelector('[data-q]');
  let people = [];

  const face = (p) => p.avatar
    ? `<img class="avatar cre-av" src="${esc(p.avatar)}" alt="" loading="lazy">`
    : `<span class="avatar cre-av" style="background:${iconColor(p.id)}">${esc(p.name.slice(0, 1))}</span>`;
  const row = (p) => `<li class="sk-row ${p.cre ? 'on' : ''}" data-sid="${esc(p.id)}">
      ${face(p)}
      <div class="sk-main"><span class="sk-name">${p.cre ? '<b class="cre-tag">CRE</b> ' : ''}${esc(p.name)}</span>${p.title ? `<span class="sk-desc">${esc(p.title)}</span>` : ''}</div>
      <label class="switch"><input type="checkbox" data-cre ${p.cre ? 'checked' : ''} aria-label="${esc(p.name)} CRE 엔지니어"><span></span></label>
    </li>`;
  const draw = () => {
    const q = qIn.value.trim().toLowerCase();
    const rows = people.filter(p => !q || `${p.name} ${p.title}`.toLowerCase().includes(q))
      .sort((a, b) => (b.cre ? 1 : 0) - (a.cre ? 1 : 0) || a.name.localeCompare(b.name));
    list.innerHTML = rows.map(row).join('') || '<li class="empty">찾는 사람이 없습니다.</li>';
    box.querySelector('[data-count]').textContent = `CRE ${people.filter(p => p.cre).length}명`;
  };

  api.get('/slack/cre').then(r => { people = r.people; draw(); })
    .catch(e => { list.innerHTML = `<li class="sk-row sk-error">${esc(e.message)}</li>`; });
  qIn.oninput = draw;
  list.onchange = async (e) => {
    const inp = e.target.closest('[data-cre]'); if (!inp) return;
    const li = inp.closest('[data-sid]'), p = people.find(x => x.id === li.dataset.sid);
    li.classList.add('busy');
    try {
      await api.put(`/slack/cre/${p.id}`, { cre: inp.checked });
      p.cre = inp.checked;
      toast(p.cre ? `${p.name}님을 CRE 엔지니어로 지정했습니다.` : `${p.name}님을 CRE 엔지니어에서 뺐습니다.`, 'ok');
    } catch (err) { inp.checked = p.cre; toastError(err); }
    draw();
  };
}
