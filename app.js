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
const loadedPvtHistory = new Set();
const pvtUnread = new Set();
const sessionToken = sessionStorage.getItem('chatToken') || (Math.random().toString(36).slice(2) + Date.now());
sessionStorage.setItem('chatToken', sessionToken);

if (localStorage.getItem('chatTheme') === 'light') {
  document.body.classList.add('light');
  document.getElementById('btnTheme').textContent = '🌙';
}

function toggleTheme() {
  const isLight = document.body.classList.toggle('light');
  localStorage.setItem('chatTheme', isLight ? 'light' : 'dark');
  document.getElementById('btnTheme').textContent = isLight ? '🌙' : '☀️';
}

function renderColorGrid(containerId, onPick) {
  const box = document.getElementById(containerId);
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
    document.getElementById('colorModal').style.display = 'none';
  });
  document.getElementById('colorModal').style.display = 'flex';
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
  more.onclick = e => { e.stopPropagation(); document.getElementById('emojiPopup').classList.toggle('open'); };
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

function closeEmojiPopup() { document.getElementById('emojiPopup').classList.remove('open'); }
document.addEventListener('click', e => {
  const wrap = document.getElementById('emojiWrap');
  if (wrap && !wrap.contains(e.target)) closeEmojiPopup();
});

function addEmoji(e) {
  const inp = document.getElementById('msgInput');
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
  document.getElementById('btnSound').textContent = soundEnabled ? '🔔' : '🔕';
}

