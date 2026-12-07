// Slack-style messaging: channels, DMs, threads, reactions, files, slash commands.
import { starButton } from '../favorites.js';
import { api, fileUrl } from '../api.js';
import { store } from '../store.js';
import {
  $, $$, esc, el, modal, toast, toastError, confirmDialog, menu, pickUser, avatar, userName, md, fmtTime, fmtDay, fmtDateTime,
  fmtSize, ago, statusBadge, typeIcon, emojiPicker, hydrateIssueChips, popover, closePopover, reduceMotion, swapIn,
} from '../ui.js';
import { openCreateIssue } from './issue.js';
import { loadChannels, renderSidebar, go } from '../app.js';
import { getQuery, queryUpdater, navigate, buildHash } from '../router.js';

const GROUP_MS = 5 * 60 * 1000;
// Composer toolbar icons: crisp stroke SVG instead of emoji glyphs (which rendered squashed at small sizes)
const ctSvg = (d) => `<svg viewBox="0 0 20 20" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const CT_ICO = {
  clip: ctSvg('<path d="M15.5 9.2l-5.6 5.6a3.6 3.6 0 01-5.1-5.1l6-6a2.4 2.4 0 013.4 3.4l-6 6a1.2 1.2 0 01-1.7-1.7l5.5-5.5"/>'),
  smile: ctSvg('<circle cx="10" cy="10" r="7.2"/><path d="M7 11.8c.7 1 1.8 1.6 3 1.6s2.3-.6 3-1.6"/><path d="M7.4 7.9h.01M12.6 7.9h.01" stroke-width="2.2"/>'),
  at: ctSvg('<circle cx="10" cy="10" r="2.9"/><path d="M12.9 10v1.1a2.1 2.1 0 004.2 0V10a7.1 7.1 0 10-2.9 5.7"/>'),
  send: ctSvg('<path d="M3.5 10L16.5 3.8 13.2 16.4 9.6 11.2z"/><path d="M9.6 11.2l6.9-7.4"/>'),
};
// Formatting toolbar above the composer: wraps the selection in TeamHub markdown.
const FMT = [
  ['bold', '굵게', '<path d="M6 4h5a3 3 0 010 6H6zM6 10h6a3 3 0 010 6H6z"/>', '**', '**'],
  ['italic', '기울임', '<path d="M12 4H8.5M11.5 16H8M11 4l-2 12"/>', '_', '_'],
  ['strike', '취소선', '<path d="M4 10h12M13.5 6.5c-.4-1.4-1.8-2.5-3.6-2.5-2 0-3.6 1.1-3.6 2.7M6.5 13.5c.4 1.4 1.8 2.5 3.6 2.5 2 0 3.6-1.1 3.6-2.7"/>', '~~', '~~'],
  ['link', '링크', '<path d="M8.5 11.5l3-3M7.2 13.8l-1 1a2.6 2.6 0 01-3.7-3.7l2.6-2.6a2.6 2.6 0 013.7 0M12.8 6.2l1-1a2.6 2.6 0 013.7 3.7l-2.6 2.6a2.6 2.6 0 01-3.7 0"/>', '[', '](https://)'],
  ['list', '글머리 기호', '<path d="M8 5.5h8M8 10h8M8 14.5h8"/><circle cx="4.5" cy="5.5" r=".9"/><circle cx="4.5" cy="10" r=".9"/><circle cx="4.5" cy="14.5" r=".9"/>', '- ', ''],
  ['quote', '인용', '<path d="M4.5 4.5v11M8.5 6h7M8.5 10h7M8.5 14h5"/>', '> ', ''],
  ['code', '코드', '<path d="M7 6l-4 4 4 4M13 6l4 4-4 4"/>', '`', '`'],
  ['block', '코드 블록', '<rect x="3" y="3.5" width="14" height="13" rx="2"/><path d="M7.5 8.5L6 10l1.5 1.5M12.5 8.5L14 10l-1.5 1.5"/>', '```\n', '\n```'],
];
let reactBump = null; // last reaction I clicked — re-rendered button keeps its bounce

// ---------------------------------------------------------------- message rendering
function renderFiles(files) {
  if (!files?.length) return '';
  return `<div class="row wrap" style="gap:6px;margin-top:4px">${files.map(f => /^image\/(png|jpeg|gif|webp)$/.test(f.mime)
    ? `<a href="${fileUrl(f.id)}" target="_blank" rel="noopener"><img class="msg-img" src="${fileUrl(f.id)}" alt="${esc(f.name)}" loading="lazy"></a>`
    : `<a class="file-tile" href="${fileUrl(f.id)}" target="_blank" rel="noopener">📄 <span class="ellipsis">${esc(f.name)}</span><span class="faint">${fmtSize(f.size)}</span></a>`).join('')}</div>`;
}

function renderEmbed(m) {
  const meta = m.meta;
  if (!meta?.issue_key || (meta.type !== 'issue_share' && meta.type !== 'issue_event') || !meta.issue_id) return '';
  return `<div class="issue-card-embed" data-embed-key="${esc(meta.issue_key)}"><span class="faint small">불러오는 중… ${esc(meta.issue_key)}</span></div>`;
}

async function hydrateEmbeds(root) {
  for (const e of $$('[data-embed-key]:not([data-h])', root)) {
    e.dataset.h = '1';
    api.get(`/issues/key/${e.dataset.embedKey}`).then(i => {
      e.innerHTML = `<div class="row">${typeIcon(i.type)}<b class="mono small">${esc(i.key)}</b><span class="grow ellipsis"><b>${esc(i.title)}</b></span>${statusBadge(i.status)}</div>
        <div class="row small muted" style="margin-top:4px">${i.assignee_id ? avatar(i.assignee_id, 'sm') : ''}<span>${esc(userName(i.assignee_id))}</span><span>/</span><span>${esc(store.meta.PRIORITY_LABEL[i.priority])}</span><span>/</span><span>${esc(i.project_name)}</span></div>`;
      e.onclick = () => { location.hash = `#/issue/${i.key}`; };
    }).catch(() => { e.innerHTML = `<span class="faint small">${esc(e.dataset.embedKey)} — 이슈를 볼 수 없습니다.</span>`; });
  }
}

// Messages imported from Slack have no TeamHub author: name / avatar come from meta.slack.
const authorKey = (m) => m.user_id ?? `slack:${m.meta?.slack?.user || ''}`;
const slackAvatar = (s, size) => `<span class="avatar ${size}" style="background:#4a154b" title="${esc(s.name)}">${s.avatar ? `<img class="av-img" src="${esc(s.avatar)}" alt="" loading="lazy" draggable="false" referrerpolicy="no-referrer">` : esc((s.name || '?')[0])}</span>`;

function messageHtml(m, prev, { inThread = false } = {}) {
  const cont = prev && !prev.deleted && authorKey(prev) === authorKey(m) && m.kind === 'user' && prev.kind === 'user' &&
    new Date(m.created_at) - new Date(prev.created_at) < GROUP_MS && new Date(m.created_at).toDateString() === new Date(prev.created_at).toDateString();
  const sys = m.kind === 'system';
  const u = store.users.get(m.user_id);
  const sk = !m.user_id && m.meta?.slack;
  const reactions = m.reactions.length ? `<div class="reactions">${m.reactions.map(r => `<button class="reaction ${r.users.includes(store.me.id) ? 'mine' : ''} ${reactBump && reactBump.id === m.id && reactBump.emoji === r.emoji && Date.now() - reactBump.t < 800 ? 'bump' : ''}" data-react="${esc(r.emoji)}" title="${esc(r.users.map(userName).join(', '))}">${r.emoji} ${r.users.length}</button>`).join('')}<button class="reaction" data-act="react" title="반응 추가">＋</button></div>` : '';
  const thread = !inThread && m.reply_count ? `<div class="thread-link" data-act="thread">${m.reply_users.map(id => avatar(id, 'sm')).join('')}${(m.reply_slack || []).map(s => slackAvatar(s, 'sm')).join('')}<a>${m.reply_count}개의 댓글</a><span class="faint" style="font-weight:400">마지막 답글 ${ago(m.last_reply_at)}</span></div>` : '';
  const alsoNote = m.meta?.also_channel && !inThread ? '<div class="faint small">스레드에 답장함</div>' : '';
  const body = m.deleted ? '<span>메시지가 삭제되었습니다.</span>' : md(m.body);
  const actions = m.deleted ? '' : `<div class="actions">
      <button data-act="react" title="반응">😀</button>
      ${!inThread && !sys ? '<button data-act="thread" title="스레드에 답글">💬</button>' : ''}
      ${!sys && store.can('issue.create') ? '<button data-act="issue" title="이 메시지로 이슈 만들기">🧩</button>' : ''}
      <button data-act="more" title="더 보기">⋯</button></div>`;
  const cls = `msg ${cont ? 'cont' : ''} ${sys ? 'system' : ''} ${m.deleted ? 'deleted' : ''}`;
  if (cont) {
    return `<div class="${cls}" data-mid="${m.id}"><div class="gutter">${fmtTime(m.created_at).replace(/^오[전후] /, '')}</div><div class="grow" style="min-width:0">
      ${alsoNote}<div class="body md">${body}${m.edited_at ? ' <span class="edited">(편집됨)</span>' : ''}</div>${renderFiles(m.files)}${renderEmbed(m)}${reactions}${thread}</div>${actions}</div>`;
  }
  return `<div class="${cls}" data-mid="${m.id}">
    ${sys ? '<span class="avatar lg" style="background:linear-gradient(135deg,#6366f1,#ec4899)">⚙</span>' : sk ? slackAvatar(sk, 'lg') : avatar(u || m.user_id, 'lg')}
    <div class="grow" style="min-width:0">
      <div class="head"><span class="author" ${m.user_id ? `data-user="${m.user_id}"` : ''}>${sys ? 'TeamHub 봇' : esc(u?.display_name || sk?.name || '(알 수 없음)')}</span>${sk?.bot ? '<span class="app-tag">앱</span>' : ''}
        ${u?.title ? `<span class="faint small">${esc(u.title)}</span>` : ''}${m.pinned ? '<span class="small">📌</span>' : ''}<span class="time" title="${fmtDateTime(m.created_at)}">${fmtTime(m.created_at)}</span></div>
      ${alsoNote}<div class="body md">${body}${m.edited_at ? ' <span class="edited">(편집됨)</span>' : ''}</div>${renderFiles(m.files)}${renderEmbed(m)}${reactions}${thread}
    </div>${actions}</div>`;
}

