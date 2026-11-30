const socket = io({ reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 3000 });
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
let currentReply = null;
let currentPinnedNotice = '';
let blockedUsers = new Set(JSON.parse(localStorage.getItem('blockedUsers') || '[]'));

const loadedPvtHistory = new Set();
const pvtUnread = new Set();
const sessionToken = sessionStorage.getItem('chatToken') || (Math.random().toString(36).slice(2) + Date.now());
sessionStorage.setItem('chatToken', sessionToken);

if (localStorage.getItem('chatTheme') === 'light') {
  document.body.classList.add('light');
  const btnTheme = document.getElementById('btnTheme');
  if (btnTheme) btnTheme.textContent = '🌙';
}

function toggleTheme() {
  const isLight = document.body.classList.toggle('light');
  localStorage.setItem('chatTheme', isLight ? 'light' : 'dark');
  const btnTheme = document.getElementById('btnTheme');
  if (btnTheme) btnTheme.textContent = isLight ? '🌙' : '☀️';
}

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
    const cm = document.getElementById('colorModal');
    if (cm) cm.style.display = 'none';
  });
  const cm = document.getElementById('colorModal');
  if (cm) cm.style.display = 'flex';
}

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
  const listToShow = isMobile ? QUICK_EMOJIS.slice(0, 8) : QUICK_EMOJIS;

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
  if (inp) { inp.value += e; inp.focus(); }
}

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
  const btn = document.getElementById('btnSound');
  if (btn) btn.textContent = soundEnabled ? '🔔' : '🔕';
}

function setMode(mode, btn) {
  loginMode = mode;
  document.querySelectorAll('.modes button').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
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
      const b1 = document.getElementById('btnAdminPanel');
      const b2 = document.getElementById('btnClearMain');
      const b3 = document.getElementById('btnPinNotice');
      if (b1) b1.style.display = 'inline-block';
      if (b2) b2.style.display = 'inline-block';
      if (b3) b3.style.display = 'inline-block';
    }
    if (typeof res.pinnedNotice === 'string') applyPinnedNotice(res.pinnedNotice);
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
        if (typeof res.pinnedNotice === 'string') applyPinnedNotice(res.pinnedNotice);
        if (Array.isArray(res.mainHistory)) {
          const box = document.getElementById('room-main');
          box.innerHTML = '';
          res.mainHistory.forEach(m => renderPubMessage(m, true));
          if (activeRoom === 'main') box.scrollTop = box.scrollHeight;
        }
        loadedPvtHistory.clear();
        document.querySelectorAll('.room-box').forEach(el => {
          if (el.id.startsWith('room-pvt-')) {
            const partner = el.id.replace('room-pvt-', '');
            el.innerHTML = '';
            loadedPvtHistory.add(partner.toLowerCase());
            socket.emit('getPvtHistory', { partnerName: partner }, r => {
              if (Array.isArray(r?.history)) {
                r.history.forEach(m => renderPvtMessage(m, true));
                if (activeRoom === 'pvt-' + partner) el.scrollTop = el.scrollHeight;
              }
            });
          }
        });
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

// PRIKVAČENA OBAVIJEST ADMINA
function openPinModal() {
  const inp = document.getElementById('inpPinText');
  const modal = document.getElementById('pinModal');
  if (inp) inp.value = currentPinnedNotice || '';
  if (modal) modal.style.display = 'flex';
}

function savePinnedNotice() {
  const inp = document.getElementById('inpPinText');
  const text = inp ? inp.value.trim().slice(0, 180) : '';
  socket.emit('setPinnedNotice', text);
  const modal = document.getElementById('pinModal');
  if (modal) modal.style.display = 'none';
}

function savePin() { savePinnedNotice(); }

function clearPinnedNotice() {
  socket.emit('setPinnedNotice', '');
  const modal = document.getElementById('pinModal');
  if (modal) modal.style.display = 'none';
}

function applyPinnedNotice(text) {
  currentPinnedNotice = text || '';
  const bar = document.getElementById('pinnedNoticeBar');
  const txtEl = document.getElementById('pinnedNoticeText');
  if (!bar || !txtEl) return;
  if (currentPinnedNotice) {
    txtEl.textContent = currentPinnedNotice;
    bar.style.display = 'flex';
  } else {
    bar.style.display = 'none';
  }
}

socket.on('pinnedNotice', text => applyPinnedNotice(text));

// STATUS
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

// BLOKIRANJE KORISNIKA
function toggleBlockUser(name) {
  const key = name.toLowerCase();
  if (blockedUsers.has(key)) blockedUsers.delete(key);
  else blockedUsers.add(key);
  localStorage.setItem('blockedUsers', JSON.stringify([...blockedUsers]));
  renderUsers();
}

