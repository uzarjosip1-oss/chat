const socket = io({ reconnection: true, reconnectionDelay: 400, reconnectionDelayMax: 2500 });

const COLORS = [
  '#ff3b30', '#2ecc71', '#3498db', '#f1c40f', '#ff8c00', '#9b59b6',
  '#ff4da6', '#00d2d3', '#ffffff', '#27ae60', '#f38ba8', '#89b4fa',
  '#f9e2af', '#a6e3a1', '#fab387', '#cba6f7', '#94e2d5', '#bac2de'
];

let selectedColor = '#3498db';
let loginMode = 'guest';
let me = null;
let activeRoom = 'main';
let onlineUsers = [];
let soundEnabled = true;
let typingTimeout = null;
let replyTarget = null;
let currentPinnedText = '';

const loadedPvtHistory = new Set();
const pvtUnread = new Set();
const blockedUsers = new Set(JSON.parse(localStorage.getItem('chatBlockedUsers') || '[]'));

const sessionToken = sessionStorage.getItem('chatToken') || (Math.random().toString(36).slice(2) + Date.now());
sessionStorage.setItem('chatToken', sessionToken);

if (localStorage.getItem('chatTheme') === 'light') {
  document.body.classList.add('light');
  const bt = document.getElementById('btnTheme');
  if (bt) bt.textContent = '🌙';
}

function toggleTheme() {
  const isLight = document.body.classList.toggle('light');
  localStorage.setItem('chatTheme', isLight ? 'light' : 'dark');
  const bt = document.getElementById('btnTheme');
  if (bt) bt.textContent = isLight ? '🌙' : '☀️';
}

// BOJE
function renderColorGrid(containerId, onPick) {
  const box = document.getElementById(containerId);
  if (!box) return;
  box.innerHTML = '';
  COLORS.forEach(c => {
    const d = document.createElement('div');
    d.className = 'c-dot' + (c === selectedColor ? ' sel' : '');
    d.style.background = c;
    d.onclick = () => {
      selectedColor = c;
      box.querySelectorAll('.c-dot').forEach(x => x.classList.remove('sel'));
      d.classList.add('sel');
      onPick(c);
    };
    box.appendChild(d);
  });
}
renderColorGrid('loginColorGrid', () => {});

function openColorModal() {
  renderColorGrid('liveColorGrid', c => {
    socket.emit('changeColor', c);
    const m = document.getElementById('colorModal');
    if (m) m.style.display = 'none';
  });
  const m = document.getElementById('colorModal');
  if (m) m.style.display = 'flex';
}