// ---------------------------------------------------------------- composer
function createComposer({ channel, parentId = null, onEphemeral }) {
  const isThread = !!parentId;
  const placeholder = isThread ? '답글 보내기…' : `${channel.type === 'dm' ? store.channelLabel(channel) + '에게' : '#' + channel.name + '에'} 메시지 보내기  (/ 명령어, @ 멘션)`;
  const box = el(`<div class="composer"><div class="box" style="position:relative">
      <div class="fmt-bar" role="toolbar" aria-label="서식">${FMT.map(([k, label, d], i) => `${i === 3 || i === 4 || i === 6 ? '<span class="fmt-sep"></span>' : ''}<button type="button" class="fmt-btn" data-fmt="${k}" title="${label}" aria-label="${label}" tabindex="-1">${ctSvg(d)}</button>`).join('')}</div>
      <div class="files"></div>
      <textarea rows="1" placeholder="${esc(placeholder)}"></textarea>
      <div class="tools">
        ${store.can('file.upload') ? `<label class="ct-btn" data-tip="파일 첨부" aria-label="파일 첨부">${CT_ICO.clip}<input type="file" multiple hidden></label>` : ''}
        <button type="button" class="ct-btn" data-emoji data-tip="이모지" aria-label="이모지">${CT_ICO.smile}</button>
        <button type="button" class="ct-btn" data-mention data-tip="멘션 (@)" aria-label="멘션">${CT_ICO.at}</button>
        ${isThread ? '<label class="check small muted" style="margin-left:6px"><input type="checkbox" data-also> 채널에도 보내기</label>' : ''}
        <span class="grow"></span>
        <button type="button" class="send-btn" data-send aria-label="전송" title="전송">${CT_ICO.send}</button>
      </div></div><div class="typing"></div></div>`);
  const ta = $('textarea', box);
  $('.fmt-bar', box).onmousedown = (e) => e.preventDefault(); // keep the textarea selection
  $('.fmt-bar', box).onclick = (e) => {
    const b = e.target.closest('[data-fmt]'); if (!b) return;
    const [, , , pre, post] = FMT.find(f => f[0] === b.dataset.fmt);
    const { selectionStart: a, selectionEnd: z, value: v } = ta;
    const sel = v.slice(a, z);
    const line = pre.endsWith(' ') && !post; // list / quote: prefix every selected line
    const out = line ? (sel || '').split('\n').map(l => pre + l).join('\n') : pre + sel + post;
    ta.focus(); ta.setRangeText(out, a, z, sel ? 'select' : 'end');
    if (!sel && !line) ta.setSelectionRange(a + pre.length, a + pre.length);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const filesBox = $('.files', box);
  let files = [];
  const draftKey = `th_draft_${channel.id}_${parentId || 0}`;
  try { ta.value = sessionStorage.getItem(draftKey) || ''; } catch {}
  const autosize = () => { ta.style.height = 'auto'; ta.style.height = Math.min(200, ta.scrollHeight) + 'px'; };
  setTimeout(autosize);

  // Pending attachments: images show a thumbnail (local preview while uploading, then the stored file).
  const isImg = (f) => /^image\/(png|jpeg|gif|webp)$/.test(f.mime || f.type || '');
  const drawFiles = () => {
    filesBox.innerHTML = files.map((f, i) => {
      const src = f.preview || (f.id && isImg(f) ? fileUrl(f.id) : '');
      return src
        ? `<span class="att-tile img ${f.uploading ? 'busy' : ''}" title="${esc(f.name)}"><img src="${src}" alt="${esc(f.name)}">${f.uploading ? '<span class="att-spin" aria-label="올리는 중"></span>' : ''}<button type="button" class="att-x" data-rmfile="${i}" aria-label="${esc(f.name)} 빼기">✕</button></span>`
        : `<span class="att-tile ${f.uploading ? 'busy' : ''}" title="${esc(f.name)}"><span class="att-ico">${f.uploading ? '⏳' : '📄'}</span><span class="att-meta"><span class="ellipsis">${esc(f.name)}</span>${f.size ? `<span class="faint">${fmtSize(f.size)}</span>` : ''}</span><button type="button" class="att-x" data-rmfile="${i}" aria-label="${esc(f.name)} 빼기">✕</button></span>`;
    }).join('');
    filesBox.style.padding = files.length ? '8px 8px 0' : '0';
  };
  filesBox.onclick = (e) => {
    const b = e.target.closest('[data-rmfile]'); if (!b) return;
    const [f] = files.splice(Number(b.dataset.rmfile), 1);
    if (f?.preview) URL.revokeObjectURL(f.preview);
    drawFiles();
  };
  async function upload(list) {
    list = [...list];
    if (!list.length) return;
    if (!store.can('file.upload')) return toast('파일 업로드 권한이 없습니다.', 'error');
    const fd = new FormData();
    const placeholders = list.map(f => ({ name: f.name, size: f.size, mime: f.type, uploading: true, preview: isImg(f) ? URL.createObjectURL(f) : '' }));
    files.push(...placeholders); drawFiles();
    list.forEach(f => fd.append('files', f));
    try {
      const res = await api('POST', '/files', fd);
      files = files.filter(f => !placeholders.includes(f)).concat(res);
    } catch (e) { files = files.filter(f => !placeholders.includes(f)); toastError(e); }
    placeholders.forEach(p => p.preview && URL.revokeObjectURL(p.preview));
    drawFiles();
    ta.focus();
  }
  // Files on the clipboard: screenshots often arrive only as items (no .files) and all as "image.png",
  // so read items too and give pasted images a timestamped name.
  const clipFiles = (dt) => {
    let list = [...(dt?.files || [])];
    if (!list.length) list = [...(dt?.items || [])].filter(it => it.kind === 'file').map(it => it.getAsFile()).filter(Boolean);
    const stamp = new Date(), pad = (n) => String(n).padStart(2, '0');
    const base = `붙여넣은 이미지 ${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}-${pad(stamp.getMinutes())}-${pad(stamp.getSeconds())}`;
    return list.map((f, i) => (/^image\//.test(f.type) && (!f.name || /^image\.\w+$/i.test(f.name))
      ? new File([f], `${base}${list.length > 1 ? ` (${i + 1})` : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })
      : f));
  };
  const onPaste = (e) => { const fl = clipFiles(e.clipboardData); if (fl.length) { e.preventDefault(); upload(fl); } };
  $('input[type=file]', box)?.addEventListener('change', (e) => { upload(e.target.files); e.target.value = ''; });
  ta.addEventListener('paste', onPaste);
  // The channel composer also takes a paste made anywhere in the chat (focus on a message, not in another field).
  const onDocPaste = (e) => {
    if (parentId || !box.isConnected || e.defaultPrevented || ta === document.activeElement) return;
    if (e.target.closest?.('input, textarea, [contenteditable], .modal-backdrop, .thread-panel')) return;
    if (!e.target.closest?.('.chat')) return;
    onPaste(e);
  };
  document.addEventListener('paste', onDocPaste);
  // Drag & drop: highlight the box while files hover over it.
  const boxEl = $('.box', box) || box;
  let dragDepth = 0;
  box.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; boxEl.classList.add('drag'); } });
  box.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; boxEl.classList.remove('drag'); } });
  box.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  box.addEventListener('drop', (e) => { dragDepth = 0; boxEl.classList.remove('drag'); if (e.dataTransfer?.files.length) { e.preventDefault(); upload(e.dataTransfer.files); } });

  const send = async () => {
    const body = ta.value;
    if (!body.trim() && !files.length) return;
    if (files.some(f => f.uploading)) return toast('파일 업로드 중입니다.');
    const payload = { body, parent_id: parentId, file_ids: files.map(f => f.id), also_channel: !!$('[data-also]', box)?.checked };
    ta.value = ''; files = []; drawFiles(); autosize(); hideAc();
    try { sessionStorage.removeItem(draftKey); } catch {}
    try {
      const r = await api.post(`/channels/${channel.id}/messages`, payload);
      if (r.ephemeral) onEphemeral?.(r.ephemeral);
    } catch (e) { toastError(e); ta.value = body; autosize(); }
  };
  $('[data-send]', box).onclick = send;
  $('[data-emoji]', box).onclick = (e) => emojiPicker(e.currentTarget, (em) => { insert(em); });
  $('[data-mention]', box).onclick = () => { insert('@'); showAc(); };
  const insert = (text) => {
    const s = ta.selectionStart, e = ta.selectionEnd;
    ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
    ta.selectionStart = ta.selectionEnd = s + text.length; ta.focus(); autosize();
  };

  // ---- autocomplete for @user, #channel, /command
  let ac = null, acItems = [], acSel = 0, acToken = null;
  const COMMANDS = [['/issue', '제목 — 이슈 만들기 (연동 프로젝트)'], ['/status', '키 상태 — 이슈 상태 변경'], ['/assign', '키 @아이디 — 담당자 지정'], ['/my', '내 미완료 이슈 보기'], ['/topic', '내용 — 채널 주제 변경'], ['/help', '명령어 도움말']];
  function hideAc() { ac?.remove(); ac = null; acItems = []; }
  function showAc() {
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);
    let m;
    if ((m = before.match(/(?:^|\s)@([\w.-]*)$/))) {
      const q = m[1].toLowerCase();
      acToken = { start: pos - m[1].length - 1, end: pos };
      acItems = [...store.users.values()].filter(u => u.active && (u.username.toLowerCase().includes(q) || u.display_name.toLowerCase().includes(q))).slice(0, 8)
        .map(u => ({ html: `${avatar(u, 'sm', true)} <b>${esc(u.display_name)}</b> <span class="faint small">@${esc(u.username)}</span>`, value: `@${u.username} ` }));
      if (channel.type !== 'dm' && 'channel'.startsWith(q)) acItems.push({ html: '📣 <b>@channel</b> <span class="faint small">채널 전체에 알림</span>', value: '@channel ' });
    } else if ((m = before.match(/(?:^|\s)#([\w가-힣.-]*)$/))) {
      const q = m[1].toLowerCase();
      acToken = { start: pos - m[1].length - 1, end: pos };
      acItems = [...store.channels.values()].filter(c => c.type !== 'dm' && c.name.includes(q)).slice(0, 8).map(c => ({ html: `# <b>${esc(c.name)}</b>`, value: `#${c.name} ` }));
    } else if ((m = before.match(/^\/(\w*)$/)) && !isThread) {
      acToken = { start: 0, end: pos };
      acItems = COMMANDS.filter(([c]) => c.startsWith('/' + m[1])).map(([c, d]) => ({ html: `<b class="mono">${c}</b> <span class="faint small">${esc(d)}</span>`, value: c + ' ' }));
    } else { hideAc(); return; }
    if (!acItems.length) { hideAc(); return; }
    acSel = 0;
    if (!ac) { ac = el('<div class="autocomplete"></div>'); $('.box', box).appendChild(ac); ac.onmousedown = (e) => { e.preventDefault(); const o = e.target.closest('[data-i]'); if (o) pickAc(Number(o.dataset.i)); }; }
    ac.innerHTML = acItems.map((it, i) => `<div class="opt ${i === acSel ? 'sel' : ''}" data-i="${i}">${it.html}</div>`).join('');
  }
  function pickAc(i) {
    const it = acItems[i]; if (!it) return;
    ta.value = ta.value.slice(0, acToken.start) + it.value + ta.value.slice(acToken.end);
    ta.selectionStart = ta.selectionEnd = acToken.start + it.value.length;
    hideAc(); ta.focus();
  }
  let lastTyping = 0;
  ta.addEventListener('input', () => {
    autosize(); showAc();
    try { sessionStorage.setItem(draftKey, ta.value); } catch {}
    if (Date.now() - lastTyping > 2000 && ta.value.trim()) { lastTyping = Date.now(); store.socket?.emit('typing', { channel_id: channel.id, parent_id: parentId }); }
  });
  ta.addEventListener('blur', () => setTimeout(hideAc, 150));
  ta.addEventListener('keydown', (e) => {
    if (ac && acItems.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); acSel = (acSel + (e.key === 'ArrowDown' ? 1 : -1) + acItems.length) % acItems.length; $$('.opt', ac).forEach((o, i) => o.classList.toggle('sel', i === acSel)); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickAc(acSel); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideAc(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    if (e.key === 'ArrowUp' && !ta.value) box.dispatchEvent(new CustomEvent('edit-last', { bubbles: true }));
  });

  // typing indicator
  const typers = new Map();
  const typingEl = $('.typing', box);
  const drawTyping = () => {
    const names = [...typers.keys()].map(userName);
    typingEl.textContent = names.length ? `${names.slice(0, 3).join(', ')}님이 입력 중…` : '';
  };
  const off = store.on('typing', (d) => {
    if (d.channel_id !== channel.id || (d.parent_id || null) !== parentId || d.user_id === store.me.id) return;
    clearTimeout(typers.get(d.user_id)); typers.set(d.user_id, setTimeout(() => { typers.delete(d.user_id); drawTyping(); }, 4000)); drawTyping();
  });
  const offMsg = store.on('message:new', (m) => { if (m.channel_id === channel.id && typers.has(m.user_id)) { clearTimeout(typers.get(m.user_id)); typers.delete(m.user_id); drawTyping(); } });
  box.destroy = () => { off(); offMsg(); document.removeEventListener('paste', onDocPaste); files.forEach(f => f.preview && URL.revokeObjectURL(f.preview)); };
  box.focus = () => ta.focus();
  return box;
}

// ---------------------------------------------------------------- message actions (shared by main list and thread)
function bindMessageActions(container, getMsg, { channel, openThread }) {
  container.addEventListener('click', async (e) => {
    const msgEl = e.target.closest('[data-mid]');
    if (!msgEl) return;
    const m = getMsg(Number(msgEl.dataset.mid));
    if (!m) return;
    const author = e.target.closest('.author[data-user]');
    if (author) { import('./profile.js').then(v => v.openUserCard(Number(author.dataset.user), author)); return; }
    const react = e.target.closest('[data-react]');
    if (react) {
      reactBump = { id: m.id, emoji: react.dataset.react, t: Date.now() };
      react.classList.remove('bump'); void react.offsetWidth; react.classList.add('bump');
      api.post(`/channels/${channel.id}/messages/${m.id}/reactions`, { emoji: react.dataset.react }).catch(toastError); return;
    }
    const actEl = e.target.closest('[data-act]');
    if (!actEl) return;
    const act = actEl.dataset.act;
    if (act === 'react') emojiPicker(actEl, (em) => (reactBump = { id: m.id, emoji: em, t: Date.now() }) && api.post(`/channels/${channel.id}/messages/${m.id}/reactions`, { emoji: em }).catch(toastError));
    if (act === 'thread') openThread?.(m.parent_id || m.id);
    if (act === 'issue') openCreateIssue({ title: m.body.split('\n')[0].slice(0, 120), fromMessage: m });
    if (act === 'more') {
      const mine = m.user_id === store.me.id;
      const canDel = mine || store.can('message.delete_any') || channel.access?.manage;
      menu(actEl, [
        mine && m.kind === 'user' && { label: '메시지 편집', icon: '✎', onClick: () => editMessage(msgEl, m, channel) },
        { label: m.pinned ? '고정 해제' : '채널에 고정', icon: '📌', onClick: () => api.patch(`/channels/${channel.id}/messages/${m.id}`, { pinned: !m.pinned }).catch(toastError) },
        { label: '링크 복사', icon: '🔗', onClick: () => { navigator.clipboard?.writeText(`${location.origin}/#/channel/${channel.id}/${m.parent_id || m.id}`); toast('복사되었습니다.', 'ok'); } },
        m.body && { label: '텍스트 복사', icon: '📋', onClick: () => { navigator.clipboard?.writeText(m.body); toast('복사되었습니다.', 'ok'); } },
        store.can('issue.create') && m.kind === 'user' && { label: '이 메시지로 이슈 만들기', icon: '🧩', onClick: () => openCreateIssue({ title: m.body.split('\n')[0].slice(0, 120), fromMessage: m }) },
        canDel && { sep: true },
        canDel && { label: '메시지 삭제', icon: '🗑', danger: true, onClick: async () => {
          if (await confirmDialog('이 메시지를 삭제할까요?', { danger: true, okText: '삭제' })) api.del(`/channels/${channel.id}/messages/${m.id}`).catch(toastError);
        } },
      ].filter(Boolean), { align: 'right' });
    }
  });
}

function editMessage(msgEl, m, channel) {
  const body = $('.body', msgEl);
  body.innerHTML = `<textarea class="input" rows="3">${esc(m.body)}</textarea><div class="row small" style="margin-top:4px"><button class="btn primary sm" data-s>저장</button><button class="btn sm" data-c>취소</button></div>`;
  const ta = $('textarea', body); ta.focus(); ta.selectionStart = ta.value.length;
  const done = () => { body.innerHTML = md(m.body); hydrateIssueChips(body); };
  const save = async () => { if (ta.value.trim() && ta.value !== m.body) await api.patch(`/channels/${channel.id}/messages/${m.id}`, { body: ta.value }).catch(toastError); else done(); };
  $('[data-s]', body).onclick = save; $('[data-c]', body).onclick = done;
  ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } if (e.key === 'Escape') { e.stopPropagation(); done(); } };
}

// ---------------------------------------------------------------- channel view
export async function renderChannel(root, id, focusMsgId) {
  const cid = Number(id);
  let channel = await api.get(`/channels/${cid}`);
  if (!channel.is_member) store.socket?.emit('channel:watch', cid);
  store.currentChannelId = cid;
  if (store.channels.has(cid)) { const c = store.channels.get(cid); c.unread = 0; c.mentions = 0; }
  renderSidebar();

  let messages = [];
  let hasMore = true;
  let loadingOlder = false;
  let threadId = null;
  let threadState = null;
  const lastReadAtOpen = channel.last_read_id;

  root.innerHTML = `<div class="chat">
    <div class="chat-main">
      <div class="chat-head"></div>
      <div class="messages" data-list></div>
      <div data-composer></div>
    </div>
    <div data-thread class="hidden thread-panel"></div>
  </div>`;
  const list = $('[data-list]', root);
  const head = $('.chat-head', root);
  const threadBox = $('[data-thread]', root);

  function drawHead() {
    const label = store.channelLabel(channel);
    const p = channel.project;
    head.innerHTML = `
      <div class="grow ch-title" style="min-width:0"><div class="row"><h3 class="ellipsis">${channel.type === 'dm' ? '✉ ' : channel.type === 'private' ? '🔒 ' : '# '}${esc(label)}</h3>
        ${channel.archived ? '<span class="pill">보관됨</span>' : ''}${p ? `<a class="pill" href="#/project/${p.id}/board" title="연동된 프로젝트">🧩 ${esc(p.key)} 보드</a>` : ''}${channel.topic ? `<span class="topic ellipsis">${esc(channel.topic)}</span>` : ''}</div></div>
      ${channel.pinned?.length ? `<button class="btn sm ghost" data-h="pins">📌 ${channel.pinned.length}</button>` : ''}
      ${starButton('channel', channel.id, { cls: 'btn sm ghost icon' })}
      ${channel.type !== 'dm' ? '<button class="btn sm ghost icon" data-h="menu">⋯</button>' : ''}`;
  }

  // ---- list rendering
  function drawList({ keepScroll = false, scrollBottom = false } = {}) {
    const prevH = list.scrollHeight, prevTop = list.scrollTop;
    let html = hasMore ? '<div class="empty small" data-older>이전 메시지 불러오는 중…</div>' : `<div class="ch-start" style="padding:20px 20px 8px"><h2>${channel.type === 'dm' ? '✉ ' : '# '}${esc(store.channelLabel(channel))}</h2>${channel.type !== 'dm' && channel.topic ? `<div class="muted">${esc(channel.topic)}</div>` : ''}</div>`;
    let prev = null;
    let unreadShown = false;
    for (const m of messages) {
      if (!prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString()) { html += `<div class="day-divider"><span>${fmtDay(m.created_at)}</span></div>`; prev = null; }
      if (!unreadShown && lastReadAtOpen && m.id > lastReadAtOpen && m.user_id !== store.me.id && channel.is_member) { html += '<div class="unread-divider"><span>새 메시지</span></div>'; unreadShown = true; prev = null; }
      html += messageHtml(m, prev);
      prev = m;
    }
    html += '<div data-ephemeral></div>';
    list.innerHTML = html;
    markThreadParent?.();
    hydrateIssueChips(list); hydrateEmbeds(list);
    if (scrollBottom) list.scrollTop = list.scrollHeight;
    else if (keepScroll) list.scrollTop = list.scrollHeight - prevH + prevTop;
  }
  const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 120;

  async function loadInitial() {
    const r = await api.get(`/channels/${cid}/messages${focusMsgId ? `?around=${focusMsgId}` : '?limit=50'}`);
    messages = r.messages; hasMore = r.has_more;
    drawList({ scrollBottom: !focusMsgId });
    if (focusMsgId) {
      const target = $(`[data-mid="${focusMsgId}"]`, list);
      if (target) { target.scrollIntoView({ block: 'center' }); target.classList.add('highlight'); setTimeout(() => target.classList.remove('highlight'), 2500); }
      const fm = messages.find(x => x.id === Number(focusMsgId));
      if (fm?.reply_count) showThread(fm.id);
      else if (!fm) showThread(Number(focusMsgId)); // a reply: open its thread
    } else if (lastReadAtOpen && channel.is_member) {
      const div = $('.unread-divider', list);
      if (div && div.offsetTop < list.scrollHeight - list.clientHeight) div.scrollIntoView({ block: 'center' });
    }
  }
  async function loadOlder() {
    if (!hasMore || loadingOlder || !messages.length) return;
    loadingOlder = true;
    try {
      const r = await api.get(`/channels/${cid}/messages?before=${messages[0].id}&limit=50`);
      messages = [...r.messages, ...messages]; hasMore = r.has_more;
      drawList({ keepScroll: true });
    } finally { loadingOlder = false; }
  }
  list.addEventListener('scroll', () => { if (list.scrollTop < 200) loadOlder(); });

  const markRead = () => {
    if (!channel.is_member || !messages.length || document.hidden) return;
    api.post(`/channels/${cid}/read`, { message_id: messages.at(-1).id }).catch(() => {});
    const c = store.channels.get(cid); if (c) { c.unread = 0; c.mentions = 0; }
  };

  // ---- composer / join bar
  let composer = null;
  function drawComposer() {
    composer?.destroy?.();
    const slot = $('[data-composer]', root);
    if (channel.archived) { slot.innerHTML = '<div class="composer"><div class="card card-body muted" style="text-align:center">📦 보관된 채널입니다. 읽기만 가능합니다.</div></div>'; return; }
    if (!channel.is_member && channel.type === 'public') {
      slot.innerHTML = `<div class="composer"><div class="card card-body row" style="justify-content:center">#${esc(channel.name)} 채널을 미리 보는 중입니다. <button class="btn primary" data-join>채널 참여</button></div></div>`;
      $('[data-join]', slot).onclick = async () => {
        try { channel = { ...channel, ...(await api.post(`/channels/${cid}/join`)) }; channel.is_member = true; store.channels.set(cid, channel); renderSidebar(); drawComposer(); }
        catch (e) { toastError(e); }
      };
      return;
    }
    if (!store.can('message.post')) { slot.innerHTML = '<div class="composer"><div class="card card-body muted" style="text-align:center">🔒 메시지 작성 권한이 없습니다.</div></div>'; return; }
    composer = createComposer({ channel, onEphemeral: showEphemeral });
    slot.innerHTML = ''; slot.appendChild(composer);
    setTimeout(() => composer.focus(), 50);
  }
  function showEphemeral(text) {
    const e = $('[data-ephemeral]', list);
    e.innerHTML = `<div class="ephemeral"><span class="faint small">🤖 나에게만 표시</span><button class="btn ghost sm" style="position:absolute;right:4px;top:4px" onclick="this.parentElement.remove()">✕</button><div>${md(text)}</div></div>`;
    list.scrollTop = list.scrollHeight;
  }

  // ---- thread panel
  async function showThread(parentId) {
    if (threadId === parentId && threadState) return;
    threadId = parentId;
    // Load first, then show: the panel appears once, already filled (no "loading" flash, no second pop-in).
    let data;
    try { data = await api.get(`/channels/${cid}/messages/${parentId}/thread`); }
    catch (e) { if (threadId === parentId) { threadBox.classList.add('hidden'); threadId = null; } toastError(e); return; }
    if (threadId !== parentId) return; // another thread was opened meanwhile
    threadState = data;
    threadBox._composer?.destroy?.(); threadBox._composer = null;
    clearTimeout(threadBox._t); threadBox.classList.remove('hidden', 'leaving');
    threadBox.innerHTML = `<div class="chat-head"><h3 class="grow">스레드 <span class="faint small" style="font-weight:400">${channel.type === 'dm' ? '' : '#' + esc(channel.name)}</span></h3><button class="btn ghost icon" data-close-thread>✕</button></div>
      <div class="messages" data-tlist></div><div data-tcomposer></div>`;
    drawThread();
    if (channel.is_member && store.can('message.post') && !channel.archived) {
      const c = createComposer({ channel, parentId, onEphemeral: (t) => toast(t) });
      $('[data-tcomposer]', threadBox).appendChild(c);
      threadBox._composer = c;
      setTimeout(() => c.focus(), 50);
    }
    $('[data-close-thread]', threadBox).onclick = closeThread;
  }
  function drawThread() {
    const tl = $('[data-tlist]', threadBox); if (!tl || !threadState) return;
    const { parent, replies } = threadState;
    let html = messageHtml(parent, null, { inThread: true });
    html += `<div class="reply-divider"><span>${replies.length}개의 댓글</span></div>`;
    let prev = null;
    for (const r of replies) { html += messageHtml(r, prev, { inThread: true }); prev = r; }
    tl.innerHTML = html;
    markThreadParent();
    hydrateIssueChips(tl); hydrateEmbeds(tl);
    tl.scrollTop = tl.scrollHeight;
  }
  function markThreadParent() { list.querySelectorAll('.msg.thread-open').forEach(x => x.classList.remove('thread-open')); if (threadId) list.querySelector(`.msg[data-mid="${threadId}"]`)?.classList.add('thread-open'); }
  function hideThread() {
    threadBox._composer?.destroy?.(); threadBox._composer = null; threadId = null; threadState = null;
    markThreadParent();
    clearTimeout(threadBox._t);
    const finish = () => { if (threadId) return; threadBox.classList.remove('leaving'); threadBox.classList.add('hidden'); threadBox.innerHTML = ''; };
    if (threadBox.classList.contains('hidden') || reduceMotion()) return finish();
    threadBox.classList.add('leaving'); // slide out, then hide
    threadBox._t = setTimeout(finish, 200);
  }
  // Thread open/close is a URL change (#/channel/:id?thread=:pid) so back/forward toggles it.
  let currentFocus = focusMsgId;
  function openThread(parentId) { currentFocus = undefined; navigate(buildHash(`#/channel/${cid}`, { thread: parentId }), { silent: true }); showThread(parentId); }
  function closeThread() { currentFocus = undefined; navigate(`#/channel/${cid}`, { silent: true }); hideThread(); }

  const findMsg = (mid) => messages.find(x => x.id === mid) || (threadState && (threadState.parent.id === mid ? threadState.parent : threadState.replies.find(x => x.id === mid)));
  bindMessageActions(list, findMsg, { channel, openThread });
  bindMessageActions(threadBox, findMsg, { channel, openThread });
  root.addEventListener('edit-last', () => {
    const last = [...messages].reverse().find(m => m.user_id === store.me.id && !m.deleted && m.kind === 'user');
    const elx = last && $(`[data-mid="${last.id}"]`, list);
    if (elx) editMessage(elx, last, channel);
  });

  // ---- header actions
  head.addEventListener('click', (e) => {
    const b = e.target.closest('[data-h]'); if (!b) return;
    if (b.dataset.h === 'pins') {
      menu(b, channel.pinned.map(p => ({ html: `<div style="max-width:360px;white-space:normal"><b>${esc(userName(p.user_id))}</b> <span class="faint small">${fmtDateTime(p.created_at)}</span><div class="small ellipsis">${esc(p.body.slice(0, 120))}</div></div>`, onClick: () => go(`#/channel/${cid}/${p.id}`) })), { align: 'right' });
    }
    if (b.dataset.h === 'menu') {
      const acc = channel.access;
      menu(b, [
        { label: '채널 정보 / 설정', icon: 'ℹ️', onClick: () => openChannelSettings(channel, refresh) },
        { label: '멤버 초대', icon: '➕', onClick: () => openInvite(channel, refresh) },
        store.can('issue.create') && { label: '이슈 만들기', icon: '🧩', onClick: () => openCreateIssue({}) },
        channel.is_member && channel.name !== 'general' && { sep: true },
        channel.is_member && channel.name !== 'general' && { label: '채널 나가기', icon: '🚪', danger: true, onClick: async () => {
          if (!await confirmDialog(`#${channel.name} 채널을 나갈까요?`, { okText: '나가기' })) return;
          await api.post(`/channels/${cid}/leave`).catch(toastError); store.channels.delete(cid); renderSidebar(); go('#/');
        } },
        acc.manage && channel.name !== 'general' && { label: channel.archived ? '보관 해제' : '채널 보관', icon: '📦', onClick: async () => { await api.patch(`/channels/${cid}`, { archived: !channel.archived }).catch(toastError); refresh(); } },
      ].filter(Boolean), { align: 'right' });
    }
  });

  async function refresh() {
    channel = await api.get(`/channels/${cid}`);
    if (store.channels.has(cid)) store.channels.set(cid, { ...store.channels.get(cid), ...channel, unread: 0, mentions: 0 });
    drawHead(); drawComposer(); renderSidebar();
  }

  // ---- realtime
  const offs = [
    store.on('message:new', (m) => {
      if (m.channel_id !== cid) return;
      if (m.parent_id) {
        if (threadId === m.parent_id && threadState && !threadState.replies.some(r => r.id === m.id)) { threadState.replies.push(m); drawThread(); }
        if (!m.meta?.also_channel) return;
      }
      if (messages.some(x => x.id === m.id)) return;
      const stick = nearBottom() || m.user_id === store.me.id;
      const eph = $('[data-ephemeral]', list)?.innerHTML;
      const prev = messages.at(-1);
      messages.push(m);
      // append without full redraw
      const html = (prev && new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString() ? `<div class="day-divider">${fmtDay(m.created_at)}</div>` : '') + messageHtml(m, prev);
      const anchor = $('[data-ephemeral]', list);
      anchor.insertAdjacentHTML('beforebegin', html);
      hydrateIssueChips(list); hydrateEmbeds(list);
      if (stick) list.scrollTop = list.scrollHeight;
      if (document.hasFocus()) markRead();
      void eph;
    }),
    store.on('message:updated', (m) => {
      if (m.channel_id !== cid) return;
      const k = messages.findIndex(x => x.id === m.id);
      if (k >= 0) {
        messages[k] = m;
        const old = $(`[data-mid="${m.id}"]`, list);
        if (old) { const n = el(messageHtml(m, messages[k - 1])); old.replaceWith(n); hydrateIssueChips(n); hydrateEmbeds(n); }
      }
      if (threadState) {
        if (threadState.parent.id === m.id) threadState.parent = m;
        const j = threadState.replies.findIndex(x => x.id === m.id);
        if (j >= 0) threadState.replies[j] = m;
        if (threadState.parent.id === m.id || j >= 0) drawThread();
      }
    }),
    store.on('channel:updated', (ch) => { if (ch.id === cid) { channel = { ...channel, ...ch }; drawHead(); } }),
    store.on('presence', () => drawHead()),
  ];
  const onFocus = () => markRead();
  window.addEventListener('focus', onFocus);
  // Esc closes the open thread panel — unless something on top of it (modal, popover, autocomplete,
  // message edit) already handled the key, or an IME composition is in progress.
  const onEsc = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !threadId) return;
    if (document.querySelector('.modal-backdrop:not(.leaving), .popover:not(.leaving)')) return;
    e.preventDefault();
    closeThread();
    [...root.querySelectorAll('textarea')].find(t => !t.closest('[data-thread]'))?.focus({ preventScroll: true }); // back to the channel composer
  };
  document.addEventListener('keydown', onEsc);

  drawHead();
  drawComposer();
  await loadInitial();
  markRead();
  const qThread = Number(getQuery().get('thread'));
  if (!focusMsgId && qThread) showThread(qThread);

  const cleanup = () => {
    offs.forEach(f => f()); window.removeEventListener('focus', onFocus); document.removeEventListener('keydown', onEsc);
    composer?.destroy?.(); threadBox._composer?.destroy?.();
    store.currentChannelId = null;
  };
  cleanup.update = ([ncid, nfocus], qs) => {
    if (Number(ncid) !== cid || (nfocus && nfocus !== currentFocus)) return false;
    currentFocus = nfocus;
    const t = Number(qs.get('thread'));
    if (t) showThread(t); else if (!nfocus) hideThread();
    return true;
  };
  return cleanup;
}

