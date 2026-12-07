// Card note + date reminder for "나와 관련된 글". Stored per user on the server (/slack/notes); due reminders
// arrive as notifications.
import { api } from '../api.js';
import { modal, esc, toast, toastError } from '../ui.js';

const pad = (n) => String(n).padStart(2, '0');
const at = (days, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d; };
const nextMonday = () => { const d = new Date(); return at(((8 - d.getDay()) % 7) || 7, 9); };

// Reminder presets; "직접 입력" always offered.
const PRESETS = [
  ['none', '없음', () => null],
  ['1h', '1시간 후', () => { const d = new Date(Date.now() + 3600_000); d.setSeconds(0, 0); return d; }],
  ['eve', '오늘 오후 6시', () => at(0, 18)],
  ['tmr', '내일 오전 9시', () => at(1, 9)],
  ['mon', '다음 주 월요일 9시', nextMonday],
  ['custom', '직접 입력', null],
];

export function fmtRemind(iso) {
  const d = new Date(iso), t = new Date();
  const day = d.toDateString() === t.toDateString() ? '오늘' : d.toDateString() === new Date(Date.now() + 86400_000).toDateString() ? '내일' : `${d.getMonth() + 1}.${pad(d.getDate())}(${"일월화수목금토"[d.getDay()]})`;
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const ALARM = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 2M5 3.5 2.5 6M19 3.5 21.5 6"/></svg>';
export const NOTE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';

// The note strip shown on a card (nothing when the card has no note / reminder).
export function noteHtml(n) {
  if (!n) return '';
  const due = n.remind_at && !n.reminded && new Date(n.remind_at) <= new Date();
  const alarm = n.remind_at ? `<span class="sm-remind ${n.reminded ? 'done' : due ? 'due' : ''}" title="${n.reminded ? '알림 완료' : '알림 예정'}">${ALARM}${fmtRemind(n.remind_at)}</span>` : '';
  return `<button type="button" class="sm-note" data-note-edit title="메모 / 알림 편집">${alarm}${n.body ? `<span class="sm-note-text">${esc(n.body)}</span>` : ''}</button>`;
}

// Editor modal. Resolves with the server's note list after saving, or null when cancelled.
export function openNoteEditor(mid, note) {
  return new Promise((resolve) => {
    let preset = note?.remind_at ? 'custom' : 'none';
    const body = document.createElement('div');
    body.className = 'sn-form';
    body.innerHTML = `
      <label class="sn-label">메모</label>
      <textarea class="input sn-text" rows="5" maxlength="2000">${esc(note?.body || '')}</textarea>
      <label class="sn-label">알림</label>
      <div class="sk-seg seg-slide sn-seg" role="radiogroup" aria-label="알림">${PRESETS.map(([k, t]) => `<button type="button" role="radio" data-preset="${k}">${t}</button>`).join('')}</div>
      <div class="sn-custom"></div>
      <div class="sn-when"></div>`;
    const foot = document.createElement('div');
    foot.className = 'sn-foot';
    foot.innerHTML = `${note ? '<button class="btn ghost danger" data-del>삭제</button>' : ''}<span class="grow"></span><button class="btn" data-close>취소</button><button class="btn primary" data-ok>저장</button>`;
    let done = false;
    const m = modal({ title: '메모 / 알림', body, foot, size: 'mid', onClose: () => { if (!done) resolve(null); } });
    const text = body.querySelector('.sn-text'), custom = body.querySelector('.sn-custom'), when = body.querySelector('.sn-when');
    const picker = dateTimePicker(note?.remind_at ? new Date(note.remind_at) : at(1, 9), () => sync());
    custom.appendChild(picker.el);
    const value = () => preset === 'custom' ? picker.get() : PRESETS.find(p => p[0] === preset)[2]();
    const sync = () => {
      body.querySelectorAll('[data-preset]').forEach(b => { const on = b.dataset.preset === preset; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
      custom.hidden = preset !== 'custom';
      const v = value();
      when.textContent = v ? `${fmtRemind(v.toISOString())}에 알림` : '';
    };
    body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-preset]'); if (!b) return;
      // switching to 직접 입력 starts from the time that was picked last
      if (b.dataset.preset === 'custom' && preset !== 'custom' && preset !== 'none') picker.set(value());
      preset = b.dataset.preset; sync();
    });
    sync();
    setTimeout(() => text.focus(), 40);
    const save = async (payload) => {
      try {
        const r = await api.put(`/slack/notes/${mid}`, payload);
        done = true; m.close(); resolve(r.notes);
      } catch (e) { toastError(e); }
    };
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) foot.querySelector('[data-ok]').click(); });
    foot.querySelector('[data-ok]').onclick = () => {
      const v = value();
      if (preset === 'custom' && !v) return toast('알림 시각을 입력하세요.', 'error');
      const unchanged = v && note?.remind_at && Math.floor(+new Date(note.remind_at) / 60000) === Math.floor(+v / 60000);
      if (v && v <= new Date() && !unchanged) return toast('알림 시각은 지금 이후여야 합니다.', 'error');
      save({ body: text.value, remind_at: v ? v.toISOString() : null });
    };
    foot.querySelector('[data-del]')?.addEventListener('click', () => save({ body: '', remind_at: null }));
  });
}

