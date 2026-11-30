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
let currentPinnedNotice = '';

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

function saveBlockedUsers() {
  localStorage.setItem('chatBlockedUsers', JSON.stringify(Array.from(blockedUsers)));
}

function isUserBlocked(name) {
  if (!name) return false;
  return blockedUsers.has(String(name).toLowerCase());
}

function toggleBlockUser(name) {
  const key = String(name || '').toLowerCase();
  if (!key || (me && key === me.name.toLowerCase())) return;
  if (blockedUsers.has(key)) {
    blockedUsers.delete(key);
  } else {
    blockedUsers.add(key);
  }
  saveBlockedUsers();
  renderUsers();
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
  const listToShow = isMobile ? QUICK_EMOJIS.slice(0, 7) : QUICK_EMOJIS;

  listToShow.forEach(e => {
    const b = document.createElement('button');
    b.className = 'em-btn'; b.textContent = e;
    b.onclick = () => addEmoji(e);
    qBox.appendChild(b);
  });
  const more = document.createElement('button');
  more.className = 'em-more'; more.textContent = '😊 Više (300+)';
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
      b.className = 'em-btn'; b.textContent = e;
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
  if (btn) btn.classList.add('active');
  const pass = document.getElementById('inpPass');
  const name = document.getElementById('inpName');
  if (pass) pass.style.display = mode === 'guest' ? 'none' : 'block';
  if (mode === 'admin' && name && !name.value) name.value = 'Admin';
}

// TRAJNA PRIKVAČENA OBAVIJEST NA VRHU GLAVNE SOBE
function ensurePinnedBarElement() {
  let bar = document.getElementById('pinnedNoticeBar');
  const roomsWrap = document.getElementById('roomsWrap');
  const roomMain = document.getElementById('room-main');
  if (!bar && roomsWrap) {
    bar = document.createElement('div');
    bar.id = 'pinnedNoticeBar';
    bar.style.cssText = 'display:none;background:rgba(255,140,0,0.18);border-bottom:1px solid #ff8c00;color:var(--text);padding:8px 12px;font-size:13px;align-items:center;justify-content:space-between;gap:10px;flex-shrink:0;z-index:10;';
    if (roomMain) {
      roomsWrap.insertBefore(bar, roomMain);
    } else {
      roomsWrap.prepend(bar);
    }
  }
  return bar;
}

function applyPinnedNotice(notice) {
  if (typeof notice === 'string') {
    currentPinnedNotice = notice.trim();
  }
  const bar = ensurePinnedBarElement();
  if (!bar) return;

  if (!currentPinnedNotice || activeRoom !== 'main') {
    bar.style.display = 'none';
    return;
  }

  bar.style.display = 'flex';
  const closeHtml = me?.isAdmin
    ? `<button type="button" style="background:transparent;border:none;color:#ff3b30;font-weight:bold;cursor:pointer;font-size:14px;padding:2px 6px;" title="Ukloni obavijest" onclick="clearPinnedNotice()">✕</button>`
    : '';
  bar.innerHTML = `<span style="font-weight:600;">📌 ${escHtml(currentPinnedNotice)}</span>${closeHtml}`;
}

function openPinModal() {
  const modal = document.getElementById('pinModal');
  if (!modal) return;
  const inp = modal.querySelector('input');
  if (inp) inp.value = currentPinnedNotice || '';
  modal.style.display = 'flex';
  if (inp) setTimeout(() => inp.focus(), 50);
}

function savePinnedNotice() {
  const modal = document.getElementById('pinModal');
  const inp = modal ? modal.querySelector('input') : null;
  const txt = inp ? inp.value.trim().slice(0, 180) : '';
  currentPinnedNotice = txt;
  applyPinnedNotice(txt);
  socket.emit('setPinnedNotice', txt);
  if (modal) modal.style.display = 'none';
}

function savePinNotice() { savePinnedNotice(); }
function savePin() { savePinnedNotice(); }

function clearPinnedNotice() {
  currentPinnedNotice = '';
  applyPinnedNotice('');
  socket.emit('setPinnedNotice', '');
  const modal = document.getElementById('pinModal');
  if (modal) modal.style.display = 'none';
}

function bindPinModalButtons() {
  const modal = document.getElementById('pinModal');
  if (!modal) return;
  const btns = modal.querySelectorAll('button');
  btns.forEach(b => {
    const label = (b.textContent || '').toLowerCase();
    if (label.includes('spremi')) {
      b.onclick = e => { e.preventDefault(); savePinnedNotice(); };
    } else if (label.includes('ukloni') || label.includes('obriši')) {
      b.onclick = e => { e.preventDefault(); clearPinnedNotice(); };
    }
  });
  const inp = modal.querySelector('input');
  if (inp) {
    inp.onkeydown = e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        savePinnedNotice();
      }
    };
  }
}
bindPinModalButtons();