// ---------------------------------------------------------------- modals
// "멤버 초대" dialog: multi-select add-people view (chips in the input, filtered list, existing members shown dimmed).
function openInvite(channel, refresh) {
  const isDm = channel.type === 'dm';
  const chName = isDm ? '대화 참여자' : `#${channel.name}`;
  const m = modal({ title: null, body: '<div class="inv"></div>', size: 'invite' });
  const root = $('.inv', m.body);
  const X = '<button type="button" class="inv-icon" data-close aria-label="닫기">✕</button>';
  const face = (u, size = 36) => `<span class="inv-av" style="width:${size}px;height:${size}px">${avatar(u, '', true)}</span>`;
  const memberSet = new Set(channel.members);
  let q = '', picked = [], active = 0, cands = [], kb = false; // kb: arrow keys in use

  // ---- add view
  const drawChips = () => {
    $('[data-chips]', root).innerHTML = picked.map(id => { const u = store.users.get(id); return `<span class="inv-chip">${face(u, 22)}${esc(u?.display_name || '?')}<button type="button" data-unpick="${id}" aria-label="${esc(u?.display_name || '')} 빼기">✕</button></span>`; }).join('');
    const btn = $('[data-submit]', root);
    btn.disabled = !picked.length;
    btn.textContent = picked.length ? `${picked.length}명 추가` : '추가';
  };
  const hl = (s, ql) => { const i = ql ? s.toLowerCase().indexOf(ql) : -1; return i < 0 ? esc(s) : esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + ql.length)) + '</mark>' + esc(s.slice(i + ql.length)); };
  const drawCands = () => {
    const ql = q.trim().toLowerCase();
    cands = [...store.users.values()].filter(u => u.active !== false && u.active !== 0)
      .filter(u => !ql || `${u.display_name} ${u.username} ${u.title || ''}`.toLowerCase().includes(ql))
      .sort((a, b) => memberSet.has(a.id) - memberSet.has(b.id) || (b.online ? 1 : 0) - (a.online ? 1 : 0) || a.display_name.localeCompare(b.display_name))
      .slice(0, 60);
    const pickable = cands.filter(u => !memberSet.has(u.id));
    active = Math.min(active, Math.max(0, pickable.length - 1));
    const activeId = ql || kb ? pickable[active]?.id : null;
    $('[data-cands]', root).innerHTML = cands.map(u => {
      const mem = memberSet.has(u.id), sel = picked.includes(u.id);
      return `<button type="button" class="inv-row inv-cand ${mem ? 'mem' : ''} ${sel ? 'sel' : ''} ${u.id === activeId ? 'act' : ''}" ${mem ? 'disabled' : `data-pick="${u.id}"`}>${face(u)}
        <span class="inv-txt"><b>${hl(u.display_name, ql)}${u.status_text || u.status_emoji ? ` <em>${esc([u.status_emoji, u.status_text].filter(Boolean).join(' '))}</em>` : ''}</b><span>@${hl(u.username, ql)}${u.title ? ' · ' + esc(u.title) : ''}</span></span>
        ${mem ? '<span class="inv-note">이미 멤버</span>' : `<span class="inv-check" aria-hidden="true">${sel ? '✓' : ''}</span>`}</button>`;
    }).join('') || '<div class="inv-empty">찾는 사람이 없습니다.</div>';
    $('.inv-cand.act', root)?.scrollIntoView({ block: 'nearest' });
  };
  const togglePick = (id) => {
    id = Number(id);
    picked = picked.includes(id) ? picked.filter(x => x !== id) : [...picked, id];
    q = ''; const inp = $('[data-aq]', root); inp.value = ''; inp.focus();
    drawChips(); drawCands();
  };
  const renderAdd = () => {
    root.innerHTML = `<div class="inv-head"><h2>${esc(chName)}에 사람 추가</h2>${X}</div>
      <label class="inv-token"><span data-chips class="inv-chips"></span><input data-aq placeholder="이름 또는 @아이디" aria-label="추가할 사람" autocomplete="off"></label>
      <div class="inv-list" data-cands></div>
      <div class="inv-foot"><button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-submit disabled>추가</button></div>`;
    const inp = $('[data-aq]', root);
    inp.oninput = () => { q = inp.value.replace(/^@/, ''); active = 0; kb = false; drawCands(); };
    inp.onkeydown = (e) => {
      if (e.isComposing) return;
      const pickable = cands.filter(u => !memberSet.has(u.id));
      if (e.key === 'ArrowDown') { e.preventDefault(); active = kb || q.trim() ? Math.min(active + 1, pickable.length - 1) : 0; kb = true; drawCands(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); kb = true; drawCands(); }
      else if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation();
        if ((q.trim() || kb) && pickable[active]) togglePick(pickable[active].id);
        else if (picked.length) submit();
      } else if (e.key === 'Backspace' && !inp.value && picked.length) { picked.pop(); drawChips(); drawCands(); }
    };
    drawChips(); drawCands();
    setTimeout(() => inp.focus(), 30);
  };

  const submit = async () => {
    if (!picked.length) return;
    const btn = $('[data-submit]', root); btn.disabled = true;
    try {
      const r = await api.post(`/channels/${channel.id}/members`, { user_ids: picked });
      toast(`${r.added ?? picked.length}명을 ${chName}에 추가했습니다.`, 'ok');
      m.close(); refresh();
    } catch (err) { toastError(err); btn.disabled = false; }
  };

  root.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-pick]'); if (p) { togglePick(p.dataset.pick); return; }
    const un = e.target.closest('[data-unpick]'); if (un) { e.preventDefault(); togglePick(un.dataset.unpick); return; }
    if (e.target.closest('[data-submit]')) { submit(); return; }
  });
  renderAdd();
}

