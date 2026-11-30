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
let replyTarget = null;
let currentPinnedNotice = null;
let mediaStream = null;
let audioCtx = null;
let scriptNode = null;
let recordedChunks = [];
let isRecording = false;
let recordTimer = null;
let recordSeconds = 0;

const loadedPvtHistory = new Set();
const pvtUnread = new Set();
const blockedUsers = new Set(JSON.parse(localStorage.getItem('chatBlockedUsers') || '[]'));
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
  if (!inp) return;
  inp.value += e;
  inp.focus();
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
  const b = document.getElementById('btnSound');
  if (b) b.textContent = soundEnabled ? '🔔' : '🔕';
}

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
  const name = document.getElementById('inpName').value.trim();
  const pass = document.getElementById('inpPass').value.trim();
  const err = document.getElementById('loginErr');
  err.textContent = '';

  socket.emit('join', { mode: loginMode, name, pass, color: selectedColor, token: sessionToken }, res => {
    if (!res?.ok) { err.textContent = res?.err || 'Greška pri prijavi.'; return; }
    me = res.user;
    selectedColor = me.color || selectedColor;
    sessionStorage.setItem('chatUser', JSON.stringify(me));
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('chatScreen').style.display = 'flex';
    if (me.isAdmin) {
      const btnPin = document.getElementById('btnPinNotice');
      const btnAdm = document.getElementById('btnAdminPanel');
      const btnClr = document.getElementById('btnClearMain');
      if (btnPin) btnPin.style.display = 'inline-block';
      if (btnAdm) btnAdm.style.display = 'inline-block';
      if (btnClr) btnClr.style.display = 'inline-block';
    }
    if (res.pinnedNotice) applyPinnedNotice(res.pinnedNotice);
    if (Array.isArray(res.mainHistory)) {
      const box = document.getElementById('room-main');
      box.innerHTML = '';
      res.mainHistory.forEach(m => renderPubMessage(m, true));
      box.scrollTop = box.scrollHeight;
    }
    bindPinModalButtons();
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
    if (!socket.connected) {
      socket.connect();
    } else {
      socket.emit('resume', { token: sessionToken, name: me.name }, res => {
        if (res?.ok && Array.isArray(res.mainHistory)) {
          const box = document.getElementById('room-main');
          box.innerHTML = '';
          res.mainHistory.forEach(m => renderPubMessage(m, true));
          if (activeRoom === 'main') box.scrollTop = box.scrollHeight;
        }
      });
    }
  }
});

function logout() {
  socket.emit('explicitLogout');
  sessionStorage.removeItem('chatUser');
  setTimeout(() => location.reload(), 120);
}

socket.on('forceLogout', msg => {
  alert(msg);
  sessionStorage.removeItem('chatUser');
  location.reload();
});

// PRIKVAČENA OBAVIJEST ADMINA (📌) — izravno povezivanje gumba i unosa unutar #pinModal
function bindPinModalButtons() {
  const modal = document.getElementById('pinModal');
  if (!modal) return;
  const inp = modal.querySelector('input');
  const btns = Array.from(modal.querySelectorAll('button'));
  btns.forEach(btn => {
    const txt = (btn.textContent || '').toLowerCase();
    if (txt.includes('spremi')) {
      btn.onclick = e => {
        e.preventDefault();
        savePinnedNotice(inp ? inp.value : '');
      };
    } else if (txt.includes('ukloni')) {
      btn.onclick = e => {
        e.preventDefault();
        clearPinnedNotice();
      };
    }
  });
  if (inp) {
    inp.onkeydown = e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        savePinnedNotice(inp.value);
      }
    };
  }
}

function openPinModal() {
  const modal = document.getElementById('pinModal');
  if (!modal) return;
  bindPinModalButtons();
  const inp = modal.querySelector('input');
  if (inp) inp.value = currentPinnedNotice?.text || '';
  modal.style.display = 'flex';
  if (inp) setTimeout(() => inp.focus(), 50);
}

function savePinnedNotice(rawVal) {
  const modal = document.getElementById('pinModal');
  const inp = modal ? modal.querySelector('input') : null;
  const text = (typeof rawVal === 'string' ? rawVal : (inp ? inp.value : '')).trim().slice(0, 220);
  if (!text) {
    clearPinnedNotice();
    return;
  }
  const noticeObj = { text, by: me?.name || 'Admin' };
  applyPinnedNotice(noticeObj);
  socket.emit('setPinnedNotice', { text });
  if (modal) modal.style.display = 'none';
}