// SMAJLIJI
const QUICK_EMOJIS = ['😀','😂','🤣','😍','😘','😎','🥳','😢','😡','👍','👎','❤️','🔥','🍻','🎶','🇭🇷','🇧🇦','🇷🇸','🇸🇮','🇲🇪','🇲🇰','👏','🙏','😜','🤔','😴','🎉','💯','☕'];
const EMOJI_CATS = [
  { name: 'Osnovni i izrazi lica', list: ['😀','😃','😄','😁','😆','😅','🤣','😂','🙂','🙃','😉','😊','😇','🥰','😍','🤩','😘','😗','😚','😙','😋','😛','😜','🤪','😝','🤑','🤗','🤭','🤫','🤔','🤐','🤨','😐','😑','😶','😏','😒','🙄','😬','🤥','😌','😔','😪','🤤','😴','😷','🤒','🤕','🤢','🤮','🤧','🥵','🥶','🥴','😵','🤯','🤠','🥳','😎','🤓','🧐','😕','😟','🙁','☹️','😮','😯','😲','😳','🥺','😦','😧','😨','😰','😥','😢','😭','😱','😖','😣','😞','😓','😩','😫','🥱','😤','😡','😠','🤬','😈','👿','💀','☠️','💩','🤡','👻','👽','🤖'] },
  { name: 'Geste, ruke i ljudi', list: ['👍','👎','👊','✊','🤛','🤜','🤞','✌️','🤟','🤘','👌','🤏','👈','👉','👆','👇','☝️','✋','🤚','🖐️','🖖','👋','🤙','💪','🙏','👏','🤝','🫶','🙌','👐','🤲','💃','🕺','🙋','💁','🤷','🤦','🙇','👑','🎩','🕶️','💍','💄'] },
  { name: 'Srca, ljubav i simboli', list: ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔','❣️','💕','💞','💓','💗','💖','💘','💝','💟','💋','💌','💐','🌹','🥀','🌺','🌸','🌼','🌻','🔥','✨','🌟','💫','💥','💯','💢','💤','💦','💨','✅','❌','⚠️','❓','❗'] },
  { name: 'Hrana, piće i zabava', list: ['🍻','🍺','🍷','🥂','🥃','🍸','🍹','🍾','☕','🍵','🥤','🧃','🍕','🍔','🍟','🌭','🥪','🌮','🌯','🥙','🥚','🍳','🥓','🥩','🍗','🍖','🍝','🍜','🍲','🍛','🍣','🍤','🍦','🍧','🍨','🍩','🍪','🎂','🍰','🧁','🍫','🍬','🍭','🍿','🍉','🍓','🍒','🍑','🍍','🍌','🍎','🍏'] },
  { name: 'Glazba, sport i zastave', list: ['🎵','🎶','🎤','🎧','🎷','🎸','🎹','🎺','🎻','🥁','⚽','🏀','🏈','⚾','🎾','🏐','🏉','🎱','🏓','🏸','🥊','🥋','🎯','🎮','🎲','🎰','🚗','🚕','🚙','🏎️','🏍️','✈️','🚀','🛸','⛵','🏖️','🏔️','☀️','🌙','⭐','🌈','⚡','❄️','🇭🇷','🇧🇦','🇷🇸','🇸🇮','🇲🇪','🇲🇰','🇦🇹','🇩🇪','🇨🇭','🇮🇹','🇺🇸','🇪🇺'] }
];

function initEmojis() {
  const qBox = document.getElementById('quickEmojis');
  const pBody = document.getElementById('emojiPopBody');
  if (!qBox || !pBody) return;
  const isMobile = window.innerWidth <= 700;
  const listToShow = isMobile ? QUICK_EMOJIS.slice(0, 7) : QUICK_EMOJIS;

  listToShow.forEach(e => {
    const b = document.createElement('button');
    b.className = 'em-btn'; b.textContent = e;
    b.onclick = () => addEmoji(e);
    qBox.appendChild(b);
  });
  const more = document.createElement('button');
  more.className = 'em-more'; more.textContent = '😊 Više (300+)';
  more.onclick = e => { e.stopPropagation(); document.getElementById('emojiPopup')?.classList.toggle('open'); };
  qBox.appendChild(more);

  EMOJI_CATS.forEach(cat => {
    const sec = document.createElement('div');
    sec.innerHTML = `<div class="em-cat-title">${cat.name}</div>`;
    const grid = document.createElement('div');
    grid.className = 'em-cat-grid';
    cat.list.forEach(e => {
      const b = document.createElement('button');
      b.className = 'em-btn'; b.textContent = e;
      b.onclick = () => addEmoji(e);
      grid.appendChild(b);
    });
    sec.appendChild(grid);
    pBody.appendChild(sec);
  });
}
initEmojis();

function closeEmojiPopup() { document.getElementById('emojiPopup')?.classList.remove('open'); }
document.addEventListener('click', e => {
  const wrap = document.getElementById('emojiWrap');
  if (wrap && !wrap.contains(e.target)) closeEmojiPopup();
});

function addEmoji(e) {
  const inp = document.getElementById('msgInput');
  if (!inp) return;
  inp.value += e;
  inp.focus();
}

// ZVUK
function playPing(high = false) {
  if (!soundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = high ? 880 : 620;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.16);
  } catch (_) {}
}

function toggleSound() {
  soundEnabled = !soundEnabled;
  const bs = document.getElementById('btnSound');
  if (bs) bs.textContent = soundEnabled ? '🔔' : '🔕';
}

// PRIJAVA I SESIJA
function setMode(mode, btn) {
  loginMode = mode;
  document.querySelectorAll('.modes button').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  const pass = document.getElementById('inpPass');
  const name = document.getElementById('inpName');
  if (pass) pass.style.display = mode === 'guest' ? 'none' : 'block';
  if (mode === 'admin' && name && !name.value) name.value = 'Admin';
}

function enterChat() {
  const name = document.getElementById('inpName')?.value.trim() || '';
  const pass = document.getElementById('inpPass')?.value.trim() || '';
  const err = document.getElementById('loginErr');
  if (err) err.textContent = '';

  socket.emit('join', { mode: loginMode, name, pass, color: selectedColor, token: sessionToken }, res => {
    if (!res?.ok) { if (err) err.textContent = res?.err || 'Greška pri prijavi.'; return; }
    me = res.user;
    selectedColor = me.color || selectedColor;
    sessionStorage.setItem('chatUser', JSON.stringify(me));
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('chatScreen').style.display = 'flex';
    if (me.isAdmin) {
      ['btnAdminPanel', 'btnClearMain', 'btnPinNotice'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = 'inline-block';
      });
    }
    if (res.pinnedNotice !== undefined) applyPinnedNotice(res.pinnedNotice);
    if (Array.isArray(res.mainHistory)) {
      const box = document.getElementById('room-main');
      box.innerHTML = '';
      res.mainHistory.forEach(m => renderPubMessage(m, true));
      box.scrollTop = box.scrollHeight;
    }
  });
}

