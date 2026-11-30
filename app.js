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
let currentPinnedNotice = '';

const loadedPvtHistory = new Set();
const pvtUnread = new Set();
const blockedUsers = new Set(JSON.parse(localStorage.getItem('chatBlocked') || '[]'));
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

// BOJE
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
  document.getElementById('btnSound').textContent = soundEnabled ? '🔔' : '🔕';
}

// PRIJAVA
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
      const pinBtn = document.getElementById('btnPinNotice');
      if (pinBtn) pinBtn.style.display = 'inline-block';
    }
    applyPinnedNotice(res.pinnedNotice || '');
    renderHistory(res.mainHistory || []);
  });
}

function renderHistory(list) {
  const box = document.getElementById('room-main');
  box.innerHTML = '';
  if (Array.isArray(list)) {
    list.forEach(m => renderPubMessage(m, true));
    box.scrollTop = box.scrollHeight;
  }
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
        applyPinnedNotice(res.pinnedNotice || '');
        if (Array.isArray(res.mainHistory)) renderHistory(res.mainHistory);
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
        if (res?.ok) {
          applyPinnedNotice(res.pinnedNotice || '');
          if (Array.isArray(res.mainHistory)) renderHistory(res.mainHistory);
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

// PRIKVAČENA OBAVIJEST (ADMIN)
function applyPinnedNotice(text) {
  currentPinnedNotice = text || '';
  const bar = document.getElementById('pinnedNoticeBar');
  const txt = document.getElementById('pinnedNoticeText');
  if (!bar || !txt) return;
  if (currentPinnedNotice) {
    txt.textContent = currentPinnedNotice;
    bar.style.display = 'flex';
  } else {
    bar.style.display = 'none';
  }
}

function openPinModal() {
  const inp = document.getElementById('inpPinNotice');
  if (inp) inp.value = currentPinnedNotice;
  const modal = document.getElementById('pinModal');
  if (modal) modal.style.display = 'flex';
}

function savePinnedNotice() {
  const inp = document.getElementById('inpPinNotice');
  const text = inp ? inp.value.trim().slice(0, 140) : '';
  socket.emit('setPinnedNotice', { text });
  const modal = document.getElementById('pinModal');
  if (modal) modal.style.display = 'none';
}

function savePinNotice() { savePinnedNotice(); }
function savePin() { savePinnedNotice(); }

function clearPinnedNotice() {
  socket.emit('setPinnedNotice', { text: '' });
  const modal = document.getElementById('pinModal');
  if (modal) modal.style.display = 'none';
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

// SOBE I KARTICE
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
    t.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  } else {
    const t = document.getElementById('tab-' + roomId);
    if (t) {
      t.classList.add('active'); t.classList.remove('unread');
      t.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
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
function setReply(from, snippet) {
  const cleanFrom = String(from || '').trim();
  const cleanText = String(snippet || 'Poruka').trim().slice(0, 90);
  replyTarget = { from: cleanFrom, text: cleanText };

  const bar = document.getElementById('replyBar');
  const lbl = document.getElementById('replyBarText');
  if (bar && lbl) {
    lbl.textContent = `↩️ Odgovaraš prema ${cleanFrom}: „${cleanText}”`;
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
  if (inp) inp.placeholder = 'Napiši poruku, @ime, /kocka, /anketa ili link...';
}

// BRZE ANKETE I IGRICE
function openPollModal() {
  document.getElementById('pollQ').value = '';
  document.getElementById('pollOpt1').value = '';
  document.getElementById('pollOpt2').value = '';
  document.getElementById('pollOpt3').value = '';
  document.getElementById('pollOpt4').value = '';
  document.getElementById('pollModal').style.display = 'flex';
}

function submitPoll() {
  const question = document.getElementById('pollQ').value.trim();
  const options = [
    document.getElementById('pollOpt1').value.trim(),
    document.getElementById('pollOpt2').value.trim(),
    document.getElementById('pollOpt3').value.trim(),
    document.getElementById('pollOpt4').value.trim()
  ].filter(Boolean);

  if (!question || options.length < 2) {
    alert('Upiši pitanje i barem 2 odgovora!');
    return;
  }
  const toName = activeRoom === 'main' ? '' : activeRoom.replace('pvt-', '');
  socket.emit('createPoll', { room: activeRoom === 'main' ? 'main' : 'pvt', toName, question, options });
  document.getElementById('pollModal').style.display = 'none';
}

function votePoll(pollId, optIdx) {
  const toName = activeRoom === 'main' ? '' : activeRoom.replace('pvt-', '');
  socket.emit('votePoll', { pollId, optIdx, room: activeRoom === 'main' ? 'main' : 'pvt', toName });
}

function renderPollCard(poll) {
  const total = (poll.options || []).reduce((sum, o) => sum + (o.votes ? o.votes.length : 0), 0);
  const myNameLow = me ? me.name.toLowerCase() : '';
  const optsHtml = (poll.options || []).map((o, idx) => {
    const count = o.votes ? o.votes.length : 0;
    const pct = total > 0 ? Math.round((count / total) * 100) : 0;
    const voted = o.votes && o.votes.includes(myNameLow);
    return `<button class="poll-opt${voted ? ' voted' : ''}" onclick="votePoll('${poll.id}', ${idx})">
      <div class="poll-bar" style="width:${pct}%"></div>
      <div class="poll-opt-row"><span>${voted ? '✅ ' : ''}${escHtml(o.text)}</span><span>${count} (${pct}%)</span></div>
    </button>`;
  }).join('');
  return `<div class="poll-card" data-poll-id="${poll.id}">
    <div class="poll-q">📊 ${escHtml(poll.question)}</div>
    ${optsHtml}
    <div class="poll-foot">Ukupno glasova: ${total} • Pokrenuo/la: ${escHtml(poll.creator)}</div>
  </div>`;
}

socket.on('pollUpdated', poll => {
  document.querySelectorAll(`.poll-card[data-poll-id="${poll.id}"]`).forEach(el => {
    el.outerHTML = renderPollCard(poll);
  });
});

function openGamesModal() {
  document.getElementById('gamesModal').style.display = 'flex';
}

function runGame(cmd) {
  document.getElementById('gamesModal').style.display = 'none';
  if (activeRoom === 'main') {
    socket.emit('pubMsg', { text: cmd });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtMsg', { toId: target?.id, toName, text: cmd });
  }
}

function run8Ball() {
  const q = document.getElementById('inp8Ball').value.trim();
  document.getElementById('inp8Ball').value = '';
  runGame(q ? `/8ball ${q}` : '/8ball');
}

// PORUKE
function sendMsg() {
  const inp = document.getElementById('msgInput');
  const text = inp.value.trim();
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

function buildReplyQuoteHtml(r) {
  if (!r || !r.from) return '';
  const qText = r.text ? `: ${escHtml(r.text)}` : '';
  return `<div class="reply-quote">↩️ <b>${escHtml(r.from)}</b>${qText}</div>`;
}

function extractReplySnippet(data) {
  if (data.poll) return `📊 Anketa: ${data.poll.question}`;
  if (data.rawText && data.rawText.trim()) return data.rawText.trim();
  const tmp = document.createElement('div');
  tmp.innerHTML = data.html || '';
  if (tmp.querySelector('img')) return '📷 Slika';
  if (tmp.querySelector('audio')) return '🎤 Glasovna poruka';
  const plain = (tmp.textContent || '').trim();
  return plain || 'Poruka';
}

function renderPubMessage(data, silent = false) {
  if (blockedUsers.has(String(data.from || '').toLowerCase())) return;
  const box = document.getElementById('room-main');
  const isMine = me && data.from.toLowerCase() === me.name.toLowerCase();
  const isMentioned = me && !isMine && data.html && data.html.toLowerCase().includes('@' + me.name.toLowerCase());

  const div = document.createElement('div');
  div.className = 'msg' + (isMentioned ? ' mentioned' : '') + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const crown = data.isAdmin ? '👑 ' : '';
  const color = data.color || (data.isAdmin ? '#f9e2af' : '#89b4fa');
  const quoteHtml = buildReplyQuoteHtml(data.replyTo);
  const editedTag = data.edited ? `<span class="edited-tag">(uređeno)</span>` : '';
  const bodyHtml = data.poll ? renderPollCard(data.poll) : `${quoteHtml}<div class="msg-body">${data.html} ${editedTag}</div>`;

  div.innerHTML = `<div class="meta"><span><span class="author" style="color:${color}" onclick="mentionUser('${escAttr(data.from)}')">${crown}${escHtml(data.from)}</span> • ${data.time}</span><span class="msg-actions"></span></div>${bodyHtml}`;

  const actions = div.querySelector('.msg-actions');
  const replyBtn = document.createElement('button');
  replyBtn.className = 'act-msg-btn';
  replyBtn.title = 'Odgovori';
  replyBtn.textContent = '↩️';
  replyBtn.onclick = () => setReply(data.from, extractReplySnippet(data));
  actions.appendChild(replyBtn);

  if (isMine && data.canEdit && data.msgId && !data.poll) {
    const editBtn = document.createElement('button');
    editBtn.className = 'act-msg-btn';
    editBtn.title = 'Uredi poruku (do 60s)';
    editBtn.textContent = '✏️';
    editBtn.onclick = () => editOwnMessage(data.msgId, data.rawText || '');
    actions.appendChild(editBtn);
  }

  if (me?.isAdmin && data.msgId) {
    const delBtn = document.createElement('button');
    delBtn.className = 'del-msg-btn';
    delBtn.textContent = '🗑️';
    delBtn.onclick = () => deleteMainMsg(data.msgId);
    actions.appendChild(delBtn);
  }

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

function editOwnMessage(msgId, currentText) {
  const next = prompt('Uredi svoju poruku:', currentText);
  if (next !== null && next.trim()) {
    socket.emit('editMsg', { msgId, text: next.trim() });
  }
}

socket.on('msgEdited', data => {
  const row = document.querySelector(`.msg[data-row-msgid="${data.msgId}"] .msg-body`);
  if (row) row.innerHTML = `${data.html} <span class="edited-tag">(uređeno)</span>`;
});

function renderPvtMessage(data, silent = false) {
  if (!me) return;
  if (blockedUsers.has(String(data.fromName || '').toLowerCase())) return;
  const isMine = data.fromName.toLowerCase() === me.name.toLowerCase();
  const partner = isMine ? data.toName : data.fromName;
  const roomId = ensurePvtRoom(partner);
  const box = document.getElementById('room-' + roomId);

  const div = document.createElement('div');
  div.className = 'msg' + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  const crown = data.fromAdmin ? '👑 ' : '';
  const color = data.fromColor || (data.fromAdmin ? '#f9e2af' : '#89b4fa');
  const quoteHtml = buildReplyQuoteHtml(data.replyTo);
  const bodyHtml = data.poll ? renderPollCard(data.poll) : `${quoteHtml}<div class="msg-body">${data.html}</div>`;

  div.innerHTML = `<div class="meta"><span><span class="author" style="color:${color}">${crown}${escHtml(data.fromName)}</span> • ${data.time}</span><span class="msg-actions"></span></div>${bodyHtml}`;

  const actions = div.querySelector('.msg-actions');
  const replyBtn = document.createElement('button');
  replyBtn.className = 'act-msg-btn';
  replyBtn.title = 'Odgovori';
  replyBtn.textContent = '↩️';
  replyBtn.onclick = () => setReply(data.fromName, extractReplySnippet(data));
  actions.appendChild(replyBtn);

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
    el.outerHTML = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
  });
});

// GLASOVNE PORUKE (UNIVERZALNI 16kHz MONO WAV ZA MOBITEL + PC)
let voiceCtx = null;
let voiceStream = null;
let voiceProcessor = null;
let voiceSamples = [];
let voiceSampleRate = 16000;
let voiceTimer = null;
let voiceSec = 0;
let isRecordingVoice = false;

async function toggleVoiceRecord() {
  const btn = document.getElementById('voiceBtn');
  if (isRecordingVoice) {
    stopAndSendVoice();
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert('Tvoj preglednik ne podržava snimanje zvuka.');
    return;
  }
  try {
    voiceStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    voiceCtx = new AudioCtx();
    voiceSampleRate = voiceCtx.sampleRate;
    const source = voiceCtx.createMediaStreamSource(voiceStream);
    voiceProcessor = voiceCtx.createScriptProcessor(4096, 1, 1);
    voiceSamples = [];

    voiceProcessor.onaudioprocess = e => {
      if (!isRecordingVoice) return;
      const ch = e.inputBuffer.getChannelData(0);
      voiceSamples.push(new Float32Array(ch));
    };

    source.connect(voiceProcessor);
    voiceProcessor.connect(voiceCtx.destination);
    isRecordingVoice = true;
    voiceSec = 0;
    btn.classList.add('rec');
    btn.textContent = '⏹️ 0s';

    voiceTimer = setInterval(() => {
      voiceSec++;
      btn.textContent = `⏹️ ${voiceSec}s`;
      if (voiceSec >= 12) stopAndSendVoice();
    }, 1000);
  } catch (_) {
    alert('Nije dopušten pristup mikrofonu.');
  }
}

function stopAndSendVoice() {
  if (!isRecordingVoice) return;
  isRecordingVoice = false;
  clearInterval(voiceTimer);
  const btn = document.getElementById('voiceBtn');
  btn.classList.remove('rec');
  btn.textContent = '🎤';

  try { voiceProcessor.disconnect(); } catch (_) {}
  try { voiceStream.getTracks().forEach(t => t.stop()); } catch (_) {}
  try { voiceCtx.close(); } catch (_) {}

  if (!voiceSamples.length || !me) return;
  const wavUrl = encodeWavBase64(voiceSamples, voiceSampleRate, 16000);
  voiceSamples = [];

  if (activeRoom === 'main') {
    socket.emit('pubVoice', { audio: wavUrl });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtVoice', { toId: target?.id, toName, audio: wavUrl });
  }
}

function encodeWavBase64(chunks, inRate, outRate) {
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const c of chunks) { merged.set(c, offset); offset += c.length; }

  const ratio = inRate / outRate;
  const newLen = Math.floor(merged.length / ratio);
  const pcm = new Int16Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const s = Math.max(-1, Math.min(1, merged[Math.floor(i * ratio)]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }

  const buffer = new ArrayBuffer(44 + pcm.byteLength);
  const view = new DataView(buffer);
  const writeStr = (pos, str) => { for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcm.byteLength, true);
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
  view.setUint32(40, pcm.byteLength, true);

  const bytes = new Uint8Array(buffer);
  bytes.set(new Uint8Array(pcm.buffer), 44);

  let bin = '';
  for (let i = 0; i < bytes.byteLength; i += 8192) {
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

// BLOKIRANJE KORISNIKA (IGNORE)
function toggleBlockUser(name) {
  const low = name.toLowerCase();
  if (blockedUsers.has(low)) blockedUsers.delete(low);
  else blockedUsers.add(low);
  localStorage.setItem('chatBlocked', JSON.stringify([...blockedUsers]));
  renderUsers();
}

// KORISNICI I STATUSI
socket.on('userList', list => { onlineUsers = list; renderUsers(); });

function renderUsers() {
  document.getElementById('userCount').textContent = `Online (${onlineUsers.length})`;
  const ul = document.getElementById('userList');
  ul.innerHTML = '';

  onlineUsers.forEach(u => {
    const lowName = u.name.toLowerCase();
    const isMe = me && lowName === me.name.toLowerCase();
    const isUnread = pvtUnread.has(lowName);
    const isBlocked = blockedUsers.has(lowName);

    const item = document.createElement('div');
    item.className = 'u-item' + (isUnread ? ' pvt-unread' : '');

    const row = document.createElement('div');
    row.className = 'u-row';
    const crown = u.isAdmin ? '👑 ' : '';
    const muteIcon = u.isMuted ? '🔇 ' : '';
    const color = u.color || (u.isAdmin ? '#f9e2af' : '#89b4fa');
    const blockBtn = !isMe ? `<button class="blk-btn${isBlocked ? ' on' : ''}" title="${isBlocked ? 'Odblokiraj' : 'Blokiraj'}" onclick="event.stopPropagation();toggleBlockUser('${escAttr(u.name)}')">${isBlocked ? '✅' : '🚫'}</button>` : '';
    row.innerHTML = `<span class="u-name" style="color:${color}">${crown}${muteIcon}${escHtml(u.name)}</span><span style="display:flex;align-items:center;gap:3px;">${isUnread ? '<span class="pvt-badge">✉ PVT</span>' : ''}${blockBtn}</span>`;
    row.onclick = () => {
      if (!isMe) openRoom(ensurePvtRoom(u.name));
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