function savePin() { savePinnedNotice(); }

function clearPinnedNotice() {
  applyPinnedNotice(null);
  socket.emit('setPinnedNotice', { text: '' });
  const modal = document.getElementById('pinModal');
  if (modal) modal.style.display = 'none';
}

function clearPin() { clearPinnedNotice(); }

function applyPinnedNotice(notice) {
  currentPinnedNotice = notice && notice.text ? notice : null;
  let bar = document.getElementById('pinnedNoticeBar');
  if (!bar) {
    const roomsWrap = document.getElementById('roomsWrap');
    if (!roomsWrap) return;
    bar = document.createElement('div');
    bar.id = 'pinnedNoticeBar';
    roomsWrap.insertBefore(bar, roomsWrap.firstChild);
  }
  if (currentPinnedNotice && activeRoom === 'main') {
    const closeHtml = me?.isAdmin
      ? `<button style="background:none;border:none;color:inherit;font-weight:bold;cursor:pointer;padding:0 4px;" onclick="clearPinnedNotice()" title="Ukloni obavijest">✕</button>`
      : '';
    bar.innerHTML = `<span class="pin-text">📌 <b>Obavijest:</b> ${escHtml(currentPinnedNotice.text)}</span>${closeHtml}`;
    bar.style.display = 'flex';
  } else {
    bar.style.display = 'none';
  }
}

socket.on('pinnedNotice', notice => applyPinnedNotice(notice));

// STATUSI
function openStatusModal() {
  const sel = document.getElementById('selStatusState');
  const inp = document.getElementById('inpStatusText');
  if (sel) sel.value = me?.statusState || 'online';
  if (inp) inp.value = me?.statusText || '';
  const sm = document.getElementById('statusModal');
  if (sm) sm.style.display = 'flex';
}

function saveStatus() {
  const state = document.getElementById('selStatusState').value;
  const text = document.getElementById('inpStatusText').value.trim().slice(0, 60);
  if (me) { me.statusState = state; me.statusText = text; }
  socket.emit('updateStatus', { state, text });
  const sm = document.getElementById('statusModal');
  if (sm) sm.style.display = 'none';
}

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

  applyPinnedNotice(currentPinnedNotice);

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

// DVOSMJERNI REPLY (↩️)
function getReplyPreviewText(m) {
  const raw = (m?.rawText || '').trim();
  if (raw) return raw.slice(0, 80);
  const html = String(m?.html || '');
  if (html.includes('chat-voice')) return '🎤 Glasovna poruka';
  if (html.includes('chat-img')) return '📷 Slika';
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const plain = (tmp.textContent || tmp.innerText || '').trim();
  return plain ? plain.slice(0, 80) : 'Poruka';
}

function setReply(from, text) {
  const cleanFrom = String(from || '').trim().slice(0, 24);
  const cleanText = String(text || '').trim().slice(0, 80) || 'Poruka';
  replyTarget = { from: cleanFrom, text: cleanText };

  let bar = document.getElementById('replyBar');
  if (!bar) {
    const emojiWrap = document.getElementById('emojiWrap');
    bar = document.createElement('div');
    bar.id = 'replyBar';
    emojiWrap.parentNode.insertBefore(bar, emojiWrap);
  }
  bar.innerHTML = `<span class="reply-preview">↩️ Odgovaraš prema <b>${escHtml(cleanFrom)}</b>: „${escHtml(cleanText)}”</span><button class="hdr-btn danger" style="padding:2px 7px;font-size:11px;" onclick="cancelReply()">✕</button>`;
  bar.style.display = 'flex';

  const inp = document.getElementById('msgInput');
  if (inp) {
    inp.placeholder = `Odgovor prema ${cleanFrom}: napiši poruku...`;
    inp.focus();
  }
}

function cancelReply() {
  replyTarget = null;
  const bar = document.getElementById('replyBar');
  if (bar) bar.style.display = 'none';
  const inp = document.getElementById('msgInput');
  if (inp) inp.placeholder = 'Napiši poruku, @ime ili zalijepi link...';
}

