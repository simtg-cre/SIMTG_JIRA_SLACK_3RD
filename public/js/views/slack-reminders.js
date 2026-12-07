// 알림 목록 (#/slack/reminders): my card reminders, upcoming (soonest first) or past (latest first), grouped by day.
// Tab lives in the URL (?f=done).
import { api } from '../api.js';
import { store } from '../store.js';
import { $, esc, iconColor, toast, toastError, swapIn, confirmDialog } from '../ui.js';
import { getQuery, queryUpdater } from '../router.js';
import { go } from '../app.js';
import { openNoteEditor, ALARM, NOTE } from './slack-notes.js';

const pad = (n) => String(n).padStart(2, '0');
const DOW = '일월화수목금토';
const HASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M5 9h14M5 15h14M10 3L8 21M16 3l-2 18"/></svg>';
const TRASH = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
const TABS = [['next', '예정'], ['done', '지난 알림']];

const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
function dayLabel(d) {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - t) / 86400_000);
  const base = `${d.getMonth() + 1}.${pad(d.getDate())}(${DOW[d.getDay()]})`;
  return diff === 0 ? `오늘 ${base}` : diff === 1 ? `내일 ${base}` : diff === -1 ? `어제 ${base}` : base;
}
// "2시간 후" / "3일 후" / "5분 전"
function relative(d) {
  const ms = d - Date.now(), a = Math.abs(ms), suf = ms >= 0 ? '후' : '전';
  if (a < 60_000) return ms >= 0 ? '곧' : '방금';
  if (a < 3600_000) return `${Math.round(a / 60_000)}분 ${suf}`;
  if (a < 86400_000) return `${Math.round(a / 3600_000)}시간 ${suf}`;
  return `${Math.round(a / 86400_000)}일 ${suf}`;
}

