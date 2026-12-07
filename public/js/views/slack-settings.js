// Settings > 연동 > Slack 채널 (#/settings/slack): pick which Slack channels the bot imports into TeamHub.
import { api } from '../api.js';
import { esc, toast, toastError, ago, iconColor } from '../ui.js';
import { loadChannels, renderSidebar, go } from '../app.js';

const LOCK = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.2a2.5 2.5 0 015 0V7"/></svg>';
// Interval presets in minutes (0 = manual only). "직접 입력" is always offered as well.
const PRESETS = [[1, '1분'], [5, '5분'], [15, '15분'], [30, '30분'], [60, '1시간'], [0, '수동']];
const fmtMin = (m) => m === 0 ? '수동' : m % 60 === 0 ? `${m / 60}시간` : `${m}분`;
const ICO_MINUS = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 6h7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ICO_PLUS = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 6h7M6 2.5v7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const HASH = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6.25 2.5L5 13.5M11 2.5L9.75 13.5M2.75 5.75h11M2.25 10.25h11"/></svg>';

export function slackPanel(box) {
  box.innerHTML = `<div class="card sk-card">
    <div class="card-head"><h3>Slack 채널</h3><span class="sk-team" data-team></span><span class="grow"></span><span class="sk-last" data-last></span><button type="button" class="btn sm" data-sync hidden>지금 가져오기</button></div>
    <div class="sk-trigger" data-trigger hidden>
      <span class="sk-tlabel">가져오기 주기</span>
      <div class="sk-seg seg-slide" role="radiogroup" aria-label="가져오기 주기" data-seg>
        ${PRESETS.map(([m, l]) => `<button type="button" role="radio" aria-checked="false" data-min="${m}">${l}</button>`).join('')}<button type="button" role="radio" aria-checked="false" data-min="custom">직접 입력</button>
      </div>
      <div class="sk-custom" data-custom hidden><span class="num-step"><button type="button" data-step="-1" tabindex="-1" aria-label="1분 줄이기">${ICO_MINUS}</button><input type="number" min="1" max="1440" step="1" inputmode="numeric" aria-label="가져오기 주기 (분)"><span class="num-unit">분</span><button type="button" data-step="1" tabindex="-1" aria-label="1분 늘리기">${ICO_PLUS}</button></span></div>
    </div>
    <ul class="sk-list" data-list>${'<li class="sk-row sk-skel"><span></span><span></span></li>'.repeat(4)}</ul>
  </div>`;
  const list = box.querySelector('[data-list]');
  let data = null;

  const SCOPES = [['all', '전체 대화'], ['mine', '나와 관련된 글만']];
  const row = (c) => `<li class="sk-row ${c.enabled ? 'on' : ''}" data-sid="${esc(c.slack_id)}">
      <span class="sk-ico" style="--ic:${iconColor(c.slack_id)}">${c.is_private ? LOCK : HASH}</span>
      <div class="sk-main">
        ${c.enabled && c.channel_id
          ? `<button type="button" class="sk-name" data-open="${c.channel_id}">${esc(c.name)}</button>`
          : `<span class="sk-name">${esc(c.name)}</span>`}
        ${c.purpose ? `<span class="sk-desc">${esc(c.purpose.replace(/<([^|>]+)\|?([^>]*)>/g, (_, u, t) => t || u))}</span>` : ''}
      </div>
      ${c.enabled ? `<div class="sk-seg sk-scope seg-slide" role="radiogroup" aria-label="#${esc(c.name)} 범위">${SCOPES.map(([k, t]) =>
        `<button type="button" role="radio" data-scope="${k}" class="${c.scope === k ? 'on' : ''}" aria-checked="${c.scope === k}">${t}</button>`).join('')}</div>` : ''}
      ${c.enabled ? `<span class="sk-meta">메시지 ${c.message_count.toLocaleString()}개${c.synced_at ? ` / ${ago(c.synced_at)}` : ''}</span>` : ''}
      <label class="switch" title="${c.enabled ? '가져오기 끄기' : '가져오기 켜기'}"><input type="checkbox" data-toggle ${c.enabled ? 'checked' : ''} aria-label="#${esc(c.name)} 가져오기"><span></span></label>
    </li>`;

  const trigger = box.querySelector('[data-trigger]'), seg = box.querySelector('[data-seg]');
  const custom = box.querySelector('[data-custom]'), customInput = custom.querySelector('input');
  let customOpen = false;
  const drawTrigger = () => {
    const m = data.poll_minutes;
    const preset = !customOpen && PRESETS.some(([v]) => v === m);
    seg.querySelectorAll('[data-min]').forEach(b => {
      const on = preset ? b.dataset.min === String(m) : b.dataset.min === 'custom';
      b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on));
    });
    custom.hidden = preset;
    if (!preset && document.activeElement !== customInput) customInput.value = m > 0 ? m : '';
    box.querySelector('[data-last]').textContent = data.last_run_at ? `마지막 가져오기 ${ago(data.last_run_at)}` : '';
    trigger.hidden = false; box.querySelector('[data-sync]').hidden = false;
  };
  const draw = () => {
    box.querySelector('[data-team]').textContent = data.team || '';
    drawTrigger();
    list.innerHTML = data.channels.map(row).join('');
  };
  const savePoll = async (m) => {
    try {
      const r = await api.put('/admin/slack/settings', { poll_minutes: m });
      data.poll_minutes = r.poll_minutes; customOpen = !PRESETS.some(([v]) => v === m);
      drawTrigger();
      toast(m === 0 ? '자동 가져오기를 껐습니다. 지금 가져오기로만 가져옵니다.' : `${fmtMin(m)}마다 가져옵니다.`, 'ok');
    } catch (e) { toastError(e); drawTrigger(); }
  };
  seg.onclick = (e) => {
    const b = e.target.closest('[data-min]'); if (!b) return;
    if (b.dataset.min === 'custom') { customOpen = true; drawTrigger(); customInput.focus(); customInput.select(); return; }
    customOpen = false;
    savePoll(Number(b.dataset.min));
  };
  customInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); customInput.blur(); } };
  // custom up/down: step by 1 (hold to repeat), save once the clicking stops
  let stepSave = null, repeat = null;
  const step = (d) => {
    const cur = Number(customInput.value) || data.poll_minutes || 0;
    customInput.value = Math.min(1440, Math.max(1, cur + d));
    clearTimeout(stepSave); stepSave = setTimeout(() => customInput.onchange(), 700);
  };
  const stopRepeat = () => { clearTimeout(repeat); clearInterval(repeat); repeat = null; };
  custom.querySelectorAll('[data-step]').forEach(b => {
    b.onpointerdown = (e) => {
      e.preventDefault(); const d = Number(b.dataset.step); step(d);
      repeat = setTimeout(() => { repeat = setInterval(() => step(d), 70); }, 380);
    };
    b.onpointerup = b.onpointerleave = b.onpointercancel = stopRepeat;
  });
  customInput.onchange = () => {
    const m = Number(customInput.value);
    if (!Number.isInteger(m) || m < 1 || m > 1440) { toast('1~1440 사이의 분을 입력하세요.', 'error'); return; }
    if (m !== data.poll_minutes) savePoll(m);
  };
  box.querySelector('[data-sync]').onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.classList.add('busy');
    try {
      const r = await api.post('/admin/slack/sync', {});
      toast(r.added ? `새 메시지 ${r.added.toLocaleString()}개를 가져왔습니다.` : '새 메시지가 없습니다.', 'ok');
      await loadChannels(); renderSidebar(); await load();
    } catch (err) { toastError(err); }
    finally { btn.disabled = false; btn.classList.remove('busy'); }
  };
  const load = async () => {
    try { data = await api.get('/admin/slack/channels'); draw(); }
    catch (e) { list.innerHTML = `<li class="sk-row sk-error">${esc(e.message)}</li>`; }
  };

  list.onclick = async (e) => {
    const o = e.target.closest('[data-open]');
    if (o) return go(`#/channel/${o.dataset.open}`);
    const s = e.target.closest('[data-scope]'); if (!s || s.classList.contains('on')) return;
    const li = s.closest('[data-sid]'), c = data.channels.find(x => x.slack_id === li.dataset.sid), prev = c.scope;
    const mark = (k) => li.querySelectorAll('[data-scope]').forEach(b => { const on = b.dataset.scope === k; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
    mark(s.dataset.scope);
    try {
      await api.put(`/admin/slack/channels/${encodeURIComponent(c.slack_id)}`, { scope: s.dataset.scope });
      c.scope = s.dataset.scope;
      await loadChannels(); renderSidebar();
    } catch (err) { mark(prev); toastError(err); }
  };
  list.onchange = async (e) => {
    const input = e.target.closest('[data-toggle]'); if (!input) return;
    const li = input.closest('[data-sid]'), c = data.channels.find(x => x.slack_id === li.dataset.sid);
    const enabled = input.checked;
    input.disabled = true; li.classList.add('busy');
    try {
      const r = await api.put(`/admin/slack/channels/${encodeURIComponent(c.slack_id)}`, { enabled });
      toast(enabled ? `#${c.name} 메시지 ${r.added.toLocaleString()}개를 가져왔습니다.` : `#${c.name} 가져오기를 껐습니다.`, 'ok');
      await loadChannels(); renderSidebar();
      await load();
    } catch (err) {
      input.checked = !enabled; input.disabled = false; li.classList.remove('busy');
      toastError(err);
    }
  };
  load();
}