function buildReplyQuoteHtml(replyObj) {
  if (!replyObj || !replyObj.from) return '';
  const txt = String(replyObj.text || '').trim();
  return `<div class="reply-quote">↩️ <b>${escHtml(replyObj.from)}</b>${txt ? `: ${escHtml(txt)}` : ''}</div>`;
}

function sendMsg() {
  const inp = document.getElementById('msgInput');
  const text = inp.value.trim();
  if (!text || !me) return;
  closeEmojiPopup();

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
  if (blockedUsers.has(String(data.from || '').toLowerCase())) return;
  const box = document.getElementById('room-main');
  if (!box) return;
  const isMine = me && data.from.toLowerCase() === me.name.toLowerCase();
  const isMentioned = me && !isMine && data.html.toLowerCase().includes('@' + me.name.toLowerCase());

  const div = document.createElement('div');
  div.className = 'msg' + (isMentioned ? ' mentioned' : '') + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.isAdmin ? '👑 ' : '';
  const color = data.color || (data.isAdmin ? '#f9e2af' : '#89b4fa');
  const quoteHtml = buildReplyQuoteHtml(data.replyTo);
  const editedTag = data.edited ? `<span class="edited-tag">(uređeno)</span>` : '';

  const meta = document.createElement('div');
  meta.className = 'meta';
  const leftSpan = document.createElement('span');
  leftSpan.innerHTML = `<span class="author" style="color:${color}" onclick="mentionUser('${escAttr(data.from)}')">${crown}${escHtml(data.from)}</span> • ${data.time} ${editedTag}`;
  meta.appendChild(leftSpan);

  const actions = document.createElement('span');
  actions.className = 'msg-actions';

  const replyBtn = document.createElement('button');
  replyBtn.className = 'msg-act-btn';
  replyBtn.title = 'Odgovori';
  replyBtn.textContent = '↩️';
  replyBtn.onclick = () => setReply(data.from, getReplyPreviewText(data));
  actions.appendChild(replyBtn);

  if (isMine && data.rawText && data.msgId && (Date.now() - (data.createdAt || Date.now()) < 60000)) {
    const editBtn = document.createElement('button');
    editBtn.className = 'msg-act-btn';
    editBtn.title = 'Uredi poruku (unutar 60s)';
    editBtn.textContent = '✏️';
    editBtn.onclick = () => editOwnMessage('main', '', data.msgId, data.rawText);
    actions.appendChild(editBtn);
  }

  if (me?.isAdmin && data.msgId) {
    const delBtn = document.createElement('button');
    delBtn.className = 'del-msg-btn';
    delBtn.textContent = '🗑️ Obriši';
    delBtn.onclick = () => deleteMainMsg(data.msgId);
    actions.appendChild(delBtn);
  }

  meta.appendChild(actions);
  div.appendChild(meta);

  const bodyDiv = document.createElement('div');
  bodyDiv.className = 'msg-body';
  bodyDiv.innerHTML = `${quoteHtml}<div class="msg-content">${data.html}</div>`;
  div.appendChild(bodyDiv);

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
  if (!me) return;
  const isMine = data.fromName.toLowerCase() === me.name.toLowerCase();
  const partner = isMine ? data.toName : data.fromName;
  if (!isMine && blockedUsers.has(String(partner || '').toLowerCase())) return;

  const roomId = ensurePvtRoom(partner);
  const box = document.getElementById('room-' + roomId);
  if (!box) return;

  const div = document.createElement('div');
  div.className = 'msg' + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.fromAdmin ? '👑 ' : '';
  const color = data.fromColor || (data.fromAdmin ? '#f9e2af' : '#89b4fa');
  const quoteHtml = buildReplyQuoteHtml(data.replyTo);
  const editedTag = data.edited ? `<span class="edited-tag">(uređeno)</span>` : '';

  const meta = document.createElement('div');
  meta.className = 'meta';
  const leftSpan = document.createElement('span');
  leftSpan.innerHTML = `<span class="author" style="color:${color}">${crown}${escHtml(data.fromName)}</span> • ${data.time} ${editedTag}`;
  meta.appendChild(leftSpan);

  const actions = document.createElement('span');
  actions.className = 'msg-actions';

  const replyBtn = document.createElement('button');
  replyBtn.className = 'msg-act-btn';
  replyBtn.title = 'Odgovori';
  replyBtn.textContent = '↩️';
  replyBtn.onclick = () => setReply(data.fromName, getReplyPreviewText(data));
  actions.appendChild(replyBtn);

  if (isMine && data.rawText && data.msgId && (Date.now() - (data.createdAt || Date.now()) < 60000)) {
    const editBtn = document.createElement('button');
    editBtn.className = 'msg-act-btn';
    editBtn.title = 'Uredi poruku (unutar 60s)';
    editBtn.textContent = '✏️';
    editBtn.onclick = () => editOwnMessage('pvt', partner, data.msgId, data.rawText);
    actions.appendChild(editBtn);
  }

  meta.appendChild(actions);
  div.appendChild(meta);

  const bodyDiv = document.createElement('div');
  bodyDiv.className = 'msg-body';
  bodyDiv.innerHTML = `${quoteHtml}<div class="msg-content">${data.html}</div>`;
  div.appendChild(bodyDiv);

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

// UREĐIVANJE PORUKE (✏️)
function editOwnMessage(room, toName, msgId, oldText) {
  const updated = prompt('Uredi svoju poruku:', oldText);
  if (updated === null) return;
  const trimmed = updated.trim();
  if (!trimmed || trimmed === oldText) return;
  socket.emit('editMsg', { room, toName, msgId, text: trimmed });
}

socket.on('msgEdited', data => {
  document.querySelectorAll(`.msg[data-row-msgid="${data.msgId}"]`).forEach(row => {
    const contentEl = row.querySelector('.msg-content');
    if (contentEl) contentEl.innerHTML = data.html;
    const leftMeta = row.querySelector('.meta > span');
    if (leftMeta && !leftMeta.querySelector('.edited-tag')) {
      const tag = document.createElement('span');
      tag.className = 'edited-tag';
      tag.textContent = '(uređeno)';
      leftMeta.appendChild(document.createTextNode(' '));
      leftMeta.appendChild(tag);
    }
  });
});

function deleteMainMsg(msgId) { socket.emit('deleteMsg', { msgId }); }
socket.on('msgDeleted', data => {
  document.querySelectorAll(`.msg[data-row-msgid="${data.msgId}"]`).forEach(el => el.remove());
});

socket.on('typing', data => {
  if (blockedUsers.has(String(data.fromName || '').toLowerCase())) return;
  if (activeRoom === 'pvt-' + data.fromName) {
    const bar = document.getElementById('typingBar');
    if (!bar) return;
    bar.textContent = `✍️ ${data.fromName} piše...`;
    bar.style.display = 'block';
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => { bar.style.display = 'none'; }, 2000);
  }
});