export async function renderSlackReminders(root) {
  let data = null, tab = getQuery().get('f') === 'done' ? 'done' : 'next', query = getQuery().get('q') || '';
  root.innerHTML = `<div class="page rm-page">

    <div class="br-bar"><div class="br-seg seg-slide" data-tabs role="tablist">${TABS.map(([k, t]) => `<button type="button" data-tab="${k}" role="tab">${t}<b></b></button>`).join('')}</div>
      <span class="grow"></span>
      <label class="br-search sm-search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input data-q placeholder="알림 검색" aria-label="알림 검색"></label></div>
    <div data-list><div class="empty">불러오는 중…</div></div></div>`;
  const listBox = $('[data-list]', root);
  const syncUrl = queryUpdater(() => ({ f: tab === 'done' ? 'done' : '', q: query }));
  const qIn = $('[data-q]', root); qIn.value = query;
  // Search: memo, message, author and channel; every word must appear.
  const words = () => [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
  const matches = (r) => {
    const w = words(); if (!w.length) return true;
    const hay = [r.body, r.message?.body, r.message?.meta?.slack?.name, r.channel_name].join(' ').toLowerCase();
    return w.every(x => hay.includes(x));
  };
  // Mark the search words in the rendered rows (text nodes only).
  const highlight = () => {
    const w = words(); if (!w.length) return;
    const re = new RegExp(w.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|'), 'gi');
    for (const scope of listBox.querySelectorAll('.rm-memo, .rm-msg, .sm-ch')) {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT), nodes = [];
      while (walker.nextNode()) { re.lastIndex = 0; if (re.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode); }
      for (const n of nodes) {
        re.lastIndex = 0; // matchAll starts where the last test() stopped
        const frag = document.createDocumentFragment(), t = n.nodeValue; let last = 0;
        for (const m of t.matchAll(re)) { frag.append(t.slice(last, m.index)); const mk = document.createElement('mark'); mk.className = 'sm-hl'; mk.textContent = m[0]; frag.append(mk); last = m.index + m[0].length; }
        frag.append(t.slice(last)); n.replaceWith(frag);
      }
    }
  };
  // Upcoming = not fired yet (an overdue one that the server has not fired stays here, in red).
  const upcoming = (r) => !r.reminded;

  const slackLink = (r) => {
    const ts = r.message?.meta?.slack?.ts;
    if (!data.team_id || !r.slack_id || !ts) return `#/channel/${r.channel_id}/${r.message_id}`;
    return `slack://channel?team=${data.team_id}&id=${r.slack_id}&message=${ts}${r.message.reply_count ? `&thread_ts=${ts}` : ''}`;
  };
  const row = (r) => {
    const d = new Date(r.remind_at), m = r.message, s = m?.meta?.slack || { name: '' };
    const late = !r.reminded && d <= new Date();
    // one plain line: markdown links -> their label, no bold / strike / code marks
    const excerpt = (m?.body || '').replace(/\[([^\]\n]+)\]\((?:https?|mailto):[^)\s]+\)/g, '$1').replace(/\*\*|~~|`/g, '').replace(/\s+/g, ' ').slice(0, 160);
    return `<div class="rm-row ${r.reminded ? 'done' : late ? 'late' : ''}" role="link" tabindex="0" data-go="${esc(slackLink(r))}" data-mid="${r.message_id}">
      <div class="rm-time"><b>${pad(d.getHours())}:${pad(d.getMinutes())}</b><span>${r.reminded ? '알림 완료' : relative(d)}</span></div>
      <div class="rm-main">
        <div class="rm-top"><span class="sm-ch">${HASH}${esc(r.channel_name)}</span>${r.body ? `<span class="rm-memo">${esc(r.body)}</span>` : ''}</div>
        ${m ? `<div class="rm-msg">${s.avatar ? `<img class="avatar xs sm-av" src="${esc(s.avatar)}" alt="">` : `<span class="avatar xs sm-av" style="background:${iconColor(s.user || s.name)}">${esc((s.name || '?').slice(0, 1))}</span>`}<b>${esc(s.name)}</b><span>${esc(excerpt)}</span></div>` : ''}
      </div>
      <div class="rm-acts"><button type="button" class="sm-act" data-edit title="편집" aria-label="편집">${NOTE}</button><button type="button" class="sm-act" data-del title="알림 삭제" aria-label="알림 삭제">${TRASH}</button></div>
    </div>`;
  };

  const draw = (dir = 0) => {
    const all = (data?.reminders || []).filter(matches);
    const counts = { next: all.filter(upcoming).length, done: all.filter(r => !upcoming(r)).length };
    root.querySelectorAll('[data-tab]').forEach(b => {
      const on = b.dataset.tab === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on);
      b.querySelector('b').textContent = data ? counts[b.dataset.tab] : '';
    });
    if (!data) return;
    const rows = all.filter(r => (tab === 'next') === upcoming(r))
      .sort((a, b) => tab === 'next' ? a.remind_at.localeCompare(b.remind_at) : b.remind_at.localeCompare(a.remind_at));
    if (!rows.length) { listBox.innerHTML = `<div class="empty">${words().length ? '검색 결과가 없습니다.' : tab === 'next' ? '예정된 알림이 없습니다.' : '지난 알림이 없습니다.'}</div>`; if (dir !== null) swapIn(listBox, dir); return; }
    let html = '', last = '';
    for (const r of rows) {
      const d = new Date(r.remind_at), k = dayKey(d);
      if (k !== last) { if (last) html += '</div>'; html += `<div class="rm-day"><h3>${dayLabel(d)}</h3>`; last = k; }
      html += row(r);
    }
    listBox.innerHTML = html + '</div>';
    highlight();
    if (dir !== null) swapIn(listBox, dir);
  };

  const load = async () => {
    try { data = await api.get('/slack/reminders'); } catch (e) { toastError(e); data = { reminders: [] }; }
    draw(null);
  };

  const find = (mid) => data.reminders.find(r => r.message_id === mid);
  root.onclick = async (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) { if (t.dataset.tab !== tab) { const dir = tab === 'next' ? 1 : -1; tab = t.dataset.tab; syncUrl(); draw(dir); } return; }
    const rowEl = e.target.closest('[data-mid]'); if (!rowEl) return;
    const mid = Number(rowEl.dataset.mid), r = find(mid);
    if (e.target.closest('[data-edit]')) {
      const list = await openNoteEditor(mid, r);
      if (list) { toast('저장했습니다.', 'ok'); await load(); }
      return;
    }
    if (e.target.closest('[data-del]')) {
      if (!await confirmDialog('이 알림을 삭제할까요? 메모는 남습니다.', { okText: '삭제', danger: true, title: '알림 삭제' })) return;
      try { await api.put(`/slack/notes/${mid}`, { body: r.body, remind_at: null }); toast('알림을 삭제했습니다.', 'ok'); await load(); } catch (err) { toastError(err); }
      return;
    }
    if (getSelection().toString()) return;
    const href = rowEl.dataset.go; href.startsWith('slack://') ? (location.href = href) : go(href);
  };
  root.onkeydown = (e) => { const r = e.target.closest?.('[data-go]'); if (r && e.key === 'Enter' && e.target === r) { const h = r.dataset.go; h.startsWith('slack://') ? (location.href = h) : go(h); } };

  // Keep "N분 후" fresh and pick up reminders that just fired.
  const tick = setInterval(() => draw(null), 30_000);
  const onNotif = (n) => { if (n.type === 'reminder') load(); };
  store.socket?.on('notification', onNotif);

  await load();
  const cleanup = () => { clearInterval(tick); store.socket?.off('notification', onNotif); };
  qIn.oninput = () => { query = qIn.value; syncUrl('type'); draw(null); };
  cleanup.update = (_, qs) => { query = qs.get('q') || ''; if (qIn.value !== query) qIn.value = query; const nt = qs.get('f') === 'done' ? 'done' : 'next'; const dir = nt === tab ? 0 : nt === 'done' ? 1 : -1; tab = nt; draw(dir); return true; };
  return cleanup;
}