function setMode(mode, btn) {
  loginMode = mode;
  document.querySelectorAll('.modes button').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  const pass = document.getElementById('inpPass');
  const name = document.getElementById('inpName');
  pass.style.display = mode === 'guest' ? 'none' : 'block';
  if (mode === 'admin' && !name.value) name.value = 'Admin';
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
      document.getElementById('btnAdminPanel').style.display = 'inline-block';
      document.getElementById('btnClearMain').style.display = 'inline-block';
    }
    if (Array.isArray(res.mainHistory)) {
      const box = document.getElementById('room-main');
      box.innerHTML = '';
      res.mainHistory.forEach(m => renderPubMessage(m, true));
      box.scrollTop = box.scrollHeight;
    }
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
  document.getElementById('connStatus').textContent = '● Povezano sa serverom';
  document.getElementById('connStatus').style.color = '#2ecc71';
  const saved = sessionStorage.getItem('chatUser');
  if (saved && me) {
    const u = JSON.parse(saved);
    socket.emit('resume', { token: sessionToken, name: u.name }, res => {
      if (res?.ok) {
        me = res.user;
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
  document.getElementById('connStatus').textContent = '● Ponovno spajanje...';
  document.getElementById('connStatus').style.color = '#ff8c00';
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
  document.getElementById('typingBar').style.display = 'none';
  closeEmojiPopup();

  document.querySelectorAll('.room-box').forEach(r => r.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));

  const box = document.getElementById('room-' + roomId);
  if (box) { box.classList.add('active'); box.scrollTop = box.scrollHeight; }

  if (roomId === 'main') {
    const t = document.getElementById('tabMain');
    t.classList.add('active'); t.classList.remove('unread');
    t.textContent = 'Glavna soba';
    t.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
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

// REPLY / CITAT
function setReply(author, snippet) {
  replyTarget = { from: author, text: snippet };
  const bar = document.getElementById('replyBar');
  document.getElementById('replyText').textContent = `↩️ Odgovor za ${author}: "${snippet}"`;
  bar.style.display = 'flex';
  document.getElementById('msgInput').focus();
}

function cancelReply() {
  replyTarget = null;
  const bar = document.getElementById('replyBar');
  if (bar) bar.style.display = 'none';
}

function buildReactionsHtml(msgId, reactions) {
  const emojis = ['❤️', '😂', '👍', '🔥'];
  const rMap = reactions || {};
  return `<div class="react-bar" data-react-msg="${msgId}">` + emojis.map(em => {
    const users = Array.isArray(rMap[em]) ? rMap[em] : [];
    const mine = me && users.includes(me.name);
    const cnt = users.length ? ` ${users.length}` : '';
    return `<button class="react-chip${mine ? ' active' : ''}" onclick="sendReact('${msgId}','${em}')">${em}${cnt}</button>`;
  }).join('') + `</div>`;
}

function sendReact(msgId, emoji) {
  if (!me || !msgId) return;
  if (activeRoom === 'main') {
    socket.emit('toggleReaction', { room: 'main', msgId, emoji });
  } else {
    socket.emit('toggleReaction', { room: 'pvt', toName: activeRoom.replace('pvt-', ''), msgId, emoji });
  }
}

socket.on('reactionUpdated', data => {
  const bar = document.querySelector(`.react-bar[data-react-msg="${data.msgId}"]`);
  if (bar) bar.outerHTML = buildReactionsHtml(data.msgId, data.reactions);
});

function sendMsg() {
  const inp = document.getElementById('msgInput');
  const text = inp.value.trim();
  if (!text || !me) return;
  closeEmojiPopup();

  if (activeRoom === 'main') {
    socket.emit('pubMsg', { text, replyTo: replyTarget });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtMsg', { toId: target?.id, toName, text, replyTo: replyTarget });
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

function extractSnippet(data) {
  if (data.plainText) return data.plainText.slice(0, 60);
  const tmp = document.createElement('div');
  tmp.innerHTML = data.html || '';
  const txt = (tmp.textContent || '').trim();
  if (txt) return txt.slice(0, 60);
  if (data.html?.includes('<img')) return '[Slika]';
  if (data.html?.includes('<audio')) return '[Glasovna poruka]';
  return 'Poruka';
}

function renderPubMessage(data, silent = false) {
  const box = document.getElementById('room-main');
  const isMine = me && data.from.toLowerCase() === me.name.toLowerCase();
  const isMentioned = me && !isMine && data.html.toLowerCase().includes('@' + me.name.toLowerCase());

  const div = document.createElement('div');
  div.className = 'msg' + (isMentioned ? ' mentioned' : '') + ((isMine || me?.isAdmin) ? ' can-del-media' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.isAdmin ? '👑 ' : '';
  const color = data.color || (data.isAdmin ? '#f9e2af' : '#89b4fa');
  const snippet = extractSnippet(data);
  const replyBtn = `<button class="reply-msg-btn" onclick="setReply('${escAttr(data.from)}','${escAttr(snippet)}')">↩️</button>`;
  const delBtn = (me?.isAdmin && data.msgId) ? `<button class="del-msg-btn" onclick="deleteMainMsg('${data.msgId}')">🗑️</button>` : '';
  const quoteHtml = data.replyTo ? `<div class="reply-quote">↩️ <b>${escHtml(data.replyTo.from)}:</b> ${escHtml(data.replyTo.text)}</div>` : '';
  const reactHtml = data.msgId ? buildReactionsHtml(data.msgId, data.reactions) : '';

  div.innerHTML = `<div class="meta"><span><span class="author" style="color:${color}" onclick="mentionUser('${escAttr(data.from)}')">${crown}${escHtml(data.from)}</span> • ${data.time}</span><span>${replyBtn}${delBtn}</span></div>${quoteHtml}<div>${data.html}</div>${reactHtml}`;
  box.appendChild(div);

  if (!silent) {
    if (!isMine) playPing(isMentioned);
    if (activeRoom === 'main') {
      box.scrollTop = box.scrollHeight;
    } else {
      const tabMain = document.getElementById('tabMain');
      tabMain.classList.add('unread');
      tabMain.textContent = '💬 Glavna soba';
    }
  }
}

socket.on('pubMsg', data => renderPubMessage(data, false));

function renderPvtMessage(data, silent = false) {
  if (!me) return;
  const isMine = data.fromName.toLowerCase() === me.name.toLowerCase();
  const partner = isMine ? data.toName : data.fromName;
  const roomId = ensurePvtRoom(partner);
  const box = document.getElementById('room-' + roomId);

  const div = document.createElement('div');
  div.className = 'msg' + ((isMine || me?.isAdmin) ? ' can-del-media' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.fromAdmin ? '👑 ' : '';
  const color = data.fromColor || (data.fromAdmin ? '#f9e2af' : '#89b4fa');
  const snippet = extractSnippet(data);
  const replyBtn = `<button class="reply-msg-btn" onclick="setReply('${escAttr(data.fromName)}','${escAttr(snippet)}')">↩️</button>`;
  const quoteHtml = data.replyTo ? `<div class="reply-quote">↩️ <b>${escHtml(data.replyTo.from)}:</b> ${escHtml(data.replyTo.text)}</div>` : '';
  const reactHtml = data.msgId ? buildReactionsHtml(data.msgId, data.reactions) : '';

  div.innerHTML = `<div class="meta"><span><span class="author" style="color:${color}">${crown}${escHtml(data.fromName)}</span> • ${data.time}</span><span>${replyBtn}</span></div>${quoteHtml}<div>${data.html}</div>${reactHtml}`;
  box.appendChild(div);

  if (!silent) {
    if (!isMine) {
      playPing(true);
      document.getElementById('typingBar').style.display = 'none';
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
  if (activeRoom === 'pvt-' + data.fromName) {
    const bar = document.getElementById('typingBar');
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
    el.outerHTML = `<div class="deleted-media-note">🗑️ Slika je obrisana.</div>`;
  });
});

function openLightbox(src) {
  document.getElementById('lightboxImg').src = src;
  document.getElementById('lightbox').style.display = 'flex';
}

// GLASOVNE PORUKE (UNIVERZALNI WAV 16kHz MONO ZA MOBITEL I PC)
let isRecording = false;
let audioCtx = null;
let mediaStream = null;
let scriptNode = null;
let pcmBuffers = [];
let recTimer = null;
let recSeconds = 0;

function encodeWavBase64(buffers, sampleRate) {
  let totalLen = 0;
  for (let i = 0; i < buffers.length; i++) totalLen += buffers[i].length;
  const targetRate = 16000;
  const ratio = sampleRate / targetRate;
  const newLen = Math.floor(totalLen / ratio);
  const resampled = new Int16Array(newLen);

  let flat = new Float32Array(totalLen);
  let offset = 0;
  for (let i = 0; i < buffers.length; i++) {
    flat.set(buffers[i], offset);
    offset += buffers[i].length;
  }
  for (let i = 0; i < newLen; i++) {
    const idx = Math.min(Math.floor(i * ratio), totalLen - 1);
    const s = Math.max(-1, Math.min(1, flat[idx]));
    resampled[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }

  const dataBytes = resampled.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (pos, str) => { for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i)); };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let p = 44;
  for (let i = 0; i < resampled.length; i++, p += 2) view.setInt16(p, resampled[i], true);

  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return 'data:audio/wav;base64,' + btoa(bin);
}

async function toggleVoiceRecord() {
  const btn = document.getElementById('voiceBtn');
  if (!me) return;

  if (isRecording) {
    stopVoiceRecord();
    return;
  }

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtx.createMediaStreamSource(mediaStream);
    scriptNode = audioCtx.createScriptProcessor(4096, 1, 1);
    pcmBuffers = [];

    scriptNode.onaudioprocess = e => {
      if (!isRecording) return;
      pcmBuffers.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };

    source.connect(scriptNode);
    scriptNode.connect(audioCtx.destination);

    isRecording = true;
    recSeconds = 0;
    btn.classList.add('recording');
    btn.textContent = '⏹ 0s';

    recTimer = setInterval(() => {
      recSeconds++;
      btn.textContent = `⏹ ${recSeconds}s`;
      if (recSeconds >= 12) stopVoiceRecord();
    }, 1000);
  } catch (err) {
    alert('Nije moguć pristup mikrofonu. Provjeri dopuštenja u pregledniku.');
  }
}

function stopVoiceRecord() {
  if (!isRecording) return;
  isRecording = false;
  clearInterval(recTimer);
  const btn = document.getElementById('voiceBtn');
  btn.classList.remove('recording');
  btn.textContent = '🎤';

  const sampleRate = audioCtx?.sampleRate || 44100;
  try { scriptNode?.disconnect(); } catch (_) {}
  try { mediaStream?.getTracks().forEach(t => t.stop()); } catch (_) {}
  try { audioCtx?.close(); } catch (_) {}

  if (!pcmBuffers.length) return;
  const wavUrl = encodeWavBase64(pcmBuffers, sampleRate);
  pcmBuffers = [];

  if (activeRoom === 'main') {
    socket.emit('pubVoice', { audio: wavUrl });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtVoice', { toId: target?.id, toName, audio: wavUrl });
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
    el.outerHTML = `<div class="deleted-media-note">🗑️ Glasovna poruka je obrisana.</div>`;
  });
});

// KORISNICI I STATUSI
socket.on('userList', list => { onlineUsers = list; renderUsers(); });

function renderUsers() {
  document.getElementById('userCount').textContent = `Online (${onlineUsers.length})`;
  const ul = document.getElementById('userList');
  ul.innerHTML = '';

  onlineUsers.forEach(u => {
    const isUnread = pvtUnread.has(u.name.toLowerCase());
    const item = document.createElement('div');
    item.className = 'u-item' + (isUnread ? ' pvt-unread' : '');

    const row = document.createElement('div');
    row.className = 'u-row';
    const crown = u.isAdmin ? '👑 ' : '';
    const muteIcon = u.isMuted ? '🔇 ' : '';
    const color = u.color || (u.isAdmin ? '#f9e2af' : '#89b4fa');
    row.innerHTML = `<span class="u-name" style="color:${color}">${crown}${muteIcon}${escHtml(u.name)}</span>` + (isUnread ? `<span class="pvt-badge">✉ PVT</span>` : '');
    row.onclick = () => {
      if (me && u.name.toLowerCase() !== me.name.toLowerCase()) openRoom(ensurePvtRoom(u.name));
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

    if (me?.isAdmin && u.name.toLowerCase() !== me.name.toLowerCase()) {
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