socket.on('pinnedNotice', data => {
  const txt = typeof data === 'string' ? data : (data?.text || '');
  applyPinnedNotice(txt);
});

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
      const btnAdm = document.getElementById('btnAdminPanel');
      const btnClr = document.getElementById('btnClearMain');
      const btnPin = document.getElementById('btnPinNotice');
      if (btnAdm) btnAdm.style.display = 'inline-block';
      if (btnClr) btnClr.style.display = 'inline-block';
      if (btnPin) btnPin.style.display = 'inline-block';
    }
    if (typeof res.pinnedNotice === 'string') {
      applyPinnedNotice(res.pinnedNotice);
    } else {
      applyPinnedNotice(currentPinnedNotice);
    }
    if (Array.isArray(res.mainHistory)) {
      const box = document.getElementById('room-main');
      box.innerHTML = '';
      res.mainHistory.forEach(m => renderPubMessage(m, true));
      box.scrollTop = box.scrollHeight;
    }
    renderUsers();
  });
}

document.getElementById('inpName').addEventListener('keydown', e => { if (e.key === 'Enter') enterChat(); });
document.getElementById('inpPass').addEventListener('keydown', e => { if (e.key === 'Enter') enterChat(); });
document.getElementById('msgInput').addEventListener('keydown', e => {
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
        if (typeof res.pinnedNotice === 'string') {
          applyPinnedNotice(res.pinnedNotice);
        } else {
          applyPinnedNotice(currentPinnedNotice);
        }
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
          if (typeof res.pinnedNotice === 'string') applyPinnedNotice(res.pinnedNotice);
          if (Array.isArray(res.mainHistory)) {
            const box = document.getElementById('room-main');
            box.innerHTML = '';
            res.mainHistory.forEach(m => renderPubMessage(m, true));
            if (activeRoom === 'main') box.scrollTop = box.scrollHeight;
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

function toggleSidebarWidth() { document.getElementById('userSidebar').classList.toggle('narrow'); }

// ODGOVOR NA PORUKU (REPLY) S JASNOM NAZNAKOM KOME ODGOVARAŠ
function ensureReplyBar() {
  let bar = document.getElementById('replyBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'replyBar';
    bar.style.cssText = 'display:none;background:var(--card);border-top:1px solid var(--border);border-left:3px solid #ff8c00;padding:6px 12px;font-size:12px;color:var(--text);align-items:center;justify-content:space-between;gap:8px;';
    const inpBar = document.querySelector('.input-bar');
    if (inpBar && inpBar.parentNode) {
      inpBar.parentNode.insertBefore(bar, inpBar);
    }
  }
  return bar;
}

function setReply(from, text) {
  const cleanFrom = String(from || '').trim();
  const cleanText = String(text || 'Poruka').replace(/\s+/g, ' ').trim().slice(0, 90);
  replyTarget = { from: cleanFrom, text: cleanText };

  const bar = ensureReplyBar();
  const barText = document.getElementById('replyBarText');
  if (barText) {
    barText.textContent = `↩️ Odgovaraš prema ${cleanFrom}: „${cleanText}”`;
    bar.style.display = 'flex';
  } else {
    bar.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">↩️ Odgovaraš prema <strong>${escHtml(cleanFrom)}</strong>: „${escHtml(cleanText)}”</span><button type="button" style="background:transparent;border:none;color:#ff3b30;font-weight:bold;cursor:pointer;font-size:14px;" onclick="cancelReply()">✕</button>`;
    bar.style.display = 'flex';
  }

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
  const qText = String(replyObj.text || '').trim();
  return `<div class="reply-quote">↩️ <strong>${escHtml(replyObj.from)}</strong>${qText ? ': ' + escHtml(qText) : ''}</div>`;
}

function extractReplySnippet(data) {
  if (data.rawText && String(data.rawText).trim()) {
    return String(data.rawText).trim().slice(0, 90);
  }
  const html = String(data.html || '');
  if (html.includes('<audio')) return '🎤 Glasovna poruka';
  if (html.includes('<img')) return '📷 Slika';
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  tmp.querySelectorAll('.reply-quote').forEach(el => el.remove());
  const plain = (tmp.textContent || tmp.innerText || '').replace(/\s+/g, ' ').trim();
  return plain ? plain.slice(0, 90) : 'Poruka';
}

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
  const tb = document.getElementById('typingBar');
  if (tb) tb.style.display = 'none';
  closeEmojiPopup();
  cancelReply();
  applyPinnedNotice(currentPinnedNotice);

  document.querySelectorAll('.room-box').forEach(r => r.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));

  const box = document.getElementById('room-' + roomId);
  if (box) { box.classList.add('active'); box.scrollTop = box.scrollHeight; }

  if (roomId === 'main') {
    const t = document.getElementById('tabMain');
    if (t) {
      t.classList.add('active'); t.classList.remove('unread');
      t.textContent = 'Glavna soba';
      t.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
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

function sendMsg() {
  const inp = document.getElementById('msgInput');
  const text = inp.value.trim();
  if (!text || !me) return;
  closeEmojiPopup();

  const currentReply = replyTarget ? { from: replyTarget.from, text: replyTarget.text } : null;

  if (activeRoom === 'main') {
    socket.emit('pubMsg', { text, replyTo: currentReply });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtMsg', { toId: target?.id, toName, text, replyTo: currentReply });
  }
  inp.value = '';
  cancelReply();
}

function mentionUser(name) {
  const inp = document.getElementById('msgInput');
  inp.value = `@${name} ` + inp.value;
  inp.focus();
}

socket.on('sys', text => {
  const box = document.getElementById('room-main');
  const div = document.createElement('div');
  div.className = 'sys-msg';
  div.textContent = text;
  box.appendChild(div);
  if (activeRoom === 'main') box.scrollTop = box.scrollHeight;
});

socket.on('clearMain', adminName => {
  document.getElementById('room-main').innerHTML = `<div class="sys-msg">🧹 Admin 👑 ${escHtml(adminName)} je očistio/la glavnu sobu.</div>`;
});

function editOwnMessage(msgId, currentText) {
  const updated = prompt('Uredi svoju poruku (do 60 sekundi od slanja):', currentText || '');
  if (updated === null) return;
  const trimmed = updated.trim();
  if (!trimmed || trimmed === currentText) return;
  socket.emit('editMsg', { msgId, text: trimmed });
}

socket.on('msgEdited', data => {
  if (!data?.msgId) return;
  document.querySelectorAll(`.msg[data-row-msgid="${data.msgId}"] .msg-body`).forEach(el => {
    el.innerHTML = `${data.html} <span class="edited-tag">(uređeno)</span>`;
  });
});

function renderPubMessage(data, silent = false) {
  if (isUserBlocked(data.from)) return;

  const box = document.getElementById('room-main');
  const isMine = me && data.from.toLowerCase() === me.name.toLowerCase();
  const isMentioned = me && !isMine && data.html.toLowerCase().includes('@' + me.name.toLowerCase());

  const div = document.createElement('div');
  div.className = 'msg' + (isMentioned ? ' mentioned' : '') + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.isAdmin ? '👑 ' : '';
  const color = data.color || (data.isAdmin ? '#f9e2af' : '#89b4fa');
  const snippet = extractReplySnippet(data);
  const canEdit = isMine && data.msgId && data.rawText && !data.html.includes('<img') && !data.html.includes('<audio');

  const meta = document.createElement('div');
  meta.className = 'meta';

  const leftSpan = document.createElement('span');
  leftSpan.innerHTML = `<span class="author" style="color:${color}" onclick="mentionUser('${escAttr(data.from)}')">${crown}${escHtml(data.from)}</span> • ${data.time}`;

  const actionsSpan = document.createElement('span');
  actionsSpan.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';

  const repBtn = document.createElement('button');
  repBtn.type = 'button';
  repBtn.className = 'reply-msg-btn';
  repBtn.title = 'Odgovori na poruku';
  repBtn.textContent = '↩️';
  repBtn.onclick = () => setReply(data.from, snippet);
  actionsSpan.appendChild(repBtn);

  if (canEdit) {
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'edit-msg-btn';
    editBtn.title = 'Uredi poruku (unutar 60s)';
    editBtn.textContent = '✏️';
    editBtn.onclick = () => editOwnMessage(data.msgId, data.rawText);
    actionsSpan.appendChild(editBtn);
  }

  if (me?.isAdmin && data.msgId) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-msg-btn';
    delBtn.textContent = '🗑️ Obriši';
    delBtn.onclick = () => deleteMainMsg(data.msgId);
    actionsSpan.appendChild(delBtn);
  }

  meta.appendChild(leftSpan);
  meta.appendChild(actionsSpan);

  const body = document.createElement('div');
  body.className = 'msg-body';
  const editedMark = data.edited ? ' <span class="edited-tag">(uređeno)</span>' : '';
  body.innerHTML = `${buildReplyQuoteHtml(data.replyTo)}${data.html}${editedMark}`;

  div.appendChild(meta);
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

function renderPvtMessage(data, silent = false) {
  if (!me) return;
  const isMine = data.fromName.toLowerCase() === me.name.toLowerCase();
  if (!isMine && isUserBlocked(data.fromName)) return;

  const partner = isMine ? data.toName : data.fromName;
  const roomId = ensurePvtRoom(partner);
  const box = document.getElementById('room-' + roomId);

  const div = document.createElement('div');
  div.className = 'msg' + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  const crown = data.fromAdmin ? '👑 ' : '';
  const color = data.fromColor || (data.fromAdmin ? '#f9e2af' : '#89b4fa');
  const snippet = extractReplySnippet(data);

  const meta = document.createElement('div');
  meta.className = 'meta';

  const leftSpan = document.createElement('span');
  leftSpan.innerHTML = `<span class="author" style="color:${color}">${crown}${escHtml(data.fromName)}</span> • ${data.time}`;

  const repBtn = document.createElement('button');
  repBtn.type = 'button';
  repBtn.className = 'reply-msg-btn';
  repBtn.title = 'Odgovori na poruku';
  repBtn.textContent = '↩️';
  repBtn.onclick = () => setReply(data.fromName, snippet);

  meta.appendChild(leftSpan);
  meta.appendChild(repBtn);

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.innerHTML = `${buildReplyQuoteHtml(data.replyTo)}${data.html}`;

  div.appendChild(meta);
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
  if (isUserBlocked(data.fromName)) return;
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

// SLANJE SLIKA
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

// UNIVERZALNE GLASOVNE PORUKE (16-bit mono WAV 16kHz -> radi na mobitelu i PC-u)
let isVoiceRecording = false;
let voiceAudioCtx = null;
let voiceMediaStream = null;
let voiceProcessor = null;
let voiceSource = null;
let voiceSamples = [];
let voiceSampleRate = 44100;
let voiceTimer = null;
let voiceSec = 0;

function encodeWavBase64(chunks, inRate) {
  let totalLen = 0;
  for (let i = 0; i < chunks.length; i++) totalLen += chunks[i].length;
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].length;
  }

  const outRate = 16000;
  const ratio = inRate / outRate;
  const newLen = Math.max(1, Math.floor(merged.length / ratio));
  const down = new Float32Array(newLen);
  for (let i = 0; i < newLen; i++) {
    down[i] = merged[Math.floor(i * ratio)] || 0;
  }

  const buffer = new ArrayBuffer(44 + down.length * 2);
  const view = new DataView(buffer);
  const writeStr = (pos, s) => { for (let i = 0; i < s.length; i++) view.setUint8(pos + i, s.charCodeAt(i)); };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + down.length * 2, true);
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
  view.setUint32(40, down.length * 2, true);

  let idx = 44;
  for (let i = 0; i < down.length; i++) {
    const s = Math.max(-1, Math.min(1, down[i]));
    view.setInt16(idx, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    idx += 2;
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return 'data:audio/wav;base64,' + btoa(binary);
}

function finishVoiceRecording(sendIt) {
  if (!isVoiceRecording) return;
  isVoiceRecording = false;
  clearInterval(voiceTimer);

  const btn = document.getElementById('btnVoice');
  if (btn) {
    btn.classList.remove('rec');
    btn.textContent = '🎤';
  }

  try { if (voiceProcessor) voiceProcessor.disconnect(); } catch (_) {}
  try { if (voiceSource) voiceSource.disconnect(); } catch (_) {}
  try { if (voiceMediaStream) voiceMediaStream.getTracks().forEach(t => t.stop()); } catch (_) {}
  try { if (voiceAudioCtx) voiceAudioCtx.close(); } catch (_) {}

  const recorded = voiceSamples.slice();
  voiceSamples = [];

  if (!sendIt || recorded.length === 0 || !me) return;
  const dataUrl = encodeWavBase64(recorded, voiceSampleRate);
  if (dataUrl.length > 440000) {
    alert('Glasovna poruka je preduga (max 12 sekundi).');
    return;
  }
  if (activeRoom === 'main') {
    socket.emit('pubVoice', { audio: dataUrl });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtVoice', { toId: target?.id, toName, audio: dataUrl });
  }
}

async function toggleVoiceRecord() {
  if (!me) return;
  const btn = document.getElementById('btnVoice');

  if (isVoiceRecording) {
    finishVoiceRecording(true);
    return;
  }

  try {
    voiceMediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    voiceAudioCtx = new AudioContextClass();
    voiceSampleRate = voiceAudioCtx.sampleRate || 44100;
    voiceSource = voiceAudioCtx.createMediaStreamSource(voiceMediaStream);
    voiceProcessor = voiceAudioCtx.createScriptProcessor(4096, 1, 1);
    voiceSamples = [];

    voiceProcessor.onaudioprocess = e => {
      if (!isVoiceRecording) return;
      const input = e.inputBuffer.getChannelData(0);
      voiceSamples.push(new Float32Array(input));
    };

    voiceSource.connect(voiceProcessor);
    voiceProcessor.connect(voiceAudioCtx.destination);

    isVoiceRecording = true;
    voiceSec = 0;
    if (btn) {
      btn.classList.add('rec');
      btn.textContent = '⏹ 0s';
    }
    voiceTimer = setInterval(() => {
      voiceSec++;
      if (btn) btn.textContent = `⏹ ${voiceSec}s`;
      if (voiceSec >= 12) finishVoiceRecording(true);
    }, 1000);
  } catch (err) {
    alert('Mikrofon nije dostupan ili nije dopušten u pregledniku.');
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

function openLightbox(src) {
  document.getElementById('lightboxImg').src = src;
  document.getElementById('lightbox').style.display = 'flex';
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
    const isMe = me && u.name.toLowerCase() === me.name.toLowerCase();
    const isUnread = !isMe && pvtUnread.has(u.name.toLowerCase());
    const blocked = !isMe && isUserBlocked(u.name);

    const item = document.createElement('div');
    item.className = 'u-item' + (isUnread ? ' pvt-unread' : '');
    if (blocked) item.style.opacity = '0.5';

    const row = document.createElement('div');
    row.className = 'u-row';
    const crown = u.isAdmin ? '👑 ' : '';
    const muteIcon = u.isMuted ? '🔇 ' : '';
    const color = u.color || (u.isAdmin ? '#f9e2af' : '#89b4fa');

    const nameSpan = document.createElement('span');
    nameSpan.className = 'u-name';
    nameSpan.style.color = color;
    nameSpan.textContent = `${crown}${muteIcon}${u.name}`;
    row.appendChild(nameSpan);

    const rightControls = document.createElement('span');
    rightControls.style.cssText = 'display:inline-flex;align-items:center;gap:4px;flex-shrink:0;';

    if (isUnread) {
      const badge = document.createElement('span');
      badge.className = 'pvt-badge';
      badge.textContent = '✉ PVT';
      rightControls.appendChild(badge);
    }

    if (!isMe && !u.isAdmin) {
      const blkBtn = document.createElement('button');
      blkBtn.type = 'button';
      blkBtn.style.cssText = 'background:transparent;border:none;cursor:pointer;font-size:12px;padding:0 2px;';
      blkBtn.title = blocked ? 'Odblokiraj korisnika' : 'Blokiraj korisnika (sakrij poruke)';
      blkBtn.textContent = blocked ? '✅' : '🚫';
      blkBtn.onclick = e => {
        e.stopPropagation();
        toggleBlockUser(u.name);
      };
      rightControls.appendChild(blkBtn);
    }

    row.appendChild(rightControls);

    const openPvtFn = () => {
      if (!isMe && !blocked) openRoom(ensurePvtRoom(u.name));
    };
    row.onclick = openPvtFn;
    item.appendChild(row);

    const stState = u.statusState || 'online';
    const stText = (u.statusText || '').trim();
    if (stState !== 'online' || stText) {
      const stDiv = document.createElement('div');
      stDiv.className = 'u-status';
      const stateLabel = stState === 'busy' ? '🔴 Zauzeto' : (stState === 'away' ? '🟡 Odsutan' : '🟢');
      stDiv.textContent = stText ? `${stateLabel} • ${stText}` : stateLabel;
      stDiv.onclick = openPvtFn;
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
  document.getElementById('miniFrameWrap').innerHTML = `<iframe src="https://www.youtube.com/embed/${id}?autoplay=1" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  mp.style.display = 'flex';
}

function closeMini() {
  document.getElementById('miniFrameWrap').innerHTML = '';
  document.getElementById('miniPlayer').style.display = 'none';
}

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