// ---------------------------------------------------------------- custom date + time picker
// Month calendar (past days disabled) + 24h time with steppers, typing and quick times. onChange(Date) on every change.
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const CHEV_L = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
const CHEV_R = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
const UP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>';
const DOWN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const QUICK_TIMES = ['09:00', '10:00', '12:00', '14:00', '16:00', '18:00'];

export function dateTimePicker(initial, onChange) {
  let sel = new Date(initial); sel.setSeconds(0, 0);
  let view = new Date(sel.getFullYear(), sel.getMonth(), 1);
  const box = document.createElement('div');
  box.className = 'dtp';
  box.innerHTML = `
    <div class="dtp-cal">
      <div class="dtp-head"><button type="button" class="dtp-nav" data-mon="-1" aria-label="이전 달">${CHEV_L}</button><b class="dtp-title"></b><button type="button" class="dtp-nav" data-mon="1" aria-label="다음 달">${CHEV_R}</button></div>
      <div class="dtp-week">${WEEK.map((w, i) => `<span class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</span>`).join('')}</div>
      <div class="dtp-days"></div>
    </div>
    <div class="dtp-time">
      <div class="dtp-clock">
        <div class="dtp-unit"><button type="button" data-t="h" data-d="1" aria-label="1시간 늘리기">${UP}</button><input data-in="h" inputmode="numeric" maxlength="2" aria-label="시"><button type="button" data-t="h" data-d="-1" aria-label="1시간 줄이기">${DOWN}</button></div>
        <span class="dtp-colon">:</span>
        <div class="dtp-unit"><button type="button" data-t="m" data-d="5" aria-label="5분 늘리기">${UP}</button><input data-in="m" inputmode="numeric" maxlength="2" aria-label="분"><button type="button" data-t="m" data-d="-5" aria-label="5분 줄이기">${DOWN}</button></div>
      </div>
      <div class="dtp-quick">${QUICK_TIMES.map(t => `<button type="button" data-qt="${t}">${t}</button>`).join('')}</div>
    </div>`;
  const days = box.querySelector('.dtp-days'), title = box.querySelector('.dtp-title');
  const hIn = box.querySelector('[data-in="h"]'), mIn = box.querySelector('[data-in="m"]');
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  const drawCal = (dir = 0) => {
    title.textContent = `${view.getFullYear()}년 ${view.getMonth() + 1}월`;
    const start = new Date(view); start.setDate(1 - view.getDay());
    let html = '';
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const cls = [d.getMonth() !== view.getMonth() && 'out', same(d, today) && 'today', same(d, sel) && 'sel', d < today && 'past', d.getDay() === 0 && 'sun', d.getDay() === 6 && 'sat'].filter(Boolean).join(' ');
      html += `<button type="button" class="${cls}" data-day="${d.getFullYear()}-${d.getMonth()}-${d.getDate()}" ${d < today ? 'disabled' : ''}>${d.getDate()}</button>`;
    }
    days.innerHTML = html;
    if (dir) days.animate([{ opacity: 0, transform: `translateX(${dir * 12}px)` }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
  };
  const drawTime = () => {
    if (document.activeElement !== hIn) hIn.value = pad(sel.getHours());
    if (document.activeElement !== mIn) mIn.value = pad(sel.getMinutes());
    box.querySelectorAll('[data-qt]').forEach(b => b.classList.toggle('on', b.dataset.qt === `${pad(sel.getHours())}:${pad(sel.getMinutes())}`));
  };
  const changed = () => { drawTime(); onChange?.(new Date(sel)); };

  box.addEventListener('click', (e) => {
    const nav = e.target.closest('[data-mon]');
    if (nav) { const d = Number(nav.dataset.mon); view = new Date(view.getFullYear(), view.getMonth() + d, 1); drawCal(d); return; }
    const day = e.target.closest('[data-day]');
    if (day && !day.disabled) {
      const [y, mo, d] = day.dataset.day.split('-').map(Number);
      sel.setFullYear(y, mo, d);
      if (mo !== view.getMonth()) { const dir = Math.sign(y * 12 + mo - (view.getFullYear() * 12 + view.getMonth())); view = new Date(y, mo, 1); drawCal(dir); } else drawCal();
      changed(); return;
    }
    const q = e.target.closest('[data-qt]');
    if (q) { const [h, m] = q.dataset.qt.split(':').map(Number); sel.setHours(h, m, 0, 0); changed(); }
  });
  // Steppers: click or hold to repeat. Minutes snap to the 5-minute grid; hours/minutes wrap around.
  const step = (t, d) => {
    if (t === 'h') sel.setHours((sel.getHours() + d + 24) % 24);
    else { const m = sel.getMinutes(); const next = d > 0 ? Math.floor(m / 5) * 5 + 5 : Math.ceil(m / 5) * 5 - 5; sel.setMinutes((next + 60) % 60); }
    changed();
  };
  let hold = null;
  const stop = () => { clearTimeout(hold); clearInterval(hold); hold = null; };
  box.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    e.preventDefault(); step(b.dataset.t, Number(b.dataset.d));
    hold = setTimeout(() => { hold = setInterval(() => step(b.dataset.t, Number(b.dataset.d)), 70); }, 380);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => box.addEventListener(ev, stop));
  // Typing: any hour 0-23 / minute 0-59; wheel over a field moves it by one.
  for (const [inp, t, max] of [[hIn, 'h', 23], [mIn, 'm', 59]]) {
    inp.addEventListener('input', () => {
      inp.value = inp.value.replace(/\D/g, '').slice(0, 2);
      if (inp.value === '') return;
      const v = Math.min(max, Number(inp.value));
      t === 'h' ? sel.setHours(v) : sel.setMinutes(v);
      changed();
    });
    inp.addEventListener('blur', drawTime);
    inp.addEventListener('focus', () => inp.select());
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const d = e.key === 'ArrowUp' ? 1 : -1; t === 'h' ? sel.setHours((sel.getHours() + d + 24) % 24) : sel.setMinutes((sel.getMinutes() + d + 60) % 60); changed(); }
    });
    inp.addEventListener('wheel', (e) => {
      e.preventDefault(); const d = e.deltaY < 0 ? 1 : -1;
      t === 'h' ? sel.setHours((sel.getHours() + d + 24) % 24) : sel.setMinutes((sel.getMinutes() + d + 60) % 60); changed();
    }, { passive: false });
  }
  drawCal(); drawTime();
  return {
    el: box,
    get: () => new Date(sel),
    set: (d) => { sel = new Date(d); sel.setSeconds(0, 0); view = new Date(sel.getFullYear(), sel.getMonth(), 1); drawCal(); drawTime(); },
  };
}
