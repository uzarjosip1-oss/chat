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

// Glasovne poruke
let isRecording = false;
let recStream = null;
let recAudioCtx = null;
let recProcessor = null;
let recSource = null;
let recChunks = [];
let recTimer = null;
let recSeconds = 0;

const loadedPvtHistory = new Set();
const pvtUnread = new Set();
const blockedUsers = new Set(JSON.parse(localStorage.getItem('chatBlockedUsers') || '[]'));

const sessionToken = sessionStorage.getItem('chatToken') || (Math.random().toString(36).slice(2) + Date.now());
sessionStorage.setItem('chatToken', sessionToken);

if (localStorage.getItem('chatTheme') === 'light') {
  document.body.classList.add('light');
  const btnT = document.getElementById('btnTheme');
  if (btnT) btnT.textContent = '🌙';
}

function toggleTheme() {
  const isLight = document.body.classList.toggle('light');
  localStorage.setItem('chatTheme', isLight ? 'light' : 'dark');
  const btnT = document.getElementById('btnTheme');
  if (btnT) btnT.textContent = isLight ? '🌙' : '☀️';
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
  const listToShow = isMobile ? QUICK_EMOJIS.slice(0, 8) : QUICK_EMOJIS;

  listToShow.forEach(e => {
    const b = document.createElement('button');
    b.className = 'em-btn';
    b.textContent = e;
    b.onclick = () => addEmoji(e);
    qBox.appendChild(b);
  });
  const more = document.createElement('button');
  more.className = 'em-more';
  more.textContent = '😊 Više (300+)';
  more.onclick = e => {
    e.stopPropagation();
    const pop = document.getElementById('emojiPopup');
    if (pop) pop.classList.toggle('open');
  };
  qBox.appendChild(more);

  EMOJI_CATS.forEach(cat => {
    const sec = document.createElement('div');
    sec.innerHTML = `<div class="em-cat-title">${cat.name}</div>`;
    const grid = document.createElement('div');
    grid.className = 'em-cat-grid';
    cat.list.forEach(e => {
      const b = document.createElement('button');
      b.className = 'em-btn';
      b.textContent = e;
      b.onclick = () => addEmoji(e);
      grid.appendChild(b);
    });
    sec.appendChild(grid);
    pBody.appendChild(sec);
  });
}
initEmojis();

function closeEmojiPopup() {
  const pop = document.getElementById('emojiPopup');
  if (pop) pop.classList.remove('open');
}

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
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.16);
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
  if (btn) btn.classList.add('active');
  const pass = document.getElementById('inpPass');
  const name = document.getElementById('inpName');
  if (pass) pass.style.display = mode === 'guest' ? 'none' : 'block';
  if (mode === 'admin' && name && !name.value) name.value = 'Admin';
}