// SLIKE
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

// UNIVERZALNE WAV GLASOVNE PORUKE (16 kHz mono WAV — radi na mobitelu i PC-u)
async function toggleVoiceRecord() {
  if (!me) return;
  if (isRecording) {
    stopVoiceRecord(true);
    return;
  }

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioContextClass();
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    const source = audioCtx.createMediaStreamSource(mediaStream);
    scriptNode = audioCtx.createScriptProcessor(4096, 1, 1);
    recordedChunks = [];
    const inputSampleRate = audioCtx.sampleRate;

    scriptNode.onaudioprocess = e => {
      if (!isRecording) return;
      const channelData = e.inputBuffer.getChannelData(0);
      recordedChunks.push(new Float32Array(channelData));
    };

    source.connect(scriptNode);
    scriptNode.connect(audioCtx.destination);

    isRecording = true;
    recordSeconds = 0;

    const btn = document.getElementById('voiceBtn');
    if (btn) {
      btn.classList.add('recording');
      btn.textContent = '⏹ 0s';
    }

    recordTimer = setInterval(() => {
      recordSeconds++;
      if (btn) btn.textContent = `⏹ ${recordSeconds}s`;
      if (recordSeconds >= 12) stopVoiceRecord(true, inputSampleRate);
    }, 1000);

    window._currentSampleRate = inputSampleRate;
  } catch (_) {
    alert('Nije moguće pristupiti mikrofonu. Provjeri dozvole u pregledniku.');
  }
}