function openChannelSettings(channel, refresh) {
  const acc = channel.access || {};
  const form = el(`<div class="col" style="gap:12px">
    <label class="field">이름<input class="input" name="name" value="${esc(channel.name)}" ${acc.manage && channel.name !== 'general' ? '' : 'disabled'}></label>
    <label class="field">주제<input class="input" name="topic" value="${esc(channel.topic || '')}" ${acc.manage || channel.is_member ? '' : 'disabled'}></label>
    <label class="field">유형<select class="input" name="type" ${acc.manage && channel.name !== 'general' ? '' : 'disabled'}><option value="public" ${channel.type === 'public' ? 'selected' : ''}>공개</option><option value="private" ${channel.type === 'private' ? 'selected' : ''}>비공개</option></select></label>
    <div class="faint small">만든 사람: ${esc(userName(channel.created_by))} / ${fmtDateTime(channel.created_at)}${channel.project ? `<br>연동 프로젝트: ${esc(channel.project.name)} (${esc(channel.project.key)})` : ''}</div>
    ${store.can('channel.manage_all') && channel.name !== 'general' ? '<div><button class="btn danger" data-del>채널 영구 삭제</button></div>' : ''}
  </div>`);
  const m = modal({ title: `#${esc(channel.name)} 설정`, body: form, foot: acc.manage ? '<button class="btn" data-close>닫기</button><button class="btn primary" data-ok>저장</button>' : '<button class="btn" data-close>닫기</button>' });
  $('[data-ok]', m.el)?.addEventListener('click', async () => {
    const d = Object.fromEntries([...form.querySelectorAll('input,select')].filter(i => !i.disabled).map(i => [i.name, i.value]));
    try { await api.patch(`/channels/${channel.id}`, d); m.close(); await loadChannels(); refresh(); toast('저장되었습니다.', 'ok'); } catch (e) { toastError(e); }
  });
  $('[data-del]', form)?.addEventListener('click', async () => {
    if (!await confirmDialog(`#${channel.name} 채널과 모든 메시지를 영구 삭제합니다. 되돌릴 수 없습니다.`, { danger: true, okText: '영구 삭제' })) return;
    try { await api.del(`/channels/${channel.id}`); m.close(); store.channels.delete(channel.id); renderSidebar(); go('#/'); } catch (e) { toastError(e); }
  });
}

