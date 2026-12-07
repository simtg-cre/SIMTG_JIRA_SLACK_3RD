// "나와 관련된 글" tracking dialogs: tag editor (#8) and "비슷한 글 찾기" (#5).
import { api } from '../api.js';
import { esc, md, modal, toastError, iconColor, fmtDateTime } from '../ui.js';

export const TAG_ICO = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L3 13V3h10l7.6 7.6a2 2 0 010 2.8z"/><circle cx="8" cy="8" r="1.5" fill="currentColor"/></svg>';
export const CHECK_ICO = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>';
export const SIMILAR_ICO = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="M20 20l-5.6-5.6M7.5 10h5M10 7.5v5"/></svg>';

// Tag editor: chips + free input + my earlier tags (those found in the post's text first). Resolves to the new tag list or null.
export function openTagEditor(message, current = []) {
  return new Promise((resolve) => {
    let tags = [...current], known = [];
    const body = document.createElement('div');
    body.className = 'tg-form';
    body.innerHTML = `<label class="inv-token tg-token"><span class="inv-chips" data-chips></span><input data-in placeholder="태그 입력 후 Enter" aria-label="태그" autocomplete="off" maxlength="40"></label>
      <div class="tg-sugg" data-sugg></div>`;
    const foot = '<span class="grow"></span><button class="btn" data-close>취소</button><button class="btn primary" data-ok>저장</button>';
    let done = false;
    const m = modal({ title: '태그', body, foot, size: 'mid', onClose: () => { if (!done) resolve(null); } });
    const inp = body.querySelector('[data-in]');
    const text = String(message.body || '').toLowerCase();
    const draw = () => {
      body.querySelector('[data-chips]').innerHTML = tags.map(t => `<span class="inv-chip tg-chip" style="--ic:${iconColor(t)}">#${esc(t)}<button type="button" data-rm="${esc(t)}" aria-label="${esc(t)} 빼기">✕</button></span>`).join('');
      const q = inp.value.trim().replace(/^#/, '').toLowerCase();
      const sugg = known.filter(k => !tags.includes(k) && (!q || k.toLowerCase().includes(q)))
        .sort((a, b) => text.includes(b.toLowerCase()) - text.includes(a.toLowerCase())).slice(0, 12);
      body.querySelector('[data-sugg]').innerHTML = sugg.map(k => `<button type="button" class="tg-s ${text.includes(k.toLowerCase()) ? 'hit' : ''}" data-add="${esc(k)}">#${esc(k)}</button>`).join('');
    };
    const add = (t) => { t = String(t).trim().replace(/^#/, '').slice(0, 40); if (t && !tags.includes(t)) tags.push(t); inp.value = ''; draw(); inp.focus(); };
    body.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm]'); if (rm) { e.preventDefault(); tags = tags.filter(t => t !== rm.dataset.rm); draw(); return; }
      const a = e.target.closest('[data-add]'); if (a) add(a.dataset.add);
    });
    inp.oninput = draw;
    inp.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if ((e.key === 'Enter' || e.key === ',') && inp.value.trim()) { e.preventDefault(); e.stopPropagation(); add(inp.value); }
      else if (e.key === 'Backspace' && !inp.value && tags.length) { tags.pop(); draw(); }
    }, true);
    m.el.querySelector('[data-ok]').onclick = async () => {
      if (inp.value.trim()) add(inp.value);
      try { const r = await api.put(`/slack/tags/${message.id}`, { tags }); done = true; m.close(); resolve(r.tags); }
      catch (e) { toastError(e); }
    };
    api.get('/slack/tags').then(r => { known = r.tags.map(x => x.tag); draw(); }).catch(() => {});
    draw();
  });
}

// "비슷한 글 찾기": earlier posts sharing keywords, each with its last answer. Clicking one opens it in Slack.
export function openSimilar(message) {
  const body = document.createElement('div');
  body.className = 'sim';
  body.innerHTML = '<div class="sim-load">불러오는 중…</div>';
  const m = modal({ title: '비슷한 글', body, size: 'wide' });
  const hl = (s, words) => {
    let h = esc(s);
    for (const w of [...words].sort((a, b) => b.length - a.length)) h = h.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (x) => `<mark class="sm-hl">${x}</mark>`);
    return h;
  };
  api.get(`/slack/similar/${message.id}`).then((r) => {
    const link = (x) => {
      const ts = x.message.meta?.slack?.ts;
      return r.team_id && x.channel?.slack_id && ts ? `slack://channel?team=${r.team_id}&id=${x.channel.slack_id}&message=${ts}${x.message.reply_count ? `&thread_ts=${ts}` : ''}` : `#/channel/${x.message.channel_id}/${x.message.id}`;
    };
    body.innerHTML = `${r.keywords.length ? `<div class="sim-kw">${r.keywords.slice(0, 12).map(k => `<span>${esc(k)}</span>`).join('')}</div>` : ''}
      ${r.results.map(x => `<a class="sim-row" href="${esc(link(x))}">
        <div class="sim-top"><span class="sm-ch" style="--ic:${iconColor(x.channel?.name || '')}">#${esc(x.channel?.name || '')}</span>${x.resolved ? '<span class="sm-tag resolved">해결됨</span>' : ''}<span class="sim-hit">키워드 ${x.hit.length}개 일치</span><span class="grow"></span><span class="sm-when">${fmtDateTime(x.message.created_at)}</span></div>
        <div class="sim-body"><b>${esc(x.message.meta?.slack?.name || '')}</b> ${hl(String(x.message.body || '').replace(/\s+/g, ' ').slice(0, 220), x.hit)}</div>
        ${x.answer ? `<div class="sim-ans"><span class="sim-ans-l">답변</span><b>${esc(x.answer.name)}</b><span class="sim-ans-b md">${md(String(x.answer.body || '').replace(/\s+/g, ' ').slice(0, 240))}</span></div>` : `<div class="sim-ans none">답글 ${x.message.reply_count || 0}개</div>`}
      </a>`).join('') || '<div class="sim-load">비슷한 글이 없습니다.</div>'}`;
  }).catch((e) => { m.close(); toastError(e); });
}