document.getElementById('inpName')?.addEventListener('keydown', e => { if (e.key === 'Enter') enterChat(); });
document.getElementById('inpPass')?.addEventListener('keydown', e => { if (e.key === 'Enter') enterChat(); });
document.getElementById('msgInput')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') sendMsg();
  else if (activeRoom !== 'main') {
    socket.emit('typing', { toName: activeRoom.replace('pvt-', '') });
  }
});

socket.on('connect', () => {
  const cs = document.getElementById('connStatus');
  if (cs) { cs.textContent = '● Povezano sa serverom'; cs.style.color = '#2ecc71'; }
  const saved = sessionStorage.getItem('chatUser');
  if (saved && me) {
    const u = JSON.parse(saved);
    socket.emit('resume', { token: sessionToken, name: u.name }, res => {
      if (res?.ok) {
        me = res.user;
        if (res.pinnedNotice !== undefined) applyPinnedNotice(res.pinnedNotice);
        if (Array.isArray(res.mainHistory)) {
          const box = document.getElementById('room-main');
          box.innerHTML = '';
          res.mainHistory.forEach(m => renderPubMessage(m, true));
          if (activeRoom === 'main') box.scrollTop = box.scrollHeight;
        }
      }
    });
  }
});

socket.on('disconnect', () => {
  const cs = document.getElementById('connStatus');
  if (cs) { cs.textContent = '● Ponovno spajanje...'; cs.style.color = '#ff8c00'; }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && me) {
    if (!socket.connected) socket.connect();
    else socket.emit('resume', { token: sessionToken, name: me.name }, () => {});
  }
});

function logout() {
  socket.emit('explicitLogout');
  sessionStorage.removeItem('chatUser');
  setTimeout(() => location.reload(), 120);
}
socket.on('forceLogout', msg => { alert(msg); sessionStorage.removeItem('chatUser'); location.reload(); });

// PRIKVAČENA OBAVIJEST ADMINA (PIN)
function applyPinnedNotice(text) {
  currentPinnedText = (text || '').trim();
  const bar = document.getElementById('pinnedNoticeBar');
  const span = document.getElementById('pinnedNoticeText');
  if (!bar || !span) return;
  if (currentPinnedText) {
    span.textContent = '📌 ' + currentPinnedText;
    bar.style.display = 'flex';
  } else {
    span.textContent = '';
    bar.style.display = 'none';
  }
}

function openPinModal() {
  const inp = document.getElementById('inpPinnedNotice');
  if (inp) inp.value = currentPinnedText || '';
  const m = document.getElementById('pinModal');
  if (m) m.style.display = 'flex';
}

function savePinnedNotice() {
  const inp = document.getElementById('inpPinnedNotice');
  const txt = inp ? inp.value.trim() : '';
  socket.emit('setPinnedNotice', { text: txt });
  applyPinnedNotice(txt);
  const m = document.getElementById('pinModal');
  if (m) m.style.display = 'none';
}

function savePin() { savePinnedNotice(); }
function savePinNotice() { savePinnedNotice(); }

function clearPinnedNotice() {
  socket.emit('setPinnedNotice', { text: '' });
  applyPinnedNotice('');
  const m = document.getElementById('pinModal');
  if (m) m.style.display = 'none';
}

socket.on('pinnedNotice', data => {
  const txt = typeof data === 'string' ? data : (data?.text || '');
  applyPinnedNotice(txt);
});