export function openCreateChannel() {
  if (!store.can('channel.create')) return toast('채널 생성 권한이 없습니다.', 'error');
  // Member picker uses the same chip input + candidate list as the channel "사람 추가" dialog.
  let picked = [], q = '', active = 0, kb = false, cands = [];
  const HASH_ICO = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 9h14M5 15h14M10 3L8 21M16 3l-2 18"/></svg>';
  const LOCK_ICO = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>';
  const form = el(`<form class="cc">
    <div class="cc-form">
      <label class="field">이름<span class="cc-name"><span class="cc-hash">#</span><input name="name" required maxlength="40" placeholder="예: 마케팅-캠페인" autocomplete="off" autofocus><span class="cc-len" data-len>0/40</span></span></label>
      <label class="field">주제<input class="input cc-in" name="topic" placeholder="이 채널의 용도" autocomplete="off"></label>
      <div class="field"><span>공개 범위</span><input type="hidden" name="type" value="public">
        <div class="cc-seg seg-slide" role="radiogroup" aria-label="공개 범위">
          <button type="button" class="on" role="radio" aria-checked="true" data-type="public">${HASH_ICO}공개</button>
          <button type="button" role="radio" aria-checked="false" data-type="private">${LOCK_ICO}비공개</button>
        </div>
      </div>
      <div class="field cc-inv"><span class="cc-inv-h">멤버 초대<span class="cc-inv-n" data-n></span></span>
        <label class="inv-token"><span data-chips class="inv-chips"></span><input data-aq placeholder="${store.can('user.manage') ? '이름, @아이디 또는 이메일' : '이름 또는 @아이디'}" aria-label="초대할 사람" autocomplete="off"></label>
        <div class="inv-list cc-cands" data-cands></div>
      </div>
    </div>
    <div class="cc-pv">
      <span class="cc-pv-h">미리보기</span>
      <div class="cc-pv-win">
        <div class="cc-pv-side"><b>TeamHub</b><div data-pv-chs></div></div>
        <div class="cc-pv-main">
          <div class="cc-pv-head"><b data-pv-name></b><span data-pv-topic></span></div>
          <div class="cc-pv-body">
            <div class="cc-pv-mem"><span class="cc-pv-avs" data-pv-avs></span><span data-pv-cnt></span></div>
            <div class="cc-pv-comp" data-pv-comp></div>
          </div>
        </div>
      </div>
    </div>
  </form>`);
  const canInvite = store.can('user.manage');
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const who = (id) => (typeof id === 'string' ? { id: 0, display_name: id.split('@')[0], username: id, color: '#858f9b' } : store.users.get(id));
  const nameInp = $('[name=name]', form), topicInp = $('[name=topic]', form), typeInp = $('[name=type]', form);
  const others = [...store.channels.values()].filter(c => c.type !== 'dm' && c.type !== 'group').slice(0, 4);
  const drawPreview = () => {
    const nm = nameInp.value.trim() || '새-채널', priv = typeInp.value === 'private';
    const pre = (p) => (p ? LOCK_ICO : '#');
    $('[data-len]', form).textContent = `${nameInp.value.length}/40`;
    $('[data-pv-chs]', form).innerHTML = others.map(c => `<span>${pre(c.type === 'private')} ${esc(c.name)}</span>`).join('')
      + `<span class="cur">${pre(priv)} ${esc(nm)}</span>`;
    $('[data-pv-name]', form).innerHTML = `${priv ? LOCK_ICO : '#'} ${esc(nm)}`;
    const tp = topicInp.value.trim();
    $('[data-pv-topic]', form).textContent = tp; $('[data-pv-topic]', form).hidden = !tp;
    const mem = [store.me.id, ...picked];
    $('[data-pv-avs]', form).innerHTML = mem.slice(0, 5).map(id => `<span class="inv-av">${avatar(who(id) || store.me, '', true)}</span>`).join('');
    $('[data-pv-cnt]', form).textContent = `멤버 ${mem.length}명`;
    $('[data-pv-comp]', form).textContent = `#${nm}에 메시지 보내기`;
  };
  nameInp.addEventListener('input', drawPreview);
  topicInp.addEventListener('input', drawPreview);
  $('.cc-seg', form).addEventListener('click', (e) => {
    const b = e.target.closest('[data-type]'); if (!b) return;
    typeInp.value = b.dataset.type;
    $$('.cc-seg > button', form).forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); });
    drawPreview();
  });
  const face = (u, size = 32) => `<span class="inv-av" style="width:${size}px;height:${size}px">${avatar(u, '', true)}</span>`;
  const hl = (t, ql) => { const i = ql ? t.toLowerCase().indexOf(ql) : -1; return i < 0 ? esc(t) : esc(t.slice(0, i)) + '<mark>' + esc(t.slice(i, i + ql.length)) + '</mark>' + esc(t.slice(i + ql.length)); };
  const inp = $('[data-aq]', form);
  const drawChips = () => {
    $('[data-chips]', form).innerHTML = picked.map(id => { const u = who(id); const mail = typeof id === 'string';
      return `<span class="inv-chip ${mail ? 'cc-mail' : ''}">${face(u, 22)}${esc(mail ? id : u?.display_name || '?')}<button type="button" data-unpick="${esc(String(id))}" aria-label="${esc(u?.display_name || '')} 빼기">✕</button></span>`; }).join('');
    $('[data-n]', form).textContent = picked.length ? `${picked.length}명` : '';
    drawPreview();
  };
  const drawCands = () => {
    const ql = q.trim().toLowerCase();
    const list = $('[data-cands]', form);
    // Candidates only appear while typing.
    if (!ql) { cands = []; active = 0; list.innerHTML = ''; list.hidden = true; return; }
    if (list.hidden) { list.hidden = false; list.classList.remove('cc-in-anim'); void list.offsetWidth; list.classList.add('cc-in-anim'); }
    cands = [...store.users.values()].filter(u => u.active !== false && u.active !== 0 && u.id !== store.me.id)
      .filter(u => `${u.display_name} ${u.username} ${u.title || ''} ${u.email || ''}`.toLowerCase().includes(ql))
      .sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || a.display_name.localeCompare(b.display_name))
      .slice(0, 60);
    // A typed e-mail that belongs to nobody yet becomes an "invite by e-mail" row at the top.
    if (canInvite && EMAIL_RE.test(ql) && ![...store.users.values()].some(u => (u.email || '').toLowerCase() === ql)) cands.unshift({ id: ql, invite: true });
    active = Math.min(active, Math.max(0, cands.length - 1));
    const activeId = ql || kb ? cands[active]?.id : null;
    $('[data-cands]', form).innerHTML = cands.map(u => {
      const sel = picked.includes(u.id), act = u.id === activeId ? 'act' : '';
      if (u.invite) return `<button type="button" class="inv-row inv-cand cc-invrow ${sel ? 'sel' : ''} ${act}" data-pick="${esc(u.id)}">
        <span class="cc-mail-ico" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg></span>
        <span class="inv-txt"><b>${esc(u.id)}</b><span>새 사용자로 초대</span></span>
        <span class="inv-check" aria-hidden="true">${sel ? '✓' : ''}</span></button>`;
      return `<button type="button" class="inv-row inv-cand ${sel ? 'sel' : ''} ${act}" data-pick="${u.id}">${face(u)}
        <span class="inv-txt"><b>${hl(u.display_name, ql)}</b><span>@${hl(u.username, ql)}${u.title ? ' / ' + esc(u.title) : ''}</span></span>
        <span class="inv-check" aria-hidden="true">${sel ? '✓' : ''}</span></button>`;
    }).join('') || '<div class="inv-empty">찾는 사람이 없습니다.</div>';
    $('.inv-cand.act', form)?.scrollIntoView({ block: 'nearest' });
  };
  const togglePick = (id) => {
    id = /^\d+$/.test(String(id)) ? Number(id) : String(id).toLowerCase();
    picked = picked.includes(id) ? picked.filter(x => x !== id) : [...picked, id];
    q = ''; inp.value = ''; inp.focus();
    drawChips(); drawCands();
  };
  inp.oninput = () => { q = inp.value.replace(/^@/, ''); active = 0; kb = false; drawCands(); };
  inp.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = kb || q.trim() ? Math.min(active + 1, cands.length - 1) : 0; kb = true; drawCands(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); kb = true; drawCands(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if ((q.trim() || kb) && cands[active]) { e.stopPropagation(); togglePick(cands[active].id); }
      else if (!q.trim()) { e.stopPropagation(); submit(); }
    } else if (e.key === 'Backspace' && !inp.value && picked.length) { picked.pop(); drawChips(); drawCands(); }
  };
  form.onclick = (e) => {
    const p = e.target.closest('[data-pick]'); if (p) { togglePick(p.dataset.pick); return; }
    const un = e.target.closest('[data-unpick]'); if (un) { e.preventDefault(); togglePick(un.dataset.unpick); }
  };
  drawChips(); drawCands();
  const m = modal({ title: '채널 만들기', body: form, size: 'cc-modal', foot: '<button class="btn" data-close>취소</button><button class="btn primary" data-ok>채널 만들기</button>' });
  const submit = async () => {
    if (!form.reportValidity()) return;
    const d = Object.fromEntries(new FormData(form));
    const okBtn = $('[data-ok]', m.el); okBtn.disabled = true;
    try {
      // E-mail invites become real accounts only now, so cancelling the dialog leaves nothing behind.
      const made = [];
      for (const mail of picked.filter(x => typeof x === 'string')) {
        const base = (mail.split('@')[0].replace(/[^a-zA-Z0-9._-]/g, '') || 'user').padEnd(3, '0').slice(0, 26);
        let r = null;
        for (let i = 0; i < 4 && !r; i++) {
          try { r = await api.post('/admin/users', { username: i ? `${base}${Math.floor(Math.random() * 900 + 100)}` : base, display_name: mail.split('@')[0], email: mail }); }
          catch (e) { if (e.status !== 409 || /이메일/.test(e.message)) throw e; }
        }
        if (!r) throw new Error(`${mail} 계정을 만들지 못했습니다.`);
        store.users.set(r.user.id, r.user);
        picked = picked.map(x => (x === mail ? r.user.id : x));
        made.push({ mail, user: r.user, pw: r.temp_password });
      }
      const ch = await api.post('/channels', { name: d.name, topic: d.topic, type: d.type, members: picked });
      store.channels.set(ch.id, ch); renderSidebar(); m.close(); go(`#/channel/${ch.id}`);
      if (made.length) showInvited(made);
    } catch (e) { toastError(e); drawChips(); drawCands(); }
    finally { okBtn.disabled = false; }
  };
  $('[data-ok]', m.el).onclick = submit;
  form.onsubmit = (e) => { e.preventDefault(); submit(); };
}