function stopVoiceRecord(shouldSend = true, forcedRate = null) {
  if (!isRecording) return;
  isRecording = false;
  clearInterval(recordTimer);

  const sampleRate = forcedRate || window._currentSampleRate || 44100;
  try { scriptNode?.disconnect(); } catch (_) {}
  try { mediaStream?.getTracks().forEach(t => t.stop()); } catch (_) {}
  try { audioCtx?.close(); } catch (_) {}

  const btn = document.getElementById('voiceBtn');
  if (btn) {
    btn.classList.remove('recording');
    btn.textContent = '🎤';
  }

  if (!shouldSend || !recordedChunks.length) return;

  const totalLen = recordedChunks.reduce((acc, arr) => acc + arr.length, 0);
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const chunk of recordedChunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const wavDataUrl = encodeWavBase64(merged, sampleRate, 16000);
  if (activeRoom === 'main') {
    socket.emit('pubVoice', { audio: wavDataUrl });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtVoice', { toId: target?.id, toName, audio: wavDataUrl });
  }
}

function encodeWavBase64(samples, inRate, outRate) {
  const ratio = inRate / outRate;
  const newLength = Math.round(samples.length / ratio);
  const resampled = new Int16Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const idx = Math.min(samples.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, samples[idx]));
    resampled[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }

  const dataByteLength = resampled.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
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
  view.setUint32(40, dataByteLength, true);

  let byteOffset = 44;
  for (let i = 0; i < resampled.length; i++, byteOffset += 2) {
    view.setInt16(byteOffset, resampled[i], true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return 'data:audio/wav;base64,' + btoa(binary);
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

// BLOKIRANJE KORISNIKA (🚫) I POPIS SVIH ONLINE KORISNIKA (UKLJUČUJUĆI ADMINA)
function toggleBlockUser(e, name) {
  e.stopPropagation();
  const key = String(name || '').toLowerCase();
  if (!key) return;
  if (blockedUsers.has(key)) {
    blockedUsers.delete(key);
  } else {
    blockedUsers.add(key);
  }
  localStorage.setItem('chatBlockedUsers', JSON.stringify(Array.from(blockedUsers)));
  renderUsers();
}

socket.on('userList', list => {
  onlineUsers = Array.isArray(list) ? list : [];
  renderUsers();
});

function renderUsers() {
  const uc = document.getElementById('userCount');
  if (uc) uc.textContent = `Online (${onlineUsers.length})`;
  const ul = document.getElementById('userList');
  if (!ul) return;
  ul.innerHTML = '';

  onlineUsers.forEach(u => {
    const isMe = me && u.name.toLowerCase() === me.name.toLowerCase();
    const isUnread = pvtUnread.has(u.name.toLowerCase());
    const isBlocked = blockedUsers.has(u.name.toLowerCase());
    const item = document.createElement('div');
    item.className = 'u-item' + (isUnread ? ' pvt-unread' : '') + (isBlocked ? ' u-blocked' : '');

    const row = document.createElement('div');
    row.className = 'u-row';
    const crown = u.isAdmin ? '👑 ' : '';
    const muteIcon = u.isMuted ? '🔇 ' : '';
    const color = u.color || (u.isAdmin ? '#f9e2af' : '#89b4fa');
    const blockBtnHtml = (!isMe && !u.isAdmin)
      ? `<button class="u-block-btn" title="${isBlocked ? 'Odblokiraj korisnika' : 'Blokiraj korisnika'}" onclick="toggleBlockUser(event, '${escAttr(u.name)}')">${isBlocked ? '✅' : '🚫'}</button>`
      : '';

    row.innerHTML = `<span class="u-name" style="color:${color}">${crown}${muteIcon}${escHtml(u.name)}</span><span style="display:flex;align-items:center;gap:3px;">${isUnread ? `<span class="pvt-badge">✉ PVT</span>` : ''}${blockBtnHtml}</span>`;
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

function pinVideo(id) {
  const mp = document.getElementById('miniPlayer');
  const wrap = document.getElementById('miniFrameWrap');
  if (!mp || !wrap) return;
  wrap.innerHTML = `<iframe src="https://www.youtube.com/embed/${id}?autoplay=1" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  mp.style.display = 'flex';
}

function closeMini() {
  const mp = document.getElementById('miniPlayer');
  const wrap = document.getElementById('miniFrameWrap');
  if (wrap) wrap.innerHTML = '';
  if (mp) mp.style.display = 'none';
}

function clearMainRoom() {
  if (confirm('Obrisati sve poruke u glavnoj sobi za sve korisnike?')) socket.emit('clearMain');
}

function openAdminModal() {
  socket.emit('getAdminData');
  const am = document.getElementById('adminModal');
  if (am) am.style.display = 'flex';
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

bindPinModalButtons();