// SOBE I TABOVI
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
    tab.onclick = () => openRoom(roomId);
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

// DVOSMJERNI REPLY S PRIKAZOM U POLJU ZA UNOS
function setReply(from, snippet) {
  const cleanText = (snippet || 'Poruka').trim().slice(0, 90);
  currentReply = { from, text: cleanText };
  const bar = document.getElementById('replyBar');
  const rText = document.getElementById('replyText');
  const inp = document.getElementById('msgInput');
  if (rText) rText.textContent = `↩️ Odgovaraš prema ${from}: "${cleanText}"`;
  if (bar) bar.style.display = 'flex';
  if (inp) {
    inp.placeholder = `Odgovor prema ${from}: napiši poruku...`;
    inp.focus();
  }
}

function cancelReply() {
  currentReply = null;
  const bar = document.getElementById('replyBar');
  const inp = document.getElementById('msgInput');
  if (bar) bar.style.display = 'none';
  if (inp) inp.placeholder = 'Napiši poruku, @ime ili zalijepi link...';
}

function buildReplyQuoteHtml(replyObj) {
  if (!replyObj || !replyObj.from) return '';
  const txt = (replyObj.text || '').trim();
  const label = txt ? `↩️ ${escHtml(replyObj.from)}: ${escHtml(txt)}` : `↩️ ${escHtml(replyObj.from)}`;
  return `<div class="reply-quote">${label}</div>`;
}