// Temporary passwords of accounts created through e-mail invites; shown once, like the admin console does.
function showInvited(made) {
  const body = el(`<div class="cc-made">${made.map(x => `<div class="cc-made-row">
      <span class="inv-txt"><b>${esc(x.mail)}</b><span>@${esc(x.user.username)}</span></span>
      <input class="input mono" value="${esc(x.pw || '')}" readonly aria-label="임시 비밀번호"><button class="btn" data-copy="${esc(x.pw || '')}">복사</button></div>`).join('')}</div>`);
  body.onclick = (e) => { const b = e.target.closest('[data-copy]'); if (b) { navigator.clipboard?.writeText(b.dataset.copy); toast('복사되었습니다.', 'ok'); } };
  modal({ title: '초대한 사람의 임시 비밀번호', body, size: 'mid', foot: '<button class="btn primary" data-close>확인</button>' });
}

export async function startDM(userIds) {
  try { const ch = await api.post('/channels/dm', { user_ids: userIds }); store.channels.set(ch.id, ch); renderSidebar(); go(`#/channel/${ch.id}`); }
  catch (e) { toastError(e); }
}

export function openNewDM() {
  if (!store.can('dm.start')) return toast('DM 권한이 없습니다.', 'error');
  const picked = new Set();
  const body = el(`<div class="col"><div class="row wrap" data-p></div><input class="input" placeholder="이름 또는 아이디 검색" autofocus><div class="col" data-list style="gap:2px;max-height:360px;overflow:auto"></div></div>`);
  const input = $('input', body);
  const draw = () => {
    $('[data-p]', body).innerHTML = [...picked].map(id => `<span class="pill">${avatar(id, 'sm')} ${esc(userName(id))} <a href="#" data-rm="${id}">✕</a></span>`).join('');
    const q = input.value.toLowerCase();
    $('[data-list]', body).innerHTML = [...store.users.values()].filter(u => u.active && u.id !== store.me.id && !picked.has(u.id) && (u.display_name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)))
      .slice(0, 30).map(u => `<div class="row" data-pick="${u.id}" style="padding:6px;border-radius:6px;cursor:pointer">${avatar(u, '', true)}<b>${esc(u.display_name)}</b><span class="faint small">@${esc(u.username)} ${esc(u.title || '')}</span></div>`).join('') || '<div class="empty small">결과 없음</div>';
  };
  input.oninput = draw; draw();
  body.onclick = (e) => {
    const p = e.target.closest('[data-pick]'); if (p) { picked.add(Number(p.dataset.pick)); input.value = ''; draw(); input.focus(); }
    const rm = e.target.closest('[data-rm]'); if (rm) { e.preventDefault(); picked.delete(Number(rm.dataset.rm)); draw(); }
  };
  const m = modal({ title: '새 메시지', body, foot: '<button class="btn" data-close>취소</button><button class="btn primary" data-ok>대화 시작</button>' });
  $('[data-ok]', m.el).onclick = () => { if (!picked.size) return toast('대화 상대를 선택하세요.'); m.close(); startDM([...picked]); };
}