// BRZE ANKETE
function openPollModal() {
  ['pollQ', 'pollOpt1', 'pollOpt2', 'pollOpt3', 'pollOpt4'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const m = document.getElementById('pollModal');
  if (m) m.style.display = 'flex';
}

function submitPoll() {
  const q = document.getElementById('pollQ')?.value.trim() || '';
  const opts = ['pollOpt1', 'pollOpt2', 'pollOpt3', 'pollOpt4']
    .map(id => document.getElementById(id)?.value.trim() || '')
    .filter(Boolean);
  if (!q || opts.length < 2) {
    alert('Upiši pitanje i barem 2 ponuđene opcije.');
    return;
  }
  const toName = activeRoom === 'main' ? null : activeRoom.replace('pvt-', '');
  socket.emit('createPoll', { room: activeRoom === 'main' ? 'main' : 'pvt', toName, question: q, options: opts });
  const m = document.getElementById('pollModal');
  if (m) m.style.display = 'none';
}

function votePoll(pollId, optIdx) {
  socket.emit('votePoll', { pollId, optIdx });
}

socket.on('pollUpdated', poll => {
  if (!poll?.id) return;
  document.querySelectorAll(`.poll-card[data-pollid="${poll.id}"]`).forEach(card => {
    card.outerHTML = buildPollHtml(poll);
  });
});

function buildPollHtml(poll) {
  if (!poll) return '';
  const total = (poll.options || []).reduce((s, o) => s + (o.votes?.length || 0), 0);
  const myName = me?.name?.toLowerCase() || '';
  const rows = (poll.options || []).map((opt, idx) => {
    const count = opt.votes?.length || 0;
    const pct = total > 0 ? Math.round((count / total) * 100) : 0;
    const voted = (opt.votes || []).some(v => v.toLowerCase() === myName);
    return `<button class="poll-opt${voted ? ' voted' : ''}" onclick="votePoll('${poll.id}', ${idx})">
      <div class="poll-bar" style="width:${pct}%"></div>
      <span class="poll-lbl">${escHtml(opt.text)}</span>
      <span class="poll-pct">${count} (${pct}%)</span>
    </button>`;
  }).join('');
  return `<div class="poll-card" data-pollid="${poll.id}">
    <div class="poll-q">📊 ${escHtml(poll.question)}</div>
    <div class="poll-opts">${rows}</div>
    <div class="poll-foot">Ukupno glasova: ${total} • Klikni opciju za glas</div>
  </div>`;
}

// ZABAVNE IGRICE
function openGamesModal() {
  const inp = document.getElementById('inp8BallQ');
  if (inp) inp.value = '';
  const m = document.getElementById('gamesModal');
  if (m) m.style.display = 'flex';
}

function runGame(cmd) {
  if (!me) return;
  if (activeRoom === 'main') {
    socket.emit('pubMsg', cmd);
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtMsg', { toId: target?.id, toName, text: cmd });
  }
  const m = document.getElementById('gamesModal');
  if (m) m.style.display = 'none';
}

function run8Ball() {
  const q = document.getElementById('inp8BallQ')?.value.trim() || 'Hoće li danas biti dobar dan?';
  runGame('/8ball ' + q);
}

// STATUS KORISNIKA
function openStatusModal() {
  document.getElementById('selStatusState').value = me?.statusState || 'online';
  document.getElementById('inpStatusText').value = me?.statusText || '';
  document.getElementById('statusModal').style.display = 'flex';
}

function saveStatus() {
  const state = document.getElementById('selStatusState').value;
  const text = document.getElementById('inpStatusText').value.trim().slice(0, 60);
  if (me) { me.statusState = state; me.statusText = text; }
  socket.emit('updateStatus', { state, text });
  document.getElementById('statusModal').style.display = 'none';
}

// SOBE I PVT KARTICE
function toggleSidebarWidth() { document.getElementById('userSidebar')?.classList.toggle('narrow'); }

function ensurePvtRoom(partnerName) {
  const roomId = 'pvt-' + partnerName;
  if (!document.getElementById('room-' + roomId)) {
    const box = document.createElement('div');
    box.id = 'room-' + roomId;
    box.className = 'room-box';
    document.getElementById('roomsWrap').appendChild(box);

    const tab = document.createElement('button');
    tab.id = 'tab-' + roomId;
    tab.className = 'tab';
    tab.innerHTML = `<span>PM: ${escHtml(partnerName)}</span><span class="close-tab" onclick="closePvt(event, '${roomId}')">✕</span>`;
    tab.onclick = () => {
      openRoom(roomId);
      tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    };
    document.getElementById('tabs').appendChild(tab);
  }
  const key = partnerName.toLowerCase();
  if (!loadedPvtHistory.has(key)) {
    loadedPvtHistory.add(key);
    socket.emit('getPvtHistory', { partnerName }, res => {
      if (Array.isArray(res?.history) && res.history.length) {
        const box = document.getElementById('room-' + roomId);
        if (box && box.children.length === 0) {
          res.history.forEach(m => renderPvtMessage(m, true));
          box.scrollTop = box.scrollHeight;
        }
      }
    });
  }
  return roomId;
}

function openRoom(roomId) {
  if (roomId === 'main' && activeRoom === 'main') { toggleSidebarWidth(); return; }
  activeRoom = roomId;
  cancelReply();
  const tb = document.getElementById('typingBar');
  if (tb) tb.style.display = 'none';
  closeEmojiPopup();

  document.querySelectorAll('.room-box').forEach(r => r.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));

  const box = document.getElementById('room-' + roomId);
  if (box) { box.classList.add('active'); box.scrollTop = box.scrollHeight; }

  if (roomId === 'main') {
    const t = document.getElementById('tabMain');
    if (t) {
      t.classList.add('active'); t.classList.remove('unread');
      t.textContent = 'Glavna soba';
    }
  } else {
    const t = document.getElementById('tab-' + roomId);
    if (t) {
      t.classList.add('active'); t.classList.remove('unread');
      t.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
    pvtUnread.delete(roomId.replace('pvt-', '').toLowerCase());
    renderUsers();
  }
}

function closePvt(e, roomId) {
  e.stopPropagation();
  document.getElementById('tab-' + roomId)?.remove();
  document.getElementById('room-' + roomId)?.remove();
  if (activeRoom === roomId) openRoom('main');
}

// ODGOVOR NA PORUKU (REPLY)
function setReply(from, text) {
  const cleanText = (text || '').trim().slice(0, 120) || 'Poruka';
  replyTarget = { from, text: cleanText };
  const bar = document.getElementById('replyBar');
  const lbl = document.getElementById('replyBarText');
  const inp = document.getElementById('msgInput');
  if (lbl) lbl.textContent = `↩️ Odgovaraš prema ${from}: „${cleanText}”`;
  if (bar) bar.style.display = 'flex';
  if (inp) {
    inp.placeholder = `Odgovor prema ${from}: napiši poruku...`;
    inp.focus();
  }
}

function cancelReply() {
  replyTarget = null;
  const bar = document.getElementById('replyBar');
  const inp = document.getElementById('msgInput');
  if (bar) bar.style.display = 'none';
  if (inp) inp.placeholder = 'Napiši poruku, @ime, /anketa, /kocka ili zalijepi link...';
}

function buildReplyQuoteHtml(r) {
  if (!r || !r.from) return '';
  const txt = (r.text || r.snippet || '').trim();
  const label = txt ? `${escHtml(r.from)}: ${escHtml(txt)}` : escHtml(r.from);
  return `<div class="reply-quote">↩️ ${label}</div>`;
}

// SLANJE I PRIKAZ PORUKA
function sendMsg() {
  const inp = document.getElementById('msgInput');
  const text = inp?.value.trim() || '';
  if (!text || !me) return;
  closeEmojiPopup();

  if (text.toLowerCase() === '/anketa') {
    inp.value = '';
    openPollModal();
    return;
  }

  const payloadReply = replyTarget ? { from: replyTarget.from, text: replyTarget.text } : null;

  if (activeRoom === 'main') {
    socket.emit('pubMsg', { text, replyTo: payloadReply });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtMsg', { toId: target?.id, toName, text, replyTo: payloadReply });
  }
  inp.value = '';
  cancelReply();
}

function mentionUser(name) {
  const inp = document.getElementById('msgInput');
  if (!inp) return;
  inp.value = `@${name} ` + inp.value;
  inp.focus();
}

socket.on('sys', text => {
  const box = document.getElementById('room-main');
  if (!box) return;
  const div = document.createElement('div');
  div.className = 'sys-msg';
  div.textContent = text;
  box.appendChild(div);
  if (activeRoom === 'main') box.scrollTop = box.scrollHeight;
});

socket.on('clearMain', adminName => {
  const box = document.getElementById('room-main');
  if (box) box.innerHTML = `<div class="sys-msg">🧹 Admin 👑 ${escHtml(adminName)} je očistio/la glavnu sobu.</div>`;
});

function renderPubMessage(data, silent = false) {
  if (!data || blockedUsers.has((data.from || '').toLowerCase())) return;
  const box = document.getElementById('room-main');
  if (!box) return;
  const isMine = me && data.from.toLowerCase() === me.name.toLowerCase();
  const isMentioned = me && !isMine && (data.html || '').toLowerCase().includes('@' + me.name.toLowerCase());

  const div = document.createElement('div');
  div.className = 'msg' + (isMentioned ? ' mentioned' : '') + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.isAdmin ? '👑 ' : '';
  const color = data.color || (data.isAdmin ? '#f9e2af' : '#89b4fa');
  const quoteHtml = buildReplyQuoteHtml(data.replyTo);
  const editedTag = data.edited ? ` <span class="edited-tag">(uređeno)</span>` : '';
  const bodyHtml = data.poll ? buildPollHtml(data.poll) : `${data.html}${editedTag}`;

  div.innerHTML = `<div class="meta">
    <span><span class="author" style="color:${color}" onclick="mentionUser('${escAttr(data.from)}')">${crown}${escHtml(data.from)}</span> • ${data.time}</span>
    <span class="msg-actions"></span>
  </div>${quoteHtml}<div class="msg-body">${bodyHtml}</div>`;

  const actSpan = div.querySelector('.msg-actions');
  const repBtn = document.createElement('button');
  repBtn.className = 'act-msg-btn';
  repBtn.title = 'Odgovori';
  repBtn.textContent = '↩️';
  const snippet = data.rawText || (data.poll ? data.poll.question : '') || (div.querySelector('.msg-body')?.textContent || '').trim() || 'Poruka';
  repBtn.onclick = () => setReply(data.from, snippet);
  actSpan.appendChild(repBtn);

  if (isMine && data.msgId && data.rawText && !data.poll) {
    const editBtn = document.createElement('button');
    editBtn.className = 'act-msg-btn';
    editBtn.title = 'Uredi poruku (do 60s)';
    editBtn.textContent = '✏️';
    editBtn.onclick = () => editOwnMessage(data.msgId, data.rawText);
    actSpan.appendChild(editBtn);
  }

  if (me?.isAdmin && data.msgId) {
    const delBtn = document.createElement('button');
    delBtn.className = 'del-msg-btn';
    delBtn.title = 'Obriši poruku';
    delBtn.textContent = '🗑️';
    delBtn.onclick = () => deleteMainMsg(data.msgId);
    actSpan.appendChild(delBtn);
  }

  box.appendChild(div);

  if (!silent) {
    if (!isMine) playPing(isMentioned);
    if (activeRoom === 'main') {
      box.scrollTop = box.scrollHeight;
    } else {
      const tabMain = document.getElementById('tabMain');
      if (tabMain) {
        tabMain.classList.add('unread');
        tabMain.textContent = '💬 Glavna soba';
      }
    }
  }
}

socket.on('pubMsg', data => renderPubMessage(data, false));

function renderPvtMessage(data, silent = false) {
  if (!me || !data) return;
  if (blockedUsers.has((data.fromName || '').toLowerCase())) return;
  const isMine = data.fromName.toLowerCase() === me.name.toLowerCase();
  const partner = isMine ? data.toName : data.fromName;
  const roomId = ensurePvtRoom(partner);
  const box = document.getElementById('room-' + roomId);
  if (!box) return;

  const div = document.createElement('div');
  div.className = 'msg' + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  const crown = data.fromAdmin ? '👑 ' : '';
  const color = data.fromColor || (data.fromAdmin ? '#f9e2af' : '#89b4fa');
  const quoteHtml = buildReplyQuoteHtml(data.replyTo);
  const bodyHtml = data.poll ? buildPollHtml(data.poll) : data.html;

  div.innerHTML = `<div class="meta">
    <span><span class="author" style="color:${color}">${crown}${escHtml(data.fromName)}</span> • ${data.time}</span>
    <span class="msg-actions"></span>
  </div>${quoteHtml}<div class="msg-body">${bodyHtml}</div>`;

  const actSpan = div.querySelector('.msg-actions');
  const repBtn = document.createElement('button');
  repBtn.className = 'act-msg-btn';
  repBtn.title = 'Odgovori';
  repBtn.textContent = '↩️';
  const snippet = data.rawText || (data.poll ? data.poll.question : '') || (div.querySelector('.msg-body')?.textContent || '').trim() || 'Poruka';
  repBtn.onclick = () => setReply(data.fromName, snippet);
  actSpan.appendChild(repBtn);

  box.appendChild(div);

  if (!silent) {
    if (!isMine) {
      playPing(true);
      const tb = document.getElementById('typingBar');
      if (tb) tb.style.display = 'none';
    }
    if (activeRoom === roomId) {
      box.scrollTop = box.scrollHeight;
    } else if (!isMine) {
      document.getElementById('tab-' + roomId)?.classList.add('unread');
      pvtUnread.add(partner.toLowerCase());
      renderUsers();
    }
  }
}

socket.on('pvtMsg', data => renderPvtMessage(data, false));

// UREĐIVANJE I BRISANJE PORUKA
function editOwnMessage(msgId, oldText) {
  const next = prompt('Uredi svoju poruku (moguće unutar 60 sekundi):', oldText);
  if (next === null) return;
  const trimmed = next.trim();
  if (!trimmed || trimmed === oldText) return;
  socket.emit('editMsg', { msgId, text: trimmed });
}

socket.on('msgEdited', data => {
  const row = document.querySelector(`.msg[data-row-msgid="${data.msgId}"] .msg-body`);
  if (row) row.innerHTML = `${data.html} <span class="edited-tag">(uređeno)</span>`;
});

function deleteMainMsg(msgId) { socket.emit('deleteMsg', { msgId }); }
socket.on('msgDeleted', data => {
  document.querySelectorAll(`.msg[data-row-msgid="${data.msgId}"]`).forEach(el => el.remove());
});

socket.on('typing', data => {
  if (activeRoom === 'pvt-' + data.fromName) {
    const bar = document.getElementById('typingBar');
    if (!bar) return;
    bar.textContent = `✍️ ${data.fromName} piše...`;
    bar.style.display = 'block';
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => { bar.style.display = 'none'; }, 2000);
  }
});