// SLANJE I UREĐIVANJE PORUKA
function sendMsg() {
  const inp = document.getElementById('msgInput');
  const text = inp ? inp.value.trim() : '';
  if (!text || !me) return;
  closeEmojiPopup();

  const payloadReply = currentReply ? { from: currentReply.from, text: currentReply.text } : null;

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

function editOwnMessage(msgId, oldText) {
  const next = prompt('Uredi svoju poruku:', oldText || '');
  if (next === null) return;
  const trimmed = next.trim();
  if (!trimmed || trimmed === oldText) return;
  socket.emit('editMsg', { room: activeRoom === 'main' ? 'main' : 'pvt', toName: activeRoom.replace('pvt-', ''), msgId, text: trimmed });
}

socket.on('msgEdited', data => {
  document.querySelectorAll(`.msg[data-row-msgid="${data.msgId}"] .msg-body`).forEach(el => {
    el.innerHTML = data.html + ` <span class="edited-tag">(uređeno)</span>`;
  });
});

function mentionUser(name) {
  const inp = document.getElementById('msgInput');
  if (inp) { inp.value = `@${name} ` + inp.value; inp.focus(); }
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

function extractSnippet(data) {
  if (data.rawText && data.rawText.trim()) return data.rawText.trim();
  if (data.html && data.html.includes('chat-img')) return '📷 Slika';
  if (data.html && data.html.includes('<audio')) return '🎤 Glasovna poruka';
  const tmp = document.createElement('div');
  tmp.innerHTML = data.html || '';
  return (tmp.textContent || 'Poruka').trim();
}

function renderPubMessage(data, silent = false) {
  if (blockedUsers.has(data.from.toLowerCase())) return;
  const box = document.getElementById('room-main');
  if (!box) return;
  const isMine = me && data.from.toLowerCase() === me.name.toLowerCase();
  const isMentioned = me && !isMine && data.html.toLowerCase().includes('@' + me.name.toLowerCase());

  const div = document.createElement('div');
  div.className = 'msg' + (isMentioned ? ' mentioned' : '') + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.isAdmin ? '👑 ' : '';
  const color = data.color || (data.isAdmin ? '#f9e2af' : '#89b4fa');
  const snippet = extractSnippet(data);

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.innerHTML = `<span><span class="author" style="color:${color}" onclick="mentionUser('${escAttr(data.from)}')">${crown}${escHtml(data.from)}</span> • ${data.time}</span>`;

  const actions = document.createElement('span');
  actions.className = 'msg-actions';

  const repBtn = document.createElement('button');
  repBtn.className = 'act-btn';
  repBtn.textContent = '↩️';
  repBtn.title = 'Odgovori';
  repBtn.onclick = () => setReply(data.from, snippet);
  actions.appendChild(repBtn);

  if (isMine && data.rawText && data.msgId && !silent) {
    const editBtn = document.createElement('button');
    editBtn.className = 'act-btn';
    editBtn.textContent = '✏️';
    editBtn.title = 'Uredi (60s)';
    editBtn.onclick = () => editOwnMessage(data.msgId, data.rawText);
    actions.appendChild(editBtn);
    setTimeout(() => editBtn.remove(), 60000);
  }

  if (me?.isAdmin && data.msgId) {
    const delBtn = document.createElement('button');
    delBtn.className = 'del-msg-btn';
    delBtn.textContent = '🗑️';
    delBtn.onclick = () => deleteMainMsg(data.msgId);
    actions.appendChild(delBtn);
  }

  meta.appendChild(actions);
  div.appendChild(meta);

  if (data.replyTo) {
    const qDiv = document.createElement('div');
    qDiv.innerHTML = buildReplyQuoteHtml(data.replyTo);
    div.appendChild(qDiv.firstChild);
  }

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.innerHTML = data.html + (data.edited ? ` <span class="edited-tag">(uređeno)</span>` : '');
  div.appendChild(body);

  box.appendChild(div);

  if (!silent) {
    if (!isMine) playPing(isMentioned);
    if (activeRoom === 'main') {
      box.scrollTop = box.scrollHeight;
    } else {
      const tabMain = document.getElementById('tabMain');
      if (tabMain) { tabMain.classList.add('unread'); tabMain.textContent = '💬 Glavna soba'; }
    }
  }
}

socket.on('pubMsg', data => renderPubMessage(data, false));

function renderPvtMessage(data, silent = false) {
  if (!me) return;
  if (blockedUsers.has(data.fromName.toLowerCase())) return;
  const isMine = data.fromName.toLowerCase() === me.name.toLowerCase();
  const partner = isMine ? data.toName : data.fromName;
  const roomId = ensurePvtRoom(partner);
  const box = document.getElementById('room-' + roomId);
  if (!box) return;

  const div = document.createElement('div');
  div.className = 'msg' + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);
  const crown = data.fromAdmin ? '👑 ' : '';
  const color = data.fromColor || (data.fromAdmin ? '#f9e2af' : '#89b4fa');
  const snippet = extractSnippet(data);

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.innerHTML = `<span><span class="author" style="color:${color}">${crown}${escHtml(data.fromName)}</span> • ${data.time}</span>`;

  const actions = document.createElement('span');
  actions.className = 'msg-actions';

  const repBtn = document.createElement('button');
  repBtn.className = 'act-btn';
  repBtn.textContent = '↩️';
  repBtn.title = 'Odgovori';
  repBtn.onclick = () => setReply(data.fromName, snippet);
  actions.appendChild(repBtn);

  if (isMine && data.rawText && data.msgId && !silent) {
    const editBtn = document.createElement('button');
    editBtn.className = 'act-btn';
    editBtn.textContent = '✏️';
    editBtn.title = 'Uredi (60s)';
    editBtn.onclick = () => editOwnMessage(data.msgId, data.rawText);
    actions.appendChild(editBtn);
    setTimeout(() => editBtn.remove(), 60000);
  }

  meta.appendChild(actions);
  div.appendChild(meta);

  if (data.replyTo) {
    const qDiv = document.createElement('div');
    qDiv.innerHTML = buildReplyQuoteHtml(data.replyTo);
    div.appendChild(qDiv.firstChild);
  }

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.innerHTML = data.html + (data.edited ? ` <span class="edited-tag">(uređeno)</span>` : '');
  div.appendChild(body);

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

function deleteMainMsg(msgId) { socket.emit('deleteMsg', { msgId }); }
socket.on('msgDeleted', data => {
  document.querySelectorAll(`.msg[data-row-msgid="${data.msgId}"]`).forEach(el => el.remove());
});

socket.on('typing', data => {
  if (blockedUsers.has(data.fromName.toLowerCase())) return;
  if (activeRoom === 'pvt-' + data.fromName) {
    const bar = document.getElementById('typingBar');
    if (bar) {
      bar.textContent = `✍️ ${data.fromName} piše...`;
      bar.style.display = 'block';
      clearTimeout(typingTimeout);
      typingTimeout = setTimeout(() => { bar.style.display = 'none'; }, 2000);
    }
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

// UNIVERZALNE GLASOVNE PORUKE (16-bit WAV za mobitel i PC)
let audioCtxRec = null;
let mediaStreamRec = null;
let scriptNodeRec = null;
let pcmSamples = [];
let isRecordingVoice = false;
let voiceTimer = null;
let voiceSec = 0;

async function toggleVoiceRecord() {
  if (!me) return;
  const btn = document.getElementById('voiceBtn');

  if (isRecordingVoice) {
    stopAndSendWav();
    return;
  }

  try {
    mediaStreamRec = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioCtxRec = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtxRec.createMediaStreamSource(mediaStreamRec);
    scriptNodeRec = audioCtxRec.createScriptProcessor(4096, 1, 1);
    pcmSamples = [];
    isRecordingVoice = true;
    voiceSec = 0;

    scriptNodeRec.onaudioprocess = e => {
      if (!isRecordingVoice) return;
      pcmSamples.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };

    source.connect(scriptNodeRec);
    scriptNodeRec.connect(audioCtxRec.destination);

    btn.classList.add('rec');
    btn.textContent = '⏹ 0s';

    voiceTimer = setInterval(() => {
      voiceSec++;
      btn.textContent = `⏹ ${voiceSec}s`;
      if (voiceSec >= 12) stopAndSendWav();
    }, 1000);
  } catch (_) {
    alert('Pristup mikrofonu nije dopušten.');
  }
}

function stopAndSendWav() {
  if (!isRecordingVoice) return;
  isRecordingVoice = false;
  clearInterval(voiceTimer);

  const btn = document.getElementById('voiceBtn');
  if (btn) { btn.classList.remove('rec'); btn.textContent = '🎤'; }

  const inputRate = audioCtxRec ? audioCtxRec.sampleRate : 44100;
  try { scriptNodeRec?.disconnect(); } catch (_) {}
  try { mediaStreamRec?.getTracks().forEach(t => t.stop()); } catch (_) {}
  try { audioCtxRec?.close(); } catch (_) {}

  if (!pcmSamples.length) return;
  const wavBase64 = encodeWavBase64(pcmSamples, inputRate, 16000);
  pcmSamples = [];

  if (activeRoom === 'main') {
    socket.emit('pubVoice', { audio: wavBase64 });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtVoice', { toId: target?.id, toName, audio: wavBase64 });
  }
}

function encodeWavBase64(chunks, inRate, outRate) {
  let totalLen = 0;
  chunks.forEach(c => totalLen += c.length);
  const flat = new Float32Array(totalLen);
  let offset = 0;
  chunks.forEach(c => { flat.set(c, offset); offset += c.length; });

  const ratio = inRate / outRate;
  const newLen = Math.floor(flat.length / ratio);
  const resampled = new Int16Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const idx = Math.floor(i * ratio);
    const s = Math.max(-1, Math.min(1, flat[idx] || 0));
    resampled[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }

  const buffer = new ArrayBuffer(44 + resampled.length * 2);
  const view = new DataView(buffer);
  const writeStr = (pos, str) => { for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i)); };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + resampled.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, outRate, true);
  view.setUint32(28, outRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, resampled.length * 2, true);

  let p = 44;
  for (let i = 0; i < resampled.length; i++, p += 2) view.setInt16(p, resampled[i], true);

  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  return 'data:audio/wav;base64,' + btoa(bin);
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

function openLightbox(src) {
  document.getElementById('lightboxImg').src = src;
  document.getElementById('lightbox').style.display = 'flex';
}

// KORISNICI, STATUSI I BLOKIRANJE
socket.on('userList', list => { onlineUsers = list; renderUsers(); });

function renderUsers() {
  document.getElementById('userCount').textContent = `Online (${onlineUsers.length})`;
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
    row.innerHTML = `<span class="u-name" style="color:${color};${isBlocked ? 'opacity:0.45;text-decoration:line-through;' : ''}">${crown}${muteIcon}${escHtml(u.name)}</span>`;

    const rightBox = document.createElement('span');
    rightBox.style.display = 'flex';
    rightBox.style.alignItems = 'center';
    rightBox.style.gap = '3px';
    if (isUnread) {
      const b = document.createElement('span');
      b.className = 'pvt-badge';
      b.textContent = '✉';
      rightBox.appendChild(b);
    }
    if (!isMe && !u.isAdmin) {
      const blkBtn = document.createElement('button');
      blkBtn.className = 'blk-btn';
      blkBtn.textContent = isBlocked ? '✅' : '🚫';
      blkBtn.title = isBlocked ? 'Odblokiraj korisnika' : 'Blokiraj korisnika';
      blkBtn.onclick = e => { e.stopPropagation(); toggleBlockUser(u.name); };
      rightBox.appendChild(blkBtn);
    }
    row.appendChild(rightBox);

    row.onclick = () => {
      if (!isMe && !isBlocked) openRoom(ensurePvtRoom(u.name));
    };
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

// MINI PLAYER
function pinVideo(id) {
  const mp = document.getElementById('miniPlayer');
  document.getElementById('miniFrameWrap').innerHTML = `<iframe src="https://www.youtube.com/embed/${id}?autoplay=1" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  mp.style.display = 'flex';
}

function closeMini() {
  document.getElementById('miniFrameWrap').innerHTML = '';
  document.getElementById('miniPlayer').style.display = 'none';
}

// ADMIN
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
function escAttr(s) { return String(s || '').replace(/'/g, "\'"); }