export async function renderBrowseChannels(root) {
  // View modes: A cards (default) / B list + detail / C table / E activity. View, filter, sort and selection live in the URL.
  const list = await api.get('/channels/browse');
  const HASH = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M5 9h14M5 15h14M10 3L8 21M16 3l-2 18"/></svg>';
  const LOCK = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>';
  const CHECK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>';
  const FILTERS = [['all', '전체', () => true], ['joined', '참여 중', c => c.is_member], ['open', '참여 안 함', c => !c.is_member], ['project', '프로젝트 연동', c => !!c.project]];
  const SORTS = [['recent', '최근 활동'], ['members', '멤버 많은 순'], ['name', '이름순']];
  const VIEWS = [
    ['cards', '카드', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/></svg>'],
    ['list', '목록', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 4v16M5.5 8.5h2M5.5 12h2M5.5 15.5h2"/></svg>'],
    ['table', '표', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9.5h18M3 15h18M9 4v16"/></svg>'],
    ['activity', '활동', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 20V12M10 20V6M15 20v-9M20 20V4"/></svg>'],
  ];
  let filter = 'all', sort = 'recent', sel = 0, view = 'cards';
  root.innerHTML = `<div class="page br">
    <div class="page-head"><h1 class="grow">채널 둘러보기</h1>${store.can('channel.create') ? '<button class="btn primary" data-new>＋ 채널 만들기</button>' : ''}</div>
    <div class="br-bar">
      <div class="br-seg seg-slide" data-filters role="tablist"></div>
      <span class="grow"></span>
      <select class="input br-sortsel" data-sortsel aria-label="정렬">${SORTS.map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select>
      <div class="br-seg seg-slide br-views" role="radiogroup" aria-label="보기 방식">${VIEWS.map(([k, t, i]) => `<button type="button" data-view="${k}" role="radio" title="${t}">${i}<span>${t}</span></button>`).join('')}</div>
      <label class="br-search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input placeholder="채널 검색" data-q aria-label="채널 검색"></label>
    </div>
    <div class="br-body"><div class="br-main" data-list></div><aside class="br-detail" data-detail hidden></aside></div></div>`;
  const qIn = $('[data-q]', root);
  const syncUrl = queryUpdater(() => ({ view: view === 'cards' ? '' : view, q: qIn.value, f: filter === 'all' ? '' : filter, sort: sort === 'recent' ? '' : sort, ch: sel || '' }));
  const canJoin = (c) => !c.archived && (c.type === 'public' || store.can('channel.manage_all'));
  const action = (c, big = false) => c.is_member
    ? (big ? `<a class="btn ${big ? '' : 'sm'}" href="#/channel/${c.id}">채널 열기</a>${c.name === 'general' ? '' : `<button class="btn ghost br-leave" data-leave="${c.id}">나가기</button>`}`
      : `<span class="br-in">${CHECK}참여 중</span>`)
    : canJoin(c) ? `<button class="btn primary ${big ? '' : 'sm'}" data-join="${c.id}">${big ? '채널 참여' : '참여'}</button>` : '';
  const bars = (a = []) => { const mx = Math.max(1, ...a); return `<span class="br-bars" title="최근 7일 메시지 ${a.reduce((s, v) => s + v, 0)}개">${a.map(v => `<i style="height:${4 + Math.round(v / mx * 22)}px" class="${v ? '' : 'z'}"></i>`).join('')}</span>`; };
  const lastLine = (c) => {
    if (!c.last) return '<div class="br-last none">메시지 없음</div>';
    const u = c.last.user_id ? store.users.get(c.last.user_id) : null;
    return `<div class="br-last">${u ? avatar(u, 'sm') : '<span class="avatar sm br-bot">T</span>'}<b>${esc(u ? u.display_name : 'TeamHub')}</b><span class="br-when">${ago(c.last.created_at)}</span><span class="br-msg">${esc(c.last.body.replace(/\s+/g, ' '))}</span></div>`;
  };
  const visible = () => {
    const q = qIn.value.trim().toLowerCase();
    const f = FILTERS.find(x => x[0] === filter)[2];
    const out = list.filter(c => f(c) && (!q || c.name.toLowerCase().includes(q) || (c.topic || '').toLowerCase().includes(q)));
    const t = (c) => c.last_message_at || c.created_at || '';
    return out.sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name)
      : sort === 'members' ? (a, b) => b.member_count - a.member_count || a.name.localeCompare(b.name)
      : (a, b) => (t(b) > t(a) ? 1 : t(b) < t(a) ? -1 : 0));
  };
  const drawBars = () => {
    // Build the tab buttons once and only update them afterwards, so the sliding thumb can glide between tabs.
    const fbox = $('[data-filters]', root);
    if (!fbox.querySelector('[data-f]')) fbox.insertAdjacentHTML('beforeend', FILTERS.map(([k, t]) => `<button type="button" data-f="${k}" role="tab">${t}<b></b></button>`).join(''));
    FILTERS.forEach(([k, , fn]) => { const b = fbox.querySelector(`[data-f="${k}"]`); const on = filter === k;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on); b.querySelector('b').textContent = list.filter(fn).length; });
    $('[data-sortsel]', root).value = sort;
    $$('button[data-view]', root).forEach(b => { const on = b.dataset.view === view; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  };
  const ico = (c, lg = '') => `<span class="br-ico ${lg} ${c.type === 'private' ? 'priv' : c.project ? 'proj' : ''}">${c.type === 'private' ? LOCK : HASH}</span>`;
  const tags = (c) => `${c.project ? `<span class="br-key">${esc(c.project.key)}</span>` : ''}${c.archived ? '<span class="br-key arch">보관됨</span>' : ''}`;
  const EMPTY = '<div class="empty">채널이 없습니다.</div>';
  // One renderer per view: A cards (default), B list + always-open detail, C table, E activity rows.
  const VIEW_RENDER = {
    cards: (cs) => `<div class="br-grid">${cs.map(c => `
      <article class="br-card ${sel === c.id ? 'sel' : ''} ${c.archived ? 'arch' : ''}" data-ch="${c.id}" tabindex="0">
        <div class="br-top">${ico(c)}<div class="br-ttl"><b>${esc(c.name)}</b><span class="br-tags">${tags(c)}</span></div></div>
        <p class="br-topic">${esc(c.topic || '')}</p>
        <div class="br-foot">
          <span class="br-avs">${(c.members || []).slice(0, 4).map(id => avatar(id)).join('')}</span>
          <span class="br-cnt">멤버 ${c.member_count}명</span>
          ${action(c)}
        </div>
      </article>`).join('') || EMPTY}</div>`,
    list: (cs) => `<div class="br-list">${cs.map(c => `
      <div class="br-li ${sel === c.id ? 'sel' : ''} ${c.archived ? 'arch' : ''}" data-ch="${c.id}" tabindex="0">
        ${ico(c)}<div class="br-ttl"><span class="br-li-name"><b>${esc(c.name)}</b>${tags(c)}</span><span class="br-li-topic">${esc(c.topic || '')}</span></div>
        ${c.is_member ? `<span class="br-in">${CHECK}참여 중</span>` : ''}
      </div>`).join('') || EMPTY}</div>`,
    table: (cs) => cs.length ? `<div class="br-tbl-wrap"><table class="br-tbl"><thead><tr><th>채널</th><th>프로젝트</th><th>공개 범위</th><th>멤버</th><th>최근 활동</th><th>상태</th><th></th></tr></thead><tbody>${cs.map(c => `
      <tr class="${sel === c.id ? 'sel' : ''} ${c.archived ? 'arch' : ''}" data-ch="${c.id}" tabindex="0">
        <td class="l"><div class="br-t-ch">${ico(c)}<div class="br-ttl"><b>${esc(c.name)}</b><span class="br-li-topic">${esc(c.topic || '')}</span></div></div></td>
        <td>${c.project ? `<span class="br-key">${esc(c.project.key)}</span>` : '<span class="br-dash">-</span>'}</td>
        <td>${c.type === 'private' ? '비공개' : '공개'}</td>
        <td class="mono">${c.member_count}</td>
        <td class="br-t-when">${c.last_message_at ? ago(c.last_message_at) : '-'}</td>
        <td>${c.is_member ? '<span class="br-st on">참여 중</span>' : c.archived ? '<span class="br-st">보관됨</span>' : '<span class="br-st">미참여</span>'}</td>
        <td class="r">${c.is_member ? `<a class="btn sm" href="#/channel/${c.id}">열기</a>` : canJoin(c) ? `<button class="btn sm primary" data-join="${c.id}">참여</button>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>` : EMPTY,
    activity: (cs) => cs.length ? `<div class="br-act"><div class="br-act-h"><span>채널</span><span>마지막 메시지</span><span>최근 7일</span><span></span></div>${cs.map(c => `
      <div class="br-act-row ${sel === c.id ? 'sel' : ''} ${c.archived ? 'arch' : ''}" data-ch="${c.id}" tabindex="0">
        <div class="br-t-ch">${ico(c)}<div class="br-ttl"><span class="br-li-name"><b>${esc(c.name)}</b>${tags(c)}${c.is_member ? `<span class="br-in sm">${CHECK}참여 중</span>` : ''}</span><span class="br-li-topic">멤버 ${c.member_count}명${c.topic ? ' / ' + esc(c.topic) : ''}</span></div></div>
        ${lastLine(c)}
        <div class="br-act-bars">${bars(c.activity)}<span>${(c.activity || []).reduce((s, v) => s + v, 0)}</span></div>
        <div class="r">${c.is_member ? `<a class="btn sm" href="#/channel/${c.id}">열기</a>` : canJoin(c) ? `<button class="btn sm primary" data-join="${c.id}">참여</button>` : ''}</div>
      </div>`).join('')}</div>` : EMPTY,
  };
  let drawnView = '';
  const draw = () => {
    drawBars();
    const cs = visible();
    // The list view (B) always shows a detail panel: fall back to the first visible channel.
    if (view === 'list' && !cs.some(c => c.id === sel)) sel = cs[0]?.id || 0;
    const box = $('[data-list]', root);
    box.innerHTML = VIEW_RENDER[view](cs);
    root.querySelector('.br-body').dataset.mode = view;
    if (drawnView && drawnView !== view) swapIn(box);
    drawnView = view;
    drawDetail();
  };
  let detailFor = 0;
  // List view (B) shows details in the side panel; every other view opens them in a popup so the grid never reflows.
  let pop = null;
  const closePop = () => { if (pop) { const p = pop; pop = null; p.m.close(); } };
  const drawDetail = async () => {
    const panel = $('[data-detail]', root);
    const c = list.find(x => x.id === sel);
    const inPanel = view === 'list';
    root.querySelector('.br-body').classList.toggle('has-detail', !!c && inPanel);
    if (!c || !inPanel) panel.hidden = true;
    if (!c || inPanel) closePop();
    if (!c) { detailFor = 0; return; }
    let box, fresh = false;
    if (inPanel) { box = panel; fresh = panel.hidden || detailFor !== c.id; panel.hidden = false; }
    else {
      if (!pop) {
        const m = modal({ title: null, body: '<div class="br-detail br-pop"></div>', size: 'br-modal',
          onClose: () => { if (pop?.m === m) { pop = null; sel = 0; syncUrl(); draw(); } } });
        m.el.addEventListener('click', (e) => onAct(e));
        pop = { m, box: $('.br-pop', m.el) };
      }
      box = pop.box;
    }
    detailFor = c.id;
    const creator = store.users.get(c.created_by);
    box.innerHTML = `
      <div class="br-d-head">
        <span class="br-ico lg ${c.type === 'private' ? 'priv' : c.project ? 'proj' : ''}">${c.type === 'private' ? LOCK : HASH}</span>
        <div class="grow"><h2>${esc(c.name)}</h2>${c.project ? `<span class="br-key">${esc(c.project.key)}</span>` : ''}</div>
        ${view === 'list' ? '' : '<button class="btn ghost icon" data-close-detail aria-label="닫기">✕</button>'}
      </div>
      ${c.topic ? `<p class="br-d-topic">${esc(c.topic)}</p>` : ''}
      <div class="br-d-act">${action(c, true)}</div>
      <dl class="br-kv">
        <dt>공개 범위</dt><dd>${c.type === 'private' ? '비공개' : '공개'}</dd>
        ${c.project ? `<dt>프로젝트</dt><dd><a href="#/project/${c.project.id}/board">${esc(c.project.name)}</a></dd>` : ''}
        <dt>만든 사람</dt><dd>${creator ? esc(creator.display_name) : '-'}</dd>
        <dt>만든 날짜</dt><dd>${c.created_at ? fmtDay(c.created_at).replace(/^(오늘|어제) · /, '') : '-'}</dd>
        <dt>최근 7일</dt><dd class="br-kv-bars">${bars(c.activity)}<span>${(c.activity || []).reduce((s, v) => s + v, 0)}개</span></dd>
      </dl>
      <div class="br-d-sec"><h3>멤버 <b>${c.member_count}</b></h3>
        <div class="br-d-mems">${(c.members || []).slice(0, 8).map(id => { const u = store.users.get(id); return `<span class="br-d-mem">${avatar(id, '', true)}<span>${esc(u?.display_name || '?')}</span></span>`; }).join('')}</div></div>
      <div class="br-d-sec" data-msgsec><h3>최근 메시지</h3><div class="br-d-msgs" data-msgs></div></div>`;
    if (fresh) { box.classList.remove('br-d-in'); void box.offsetWidth; box.classList.add('br-d-in'); }
    try {
      const r = await api.get(`/channels/${c.id}/messages?limit=3`);
      if (detailFor !== c.id) return;
      const msgs = r.messages.filter(m => !m.deleted).slice(-3).reverse();
      $('[data-msgs]', box).innerHTML = msgs.map(m => { const u = m.user_id ? store.users.get(m.user_id) : null;
        return `<div class="br-d-msg">${u ? avatar(u, 'lg') : '<span class="avatar lg br-bot">T</span>'}<div><div class="br-d-who"><b>${esc(u ? u.display_name : 'TeamHub')}</b><span>${ago(m.created_at)}</span></div><div class="br-d-body">${esc(String(m.body || '').replace(/\s+/g, ' ').slice(0, 160))}</div></div></div>`; }).join('') || '<div class="br-last none">메시지 없음</div>';
    } catch { if (detailFor === c.id) $('[data-msgsec]', box).hidden = true; }
  };
  const readQuery = (qs) => {
    qIn.value = qs.get('q') || '';
    filter = FILTERS.some(x => x[0] === qs.get('f')) ? qs.get('f') : 'all';
    sort = SORTS.some(x => x[0] === qs.get('sort')) ? qs.get('sort') : 'recent';
    sel = Number(qs.get('ch')) || 0;
    view = VIEWS.some(x => x[0] === qs.get('view')) ? qs.get('view') : 'cards';
  };
  readQuery(getQuery());
  draw();
  qIn.oninput = () => { syncUrl('type'); draw(); };
  $('[data-sortsel]', root).addEventListener('change', (e) => { sort = e.target.value; syncUrl(); draw(); });
  const onSlash = (e) => { if (e.key === '/' && !e.target.closest('input, textarea, [contenteditable]')) { e.preventDefault(); qIn.focus(); } };
  document.addEventListener('keydown', onSlash);
  root.onkeydown = (e) => { const card = e.target.closest('[data-ch]'); if (card && e.key === 'Enter' && e.target === card) card.click(); };
  const onAct = async (e) => {
    if (e.target.closest('[data-new]')) return openCreateChannel();
    const f = e.target.closest('[data-f]'); if (f) { filter = f.dataset.f; syncUrl(); return draw(); }
    const v = e.target.closest('button[data-view]'); if (v) { if (view !== v.dataset.view) { view = v.dataset.view; if (view !== 'list') sel = 0; syncUrl(); draw(); } return; }
    if (e.target.closest('[data-close-detail]')) { sel = 0; syncUrl(); return draw(); }
    const j = e.target.closest('[data-join]');
    if (j) { try { const ch = await api.post(`/channels/${j.dataset.join}/join`); store.channels.set(ch.id, ch); renderSidebar(); go(`#/channel/${ch.id}`); } catch (err) { toastError(err); } return; }
    const l = e.target.closest('[data-leave]');
    if (l) {
      const c = list.find(x => x.id === Number(l.dataset.leave));
      if (!await confirmDialog(`#${c?.name || ''} 채널에서 나갈까요?`, { okText: '나가기' })) return;
      try { await api.post(`/channels/${l.dataset.leave}/leave`); } catch (err) { return toastError(err); }
      store.channels.delete(Number(l.dataset.leave)); renderSidebar();
      if (c) { c.is_member = false; c.member_count = Math.max(0, c.member_count - 1); c.members = (c.members || []).filter(id => id !== store.me.id); }
      return draw();
    }
    if (e.target.closest('a, button')) return;
    const card = e.target.closest('[data-ch]');
    if (card) { const id = Number(card.dataset.ch); sel = sel === id && view !== 'list' ? 0 : id; syncUrl(); draw(); }
  };
  root.onclick = onAct;
  const cleanup = () => { document.removeEventListener('keydown', onSlash); closePop(); };
  cleanup.update = (_, qs) => { readQuery(qs); draw(); return true; };
  return cleanup;
}