function enterChat() {
  const name = (document.getElementById('inpName')?.value || '').trim();
  const pass = (document.getElementById('inpPass')?.value || '').trim();
  const err = document.getElementById('loginErr');
  if (err) err.textContent = '';

  socket.emit('join', { mode: loginMode, name, pass, color: selectedColor, token: sessionToken }, res => {
    if (!res?.ok) {
      if (err) err.textContent = res?.err || 'Greška pri prijavi.';
      return;
    }
    me = res.user;
    selectedColor = me.color || selectedColor;
    sessionStorage.setItem('chatUser', JSON.stringify(me));
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('chatScreen').style.display = 'flex';

    if (me.isAdmin) {
      const btnAdm = document.getElementById('btnAdminPanel');
      const btnClr = document.getElementById('btnClearMain');
      const btnPin = document.getElementById('btnPinNotice');
      if (btnAdm) btnAdm.style.display = 'inline-block';
      if (btnClr) btnClr.style.display = 'inline-block';
      if (btnPin) btnPin.style.display = 'inline-block';
    }

    if (res.pinnedNotice !== undefined) {
      applyPinnedNotice(res.pinnedNotice);
    }

    if (Array.isArray(res.mainHistory)) {
      const box = document.getElementById('room-main');
      if (box) {
        box.innerHTML = '';
        res.mainHistory.forEach(m => renderPubMessage(m, true));
        box.scrollTop = box.scrollHeight;
      }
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
  if (cs) {
    cs.textContent = '● Povezano sa serverom';
    cs.style.color = '#2ecc71';
  }
  const saved = sessionStorage.getItem('chatUser');
  if (saved && me) {
    const u = JSON.parse(saved);
    socket.emit('resume', { token: sessionToken, name: u.name }, res => {
      if (res?.ok) {
        me = res.user;
        if (res.pinnedNotice !== undefined) applyPinnedNotice(res.pinnedNotice);
        if (Array.isArray(res.mainHistory)) {
          const box = document.getElementById('room-main');
          if (box) {
            box.innerHTML = '';
            res.mainHistory.forEach(m => renderPubMessage(m, true));
            if (activeRoom === 'main') box.scrollTop = box.scrollHeight;
          }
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
  if (cs) {
    cs.textContent = '● Ponovno spajanje...';
    cs.style.color = '#ff8c00';
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && me) {
    if (!socket.connected) {
      socket.connect();
    } else {
      socket.emit('resume', { token: sessionToken, name: me.name }, res => {
        if (res?.ok) {
          if (res.pinnedNotice !== undefined) applyPinnedNotice(res.pinnedNotice);
          if (Array.isArray(res.mainHistory)) {
            const box = document.getElementById('room-main');
            if (box) {
              box.innerHTML = '';
              res.mainHistory.forEach(m => renderPubMessage(m, true));
              if (activeRoom === 'main') box.scrollTop = box.scrollHeight;
            }
          }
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

// PRIKVAČENA OBAVIJEST (čisto izvlačenje stringa - nikad [object Object])
function extractNoticeText(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed === '[object Object]' ? '' : trimmed;
  }
  if (typeof val === 'object') {
    if (typeof val.text === 'string') return extractNoticeText(val.text);
    if (typeof val.notice === 'string') return extractNoticeText(val.notice);
    if (typeof val.message === 'string') return extractNoticeText(val.message);
  }
  return '';
}

function ensurePinnedBarElement() {
  let bar = document.getElementById('pinnedNoticeBar');
  if (!bar) {
    const wrap = document.getElementById('roomsWrap');
    if (wrap) {
      bar = document.createElement('div');
      bar.id = 'pinnedNoticeBar';
      bar.style.display = 'none';
      wrap.insertBefore(bar, wrap.firstChild);
    }
  }
  return bar;
}

function applyPinnedNotice(rawVal) {
  const clean = extractNoticeText(rawVal);
  currentPinnedNotice = clean;
  const bar = ensurePinnedBarElement();
  const inp = document.querySelector('#pinModal input[type="text"], #pinModal input');
  if (inp) inp.value = clean;

  if (!bar) return;
  if (!clean) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  const closeHtml = me?.isAdmin
    ? `<button type="button" class="hdr-btn danger" style="padding:2px 7px;font-size:11px;margin-left:8px;" onclick="clearPinnedNotice()">✕</button>`
    : '';
  bar.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;"><span>📌 <strong>Obavijest:</strong> ${escHtml(clean)}</span>${closeHtml}</div>`;
  bar.style.display = 'flex';
}

function openPinModal() {
  const modal = document.getElementById('pinModal');
  if (!modal) return;
  const inp = modal.querySelector('input[type="text"], input');
  if (inp) inp.value = extractNoticeText(currentPinnedNotice);
  bindPinModalButtons();
  modal.style.display = 'flex';
  if (inp) inp.focus();
}

function savePinnedNotice() {
  const modal = document.getElementById('pinModal');
  const inp = modal ? modal.querySelector('input[type="text"], input') : null;
  const txt = extractNoticeText(inp ? inp.value : '');
  applyPinnedNotice(txt);
  socket.emit('setPinnedNotice', txt);
  if (modal) modal.style.display = 'none';
}

function savePinNotice() { savePinnedNotice(); }
function savePin() { savePinnedNotice(); }

function clearPinnedNotice() {
  const modal = document.getElementById('pinModal');
  const inp = modal ? modal.querySelector('input[type="text"], input') : null;
  if (inp) inp.value = '';
  applyPinnedNotice('');
  socket.emit('setPinnedNotice', '');
  if (modal) modal.style.display = 'none';
}

function removePinNotice() { clearPinnedNotice(); }
function removePin() { clearPinnedNotice(); }

function bindPinModalButtons() {
  const modal = document.getElementById('pinModal');
  if (!modal) return;
  const inp = modal.querySelector('input[type="text"], input');
  if (inp && !inp.dataset.boundEnter) {
    inp.dataset.boundEnter = '1';
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        savePinnedNotice();
      }
    });
  }
  modal.querySelectorAll('button').forEach(btn => {
    const label = (btn.textContent || '').toLowerCase();
    if (label.includes('spremi')) {
      btn.onclick = e => { e.preventDefault(); savePinnedNotice(); };
    } else if (label.includes('ukloni') || label.includes('obriši')) {
      btn.onclick = e => { e.preventDefault(); clearPinnedNotice(); };
    }
  });
}

socket.on('pinnedNotice', data => {
  applyPinnedNotice(data);
});

// STATUS
function openStatusModal() {
  const sel = document.getElementById('selStatusState');
  const inp = document.getElementById('inpStatusText');
  if (sel) sel.value = me?.statusState || 'online';
  if (inp) inp.value = me?.statusText || '';
  const sm = document.getElementById('statusModal');
  if (sm) sm.style.display = 'flex';
}

function saveStatus() {
  const state = document.getElementById('selStatusState')?.value || 'online';
  const text = (document.getElementById('inpStatusText')?.value || '').trim().slice(0, 60);
  if (me) {
    me.statusState = state;
    me.statusText = text;
  }
  socket.emit('updateStatus', { state, text });
  const sm = document.getElementById('statusModal');
  if (sm) sm.style.display = 'none';
}

function toggleSidebarWidth() {
  const sb = document.getElementById('userSidebar');
  if (sb) sb.classList.toggle('narrow');
}

// SOBE I PVT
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
    tab.innerHTML = `<span>PM: ${escHtml(partnerName)}</span><span class="close-tab" onclick="closePvt(event, '${escAttr(roomId)}')">✕</span>`;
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
  if (roomId === 'main' && activeRoom === 'main') {
    toggleSidebarWidth();
    return;
  }
  activeRoom = roomId;
  cancelReply();
  const tb = document.getElementById('typingBar');
  if (tb) tb.style.display = 'none';
  closeEmojiPopup();

  document.querySelectorAll('.room-box').forEach(r => r.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));

  const box = document.getElementById('room-' + roomId);
  if (box) {
    box.classList.add('active');
    box.scrollTop = box.scrollHeight;
  }

  if (roomId === 'main') {
    const t = document.getElementById('tabMain');
    if (t) {
      t.classList.add('active');
      t.classList.remove('unread');
      t.textContent = 'Glavna soba';
    }
  } else {
    const t = document.getElementById('tab-' + roomId);
    if (t) {
      t.classList.add('active');
      t.classList.remove('unread');
      t.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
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
function ensureReplyBarElement() {
  let bar = document.getElementById('replyBar');
  if (!bar) {
    const inputBar = document.querySelector('.input-bar');
    if (inputBar && inputBar.parentNode) {
      bar = document.createElement('div');
      bar.id = 'replyBar';
      bar.style.display = 'none';
      inputBar.parentNode.insertBefore(bar, inputBar);
    }
  }
  return bar;
}

function setReply(from, text) {
  const cleanFrom = String(from || '').trim();
  const cleanText = String(text || 'Poruka').trim().slice(0, 90);
  currentReply = { from: cleanFrom, text: cleanText };

  const bar = ensureReplyBarElement();
  if (bar) {
    bar.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">↩️ Odgovaraš prema <strong>${escHtml(cleanFrom)}</strong>: „${escHtml(cleanText)}”</span><button type="button" class="hdr-btn danger" style="padding:2px 7px;font-size:11px;flex-shrink:0;" onclick="cancelReply()">✕</button>`;
    bar.style.display = 'flex';
  }
  const inp = document.getElementById('msgInput');
  if (inp) {
    inp.placeholder = `Odgovor prema ${cleanFrom}: napiši poruku...`;
    inp.focus();
  }
}

function cancelReply() {
  currentReply = null;
  const bar = document.getElementById('replyBar');
  if (bar) {
    bar.style.display = 'none';
    bar.innerHTML = '';
  }
  const inp = document.getElementById('msgInput');
  if (inp) {
    inp.placeholder = 'Napiši poruku, @ime ili zalijepi link...';
  }
}

function buildReplyQuoteHtml(replyObj) {
  if (!replyObj || !replyObj.from) return '';
  const rFrom = escHtml(replyObj.from);
  const rText = escHtml(replyObj.text || '');
  return `<div class="reply-quote">↩️ <strong>${rFrom}:</strong> ${rText}</div>`;
}

function extractReplySnippet(data) {
  if (data.rawText && String(data.rawText).trim()) return String(data.rawText).trim().slice(0, 90);
  const h = String(data.html || '');
  if (h.includes('<audio')) return '🎤 Glasovna poruka';
  if (h.includes('chat-img')) return '📷 Slika';
  const tmp = document.createElement('div');
  tmp.innerHTML = h;
  const plain = (tmp.textContent || tmp.innerText || '').trim();
  return (plain || 'Poruka').slice(0, 90);
}

// SLANJE PORUKE
function sendMsg() {
  const inp = document.getElementById('msgInput');
  if (!inp) return;
  const text = inp.value.trim();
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
  if (box) {
    box.innerHTML = `<div class="sys-msg">🧹 Admin 👑 ${escHtml(adminName)} je očistio/la glavnu sobu.</div>`;
  }
});

// PRIKAZ JAVNIH PORUKA
function renderPubMessage(data, silent = false) {
  if (!data || !data.from) return;
  if (blockedUsers.has(data.from.toLowerCase())) return;

  const box = document.getElementById('room-main');
  if (!box) return;
  const isMine = me && data.from.toLowerCase() === me.name.toLowerCase();
  const isMentioned = me && !isMine && String(data.html || '').toLowerCase().includes('@' + me.name.toLowerCase());

  const div = document.createElement('div');
  div.className = 'msg' + (isMentioned ? ' mentioned' : '') + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.isAdmin ? '👑 ' : '';
  const color = data.color || (data.isAdmin ? '#f9e2af' : '#89b4fa');
  const snippet = extractReplySnippet(data);

  const meta = document.createElement('div');
  meta.className = 'meta';

  const leftSpan = document.createElement('span');
  leftSpan.innerHTML = `<span class="author" style="color:${color}" onclick="mentionUser('${escAttr(data.from)}')">${crown}${escHtml(data.from)}</span> • ${escHtml(data.time || '')}`;
  meta.appendChild(leftSpan);

  const actions = document.createElement('span');
  actions.style.display = 'inline-flex';
  actions.style.alignItems = 'center';
  actions.style.gap = '6px';

  const replyBtn = document.createElement('button');
  replyBtn.type = 'button';
  replyBtn.className = 'msg-act-btn';
  replyBtn.title = 'Odgovori na poruku';
  replyBtn.textContent = '↩️';
  replyBtn.onclick = () => setReply(data.from, snippet);
  actions.appendChild(replyBtn);

  const canEdit = isMine && data.msgId && !String(data.html || '').includes('<audio') && !String(data.html || '').includes('chat-img');
  if (canEdit && (!data.ts || Date.now() - data.ts < 60000)) {
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'msg-act-btn';
    editBtn.title = 'Uredi poruku (do 60s)';
    editBtn.textContent = '✏️';
    editBtn.onclick = () => editOwnMessage(data.msgId, snippet);
    actions.appendChild(editBtn);
  }

  if (me?.isAdmin && data.msgId) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-msg-btn';
    delBtn.textContent = '🗑️ Obriši';
    delBtn.onclick = () => deleteMainMsg(data.msgId);
    actions.appendChild(delBtn);
  }

  meta.appendChild(actions);
  div.appendChild(meta);

  if (data.replyTo && data.replyTo.from) {
    const qWrap = document.createElement('div');
    qWrap.innerHTML = buildReplyQuoteHtml(data.replyTo);
    div.appendChild(qWrap.firstChild);
  }

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.innerHTML = data.html || '';
  div.appendChild(body);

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

// PRIKAZ PVT PORUKA
function renderPvtMessage(data, silent = false) {
  if (!me || !data || !data.fromName) return;
  const isMine = data.fromName.toLowerCase() === me.name.toLowerCase();
  if (!isMine && blockedUsers.has(data.fromName.toLowerCase())) return;

  const partner = isMine ? data.toName : data.fromName;
  const roomId = ensurePvtRoom(partner);
  const box = document.getElementById('room-' + roomId);
  if (!box) return;

  const div = document.createElement('div');
  div.className = 'msg' + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.fromAdmin ? '👑 ' : '';
  const color = data.fromColor || (data.fromAdmin ? '#f9e2af' : '#89b4fa');
  const snippet = extractReplySnippet(data);

  const meta = document.createElement('div');
  meta.className = 'meta';

  const leftSpan = document.createElement('span');
  leftSpan.innerHTML = `<span class="author" style="color:${color}">${crown}${escHtml(data.fromName)}</span> • ${escHtml(data.time || '')}`;
  meta.appendChild(leftSpan);

  const actions = document.createElement('span');
  actions.style.display = 'inline-flex';
  actions.style.alignItems = 'center';
  actions.style.gap = '6px';

  const replyBtn = document.createElement('button');
  replyBtn.type = 'button';
  replyBtn.className = 'msg-act-btn';
  replyBtn.title = 'Odgovori na poruku';
  replyBtn.textContent = '↩️';
  replyBtn.onclick = () => setReply(data.fromName, snippet);
  actions.appendChild(replyBtn);

  meta.appendChild(actions);
  div.appendChild(meta);

  if (data.replyTo && data.replyTo.from) {
    const qWrap = document.createElement('div');
    qWrap.innerHTML = buildReplyQuoteHtml(data.replyTo);
    div.appendChild(qWrap.firstChild);
  }

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.innerHTML = data.html || '';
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

// UREĐIVANJE I BRISANJE PORUKA
function editOwnMessage(msgId, oldText) {
  const updated = prompt('Uredi svoju poruku:', oldText);
  if (updated === null) return;
  const clean = updated.trim();
  if (!clean || clean === oldText) return;
  socket.emit('editMsg', { msgId, text: clean });
}

socket.on('msgEdited', data => {
  if (!data?.msgId) return;
  document.querySelectorAll(`.msg[data-row-msgid="${data.msgId}"] .msg-body`).forEach(el => {
    el.innerHTML = data.html;
  });
});

function deleteMainMsg(msgId) {
  socket.emit('deleteMsg', { msgId });
}

socket.on('msgDeleted', data => {
  document.querySelectorAll(`.msg[data-row-msgid="${data.msgId}"]`).forEach(el => el.remove());
});

socket.on('typing', data => {
  if (!data?.fromName || blockedUsers.has(data.fromName.toLowerCase())) return;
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
      if (w > maxW) {
        h = Math.round(h * (maxW / w));
        w = maxW;
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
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
  const lbImg = document.getElementById('lightboxImg');
  const lb = document.getElementById('lightbox');
  if (lbImg) lbImg.src = src;
  if (lb) lb.style.display = 'flex';
}

// UNIVERZALNE WAV GLASOVNE PORUKE (100% kompatibilno s mobitelom i PC-em)
function downsampleTo16k(floatSamples, inputSampleRate) {
  const targetRate = 16000;
  if (!floatSamples || !floatSamples.length) return new Float32Array(0);
  if (inputSampleRate === targetRate) return floatSamples;
  const ratio = inputSampleRate / targetRate;
  const newLength = Math.max(1, Math.round(floatSamples.length / ratio));
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < floatSamples.length; i++) {
      accum += floatSamples[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function encodeWavBase64(samples16k) {
  const sampleRate = 16000;
  const numSamples = samples16k.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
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
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples16k[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    offset += 2;
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return 'data:audio/wav;base64,' + btoa(binary);
}

async function toggleVoiceRecord() {
  if (!me) return;
  const btn = document.getElementById('voiceBtn');

  if (isRecording) {
    stopVoiceRecord();
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert('Preglednik ne podržava snimanje mikrofonom na ovoj stranici.');
    return;
  }

  try {
    recStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
    });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    recAudioCtx = new AudioCtx();
    if (recAudioCtx.state === 'suspended') {
      await recAudioCtx.resume();
    }

    recSource = recAudioCtx.createMediaStreamSource(recStream);
    recProcessor = recAudioCtx.createScriptProcessor(4096, 1, 1);
    recChunks = [];

    recProcessor.onaudioprocess = e => {
      if (!isRecording) return;
      const input = e.inputBuffer.getChannelData(0);
      recChunks.push(new Float32Array(input));
    };

    recSource.connect(recProcessor);
    recProcessor.connect(recAudioCtx.destination);

    isRecording = true;
    recSeconds = 0;
    if (btn) {
      btn.classList.add('recording');
      btn.textContent = '⏹ 0s';
    }

    recTimer = setInterval(() => {
      recSeconds++;
      if (btn) btn.textContent = `⏹ ${recSeconds}s`;
      if (recSeconds >= 12) stopVoiceRecord();
    }, 1000);
  } catch (err) {
    alert('Mikrofon nije dostupan ili nije dopušten u pregledniku.');
    cleanupRecorder();
  }
}

function cleanupRecorder() {
  clearInterval(recTimer);
  isRecording = false;
  try { if (recProcessor) recProcessor.disconnect(); } catch (_) {}
  try { if (recSource) recSource.disconnect(); } catch (_) {}
  try { if (recStream) recStream.getTracks().forEach(t => t.stop()); } catch (_) {}
  try { if (recAudioCtx && recAudioCtx.state !== 'closed') recAudioCtx.close(); } catch (_) {}
  recProcessor = null;
  recSource = null;
  recStream = null;
  recAudioCtx = null;

  const btn = document.getElementById('voiceBtn');
  if (btn) {
    btn.classList.remove('recording');
    btn.textContent = '🎤';
  }
}

function stopVoiceRecord() {
  if (!isRecording) return;
  const inputRate = recAudioCtx ? recAudioCtx.sampleRate : 44100;
  const chunksCopy = recChunks.slice();
  const targetRoom = activeRoom;
  cleanupRecorder();

  let totalLen = 0;
  chunksCopy.forEach(c => { totalLen += c.length; });
  if (totalLen < inputRate * 0.25) return;

  const merged = new Float32Array(totalLen);
  let pos = 0;
  chunksCopy.forEach(c => {
    merged.set(c, pos);
    pos += c.length;
  });

  const downsampled = downsampleTo16k(merged, inputRate);
  const wavDataUrl = encodeWavBase64(downsampled);

  if (targetRoom === 'main') {
    socket.emit('pubVoice', { audio: wavDataUrl });
  } else {
    const toName = targetRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtVoice', { toId: target?.id, toName, audio: wavDataUrl });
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

// POPIS KORISNIKA + BLOKIRANJE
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

socket.on('userList', list => {
  onlineUsers = Array.isArray(list) ? list : [];
  renderUsers();
});

function renderUsers() {
  const countEl = document.getElementById('userCount');
  if (countEl) countEl.textContent = `Online (${onlineUsers.length})`;
  const ul = document.getElementById('userList');
  if (!ul) return;
  ul.innerHTML = '';

  onlineUsers.forEach(u => {
    const isSelf = me && u.name.toLowerCase() === me.name.toLowerCase();
    const isUnread = pvtUnread.has(u.name.toLowerCase());
    const isBlocked = blockedUsers.has(u.name.toLowerCase());

    const item = document.createElement('div');
    item.className = 'u-item' + (isUnread ? ' pvt-unread' : '');

    const row = document.createElement('div');
    row.className = 'u-row';
    const crown = u.isAdmin ? '👑 ' : '';
    const muteIcon = u.isMuted ? '🔇 ' : '';
    const blockIcon = isBlocked ? '🚫 ' : '';
    const color = u.color || (u.isAdmin ? '#f9e2af' : '#89b4fa');

    const nameSpan = document.createElement('span');
    nameSpan.className = 'u-name';
    nameSpan.style.color = color;
    nameSpan.textContent = `${crown}${muteIcon}${blockIcon}${u.name}`;
    nameSpan.onclick = () => {
      if (!isSelf && !isBlocked) openRoom(ensurePvtRoom(u.name));
    };
    row.appendChild(nameSpan);

    const rightControls = document.createElement('span');
    rightControls.style.display = 'inline-flex';
    rightControls.style.alignItems = 'center';
    rightControls.style.gap = '4px';

    if (isUnread) {
      const badge = document.createElement('span');
      badge.className = 'pvt-badge';
      badge.textContent = '✉ PVT';
      rightControls.appendChild(badge);
    }

    if (!isSelf && !u.isAdmin) {
      const blkBtn = document.createElement('button');
      blkBtn.type = 'button';
      blkBtn.className = 'blk-btn';
      blkBtn.title = isBlocked ? 'Odblokiraj korisnika' : 'Blokiraj korisnika (Ignore)';
      blkBtn.textContent = isBlocked ? '✅' : '🚫';
      blkBtn.onclick = e => {
        e.stopPropagation();
        toggleBlockUser(u.name);
      };
      rightControls.appendChild(blkBtn);
    }

    row.appendChild(rightControls);
    item.appendChild(row);

    const stState = u.statusState || 'online';
    const stText = (u.statusText || '').trim();
    if (stState !== 'online' || stText) {
      const stDiv = document.createElement('div');
      stDiv.className = 'u-status';
      const stateLabel = stState === 'busy' ? '🔴 Zauzeto' : (stState === 'away' ? '🟡 Odsutan' : '🟢');
      stDiv.textContent = stText ? `${stateLabel} • ${stText}` : stateLabel;
      stDiv.onclick = nameSpan.onclick;
      item.appendChild(stDiv);
    }

    if (me?.isAdmin && !isSelf) {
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

// MINI YOUTUBE PLAYER
function pinVideo(id) {
  const mp = document.getElementById('miniPlayer');
  const wrap = document.getElementById('miniFrameWrap');
  if (wrap) wrap.innerHTML = `<iframe src="https://www.youtube.com/embed/${id}?autoplay=1" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  if (mp) mp.style.display = 'flex';
}

function closeMini() {
  const wrap = document.getElementById('miniFrameWrap');
  const mp = document.getElementById('miniPlayer');
  if (wrap) wrap.innerHTML = '';
  if (mp) mp.style.display = 'none';
}

// ADMIN PANEL
function clearMainRoom() {
  if (confirm('Obrisati sve poruke u glavnoj sobi za sve korisnike?')) socket.emit('clearMain');
}

function openAdminModal() {
  socket.emit('getAdminData');
  const am = document.getElementById('adminModal');
  if (am) am.style.display = 'flex';
}

function admAct(type, name) {
  socket.emit('adminAction', { type, name });
}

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

function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function escAttr(s) {
  return String(s || '').replace(/'/g, "\'");
}