// SLIKE IZ GALERIJE
function handleImageSelect(e) {
  const file = e.target.files?.[0];
  if (!file || !me) return;
  e.target.value = '';

  const reader = new FileReader();
  reader.onload = ev => {
    const img = new Image();
    img.onload = () => {
      const maxW = 640;
      let w = img.width, h = img.height;
      if (w > maxW) { h = Math.round(h * (maxW / w)); w = maxW; }
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.78);

      if (activeRoom === 'main') {
        socket.emit('pubImg', { img: dataUrl });
      } else {
        const toName = activeRoom.replace('pvt-', '');
        const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
        socket.emit('pvtImg', { toId: target?.id, toName, img: dataUrl });
      }
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function deleteImg(msgId) {
  if (activeRoom === 'main') {
    socket.emit('deleteImg', { room: 'main', msgId });
  } else {
    socket.emit('deleteImg', { room: 'pvt', toName: activeRoom.replace('pvt-', ''), msgId });
  }
}

socket.on('imgDeleted', data => {
  document.querySelectorAll(`.img-wrap[data-msgid="${data.msgId}"]`).forEach(el => {
    el.outerHTML = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
  });
});

function openLightbox(src) {
  document.getElementById('lightboxImg').src = src;
  document.getElementById('lightbox').style.display = 'flex';
}

// UNIVERZALNE GLASOVNE PORUKE (16kHz MONO WAV)
let audioCtxRec = null;
let recStream = null;
let recProcessor = null;
let recChunks = [];
let recSampleRate = 16000;
let isRecording = false;
let recTimer = null;
let recSeconds = 0;

function downsampleBuffer(buffer, inputRate, targetRate) {
  if (targetRate === inputRate) return buffer;
  const ratio = inputRate / targetRate;
  const newLen = Math.round(buffer.length / ratio);
  const result = new Float32Array(newLen);
  let offsetResult = 0, offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0, count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function encodeWavBase64(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return 'data:audio/wav;base64,' + btoa(binary);
}

async function toggleVoiceRecord() {
  if (!me) return;
  const btn = document.getElementById('btnVoice');

  if (isRecording) {
    isRecording = false;
    clearInterval(recTimer);
    if (btn) { btn.classList.remove('recording'); btn.textContent = '🎤'; }
    try { recProcessor?.disconnect(); } catch (_) {}
    recStream?.getTracks().forEach(t => t.stop());

    let totalLen = 0;
    recChunks.forEach(c => totalLen += c.length);
    const merged = new Float32Array(totalLen);
    let pos = 0;
    recChunks.forEach(c => { merged.set(c, pos); pos += c.length; });
    recChunks = [];

    const downsampled = downsampleBuffer(merged, recSampleRate, 16000);
    if (downsampled.length < 3200) return;
    const dataUrl = encodeWavBase64(downsampled, 16000);

    if (activeRoom === 'main') {
      socket.emit('pubVoice', { audio: dataUrl });
    } else {
      const toName = activeRoom.replace('pvt-', '');
      const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
      socket.emit('pvtVoice', { toId: target?.id, toName, audio: dataUrl });
    }
    return;
  }

  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    audioCtxRec = new AudioCtx();
    recSampleRate = audioCtxRec.sampleRate || 44100;
    const source = audioCtxRec.createMediaStreamSource(recStream);
    recProcessor = audioCtxRec.createScriptProcessor(4096, 1, 1);
    recChunks = [];

    recProcessor.onaudioprocess = e => {
      if (!isRecording) return;
      recChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };

    source.connect(recProcessor);
    recProcessor.connect(audioCtxRec.destination);
    isRecording = true;
    recSeconds = 0;
    if (btn) { btn.classList.add('recording'); btn.textContent = '⏹ 0s'; }

    recTimer = setInterval(() => {
      recSeconds++;
      if (btn) btn.textContent = `⏹ ${recSeconds}s`;
      if (recSeconds >= 12 && isRecording) toggleVoiceRecord();
    }, 1000);
  } catch (_) {
    alert('Nije dopušten pristup mikrofonu na ovom uređaju.');
  }
}

function deleteVoice(msgId) {
  if (activeRoom === 'main') {
    socket.emit('deleteVoice', { room: 'main', msgId });
  } else {
    socket.emit('deleteVoice', { room: 'pvt', toName: activeRoom.replace('pvt-', ''), msgId });
  }
}

socket.on('voiceDeleted', data => {
  document.querySelectorAll(`.voice-wrap[data-msgid="${data.msgId}"]`).forEach(el => {
    el.outerHTML = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
  });
});

// LISTA KORISNIKA, BLOKIRANJE I STATUSI
function toggleBlockUser(name) {
  const key = name.toLowerCase();
  if (blockedUsers.has(key)) {
    blockedUsers.delete(key);
  } else {
    blockedUsers.add(key);
  }
  localStorage.setItem('chatBlockedUsers', JSON.stringify([...blockedUsers]));
  renderUsers();
}

socket.on('userList', list => { onlineUsers = list; renderUsers(); });

function renderUsers() {
  const uc = document.getElementById('userCount');
  if (uc) uc.textContent = `Online (${onlineUsers.length})`;
  const ul = document.getElementById('userList');
  if (!ul) return;
  ul.innerHTML = '';

  onlineUsers.forEach(u => {
    const isMe = me && u.name.toLowerCase() === me.name.toLowerCase();
    const isBlocked = blockedUsers.has(u.name.toLowerCase());
    const isUnread = !isBlocked && pvtUnread.has(u.name.toLowerCase());

    const item = document.createElement('div');
    item.className = 'u-item' + (isUnread ? ' pvt-unread' : '');

    const row = document.createElement('div');
    row.className = 'u-row';
    const crown = u.isAdmin ? '👑 ' : '';
    const muteIcon = u.isMuted ? '🔇 ' : '';
    const color = u.color || (u.isAdmin ? '#f9e2af' : '#89b4fa');
    row.innerHTML = `<span class="u-name" style="color:${color};${isBlocked ? 'opacity:0.45;text-decoration:line-through;' : ''}">${crown}${muteIcon}${escHtml(u.name)}</span>` + (isUnread ? `<span class="pvt-badge">✉ PVT</span>` : '');
    row.onclick = () => {
      if (!isMe && !isBlocked) openRoom(ensurePvtRoom(u.name));
    };

    if (!isMe) {
      const blkBtn = document.createElement('button');
      blkBtn.className = 'blk-btn';
      blkBtn.title = isBlocked ? 'Odblokiraj korisnika' : 'Blokiraj korisnika (sakrij poruke)';
      blkBtn.textContent = isBlocked ? '✅' : '🚫';
      blkBtn.onclick = ev => { ev.stopPropagation(); toggleBlockUser(u.name); };
      row.appendChild(blkBtn);
    }

    item.appendChild(row);

    const stState = u.statusState || 'online';
    const stText = (u.statusText || '').trim();
    if (stState !== 'online' || stText) {
      const stDiv = document.createElement('div');
      stDiv.className = 'u-status';
      const stateLabel = stState === 'busy' ? '🔴 Zauzeto' : (stState === 'away' ? '🟡 Odsutan' : '🟢');
      stDiv.textContent = stText ? `${stateLabel} • ${stText}` : stateLabel;
      stDiv.onclick = row.onclick;
      item.appendChild(stDiv);
    }

    if (me?.isAdmin && !isMe) {
      const adm = document.createElement('div');
      adm.className = 'adm-mini';
      const mAct = u.isMuted ? 'unmute' : 'mute';
      const mLbl = u.isMuted ? 'Unmute' : 'Mute';
      adm.innerHTML = `<button class="mute" onclick="admAct('${mAct}','${escAttr(u.name)}')">${mLbl}</button><button onclick="admAct('kick','${escAttr(u.name)}')">Kick</button><button class="ban" onclick="admAct('ban','${escAttr(u.name)}')">Ban</button>`;
      item.appendChild(adm);
    }
    ul.appendChild(item);
  });
}

// YOUTUBE MINI PLAYER
function pinVideo(id) {
  const mp = document.getElementById('miniPlayer');
  document.getElementById('miniFrameWrap').innerHTML = `<iframe src="https://www.youtube.com/embed/${id}?autoplay=1" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  mp.style.display = 'flex';
}

function closeMini() {
  document.getElementById('miniFrameWrap').innerHTML = '';
  document.getElementById('miniPlayer').style.display = 'none';
}

// ADMIN ALATI
function clearMainRoom() {
  if (confirm('Obrisati sve poruke u glavnoj sobi za sve korisnike?')) socket.emit('clearMain');
}

function openAdminModal() {
  socket.emit('getAdminData');
  document.getElementById('adminModal').style.display = 'flex';
}

function admAct(type, name) { socket.emit('adminAction', { type, name }); }

socket.on('adminData', data => {
  const fill = (elId, arr, actType, label) => {
    const el = document.getElementById(elId);
    if (!el) return;
    el.innerHTML = arr.length ? '' : '<div style="font-size:12px;color:var(--muted);">Nema zapisa</div>';
    arr.forEach(n => {
      const r = document.createElement('div');
      r.className = 'adm-row';
      r.innerHTML = `<span>${escHtml(n)}</span><button onclick="admAct('${actType}','${escAttr(n)}')">${label}</button>`;
      el.appendChild(r);
    });
  };
  fill('admMuted', data.muted || [], 'unmute', 'Unmute');
  fill('admBanned', data.banned || [], 'unban', 'Unban');
  fill('admKicked', data.kicked || [], 'unkick', 'Unkick');
  fill('admReg', data.registered || [], 'delReg', 'Obriši');
});

function escHtml(s) { return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
function escAttr(s) { return String(s || '').replace(/'/g, "\\'"); }
