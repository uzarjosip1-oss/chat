const socket = io({
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000
});

const ALLOWED_COLORS = [
  '#38bdf8', '#4ade80', '#facc15', '#fb923c', '#f87171', '#f472b6',
  '#c084fc', '#818cf8', '#2dd4bf', '#a3e635', '#fbbf24', '#f97316',
  '#ef4444', '#ec4899', '#a855f7', '#6366f1', '#14b8a6', '#e2e8f0'
];

const QUICK_EMOJIS = [
  '😀', '😂', '🤣', '😍', '🥰', '😎', '😉', '😢', '😭', '😡',
  '👍', '👎', '❤️', '🔥', '🎉', '🥂', '🍻', '☕', '🎶', '👏',
  '🙏', '💯', '🇭🇷', '🇧🇦', '🇷🇸', '🇸🇮', '🇲🇪', '🇲🇰', '👑', '🛡️'
];

// Stanje aplikacije
let currentUser = null; // { name, color, status, isAdmin, isMod, isRegistered }
let lastJoinPayload = null;
let authMode = 'guest'; // 'guest' | 'login' | 'register'
let selectedColor = ALLOWED_COLORS[0];

let activeRoom = 'main'; // 'main' ili ime korisnika za PVT
let openPvts = new Map(); // lowerPeer -> { peerName, unread: 0, loaded: false }
let onlineUsers = [];
let blockedUsers = new Set(JSON.parse(localStorage.getItem('bc_blocked') || '[]'));

let replyState = null; // { from, text }
let currentPinnedNotice = '';
let isLightTheme = localStorage.getItem('bc_theme') === 'light';

// Glasovne poruke stanje
let isRecording = false;
let recStream = null;
let recAudioCtx = null;
let recProcessor = null;
let recChunks = [];
let recStartTime = 0;
let recTimerInterval = null;

// Pomoćne funkcije
function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTime(ts) {
  const d = new Date(ts || Date.now());
  return d.toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });
}

function extractNoticeText(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const clean = val.trim();
    return clean === '[object Object]' ? '' : clean;
  }
  if (typeof val === 'object' && typeof val.text === 'string') {
    return val.text.trim();
  }
  return '';
}

function saveBlockedList() {
  localStorage.setItem('bc_blocked', JSON.stringify(Array.from(blockedUsers)));
}

function applyTheme() {
  if (isLightTheme) {
    document.body.classList.add('light-theme');
    const btn = $('btnThemeToggle');
    if (btn) btn.textContent = '🌙';
  } else {
    document.body.classList.remove('light-theme');
    const btn = $('btnThemeToggle');
    if (btn) btn.textContent = '☀️';
  }
}

// ==========================================
// 1. INICIJALIZACIJA ULAZNOG EKRANA
// ==========================================
function renderColorGrid(containerId, activeCol, onSelect) {
  const wrap = $(containerId);
  if (!wrap) return;
  wrap.innerHTML = '';
  ALLOWED_COLORS.forEach(hex => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch' + (hex.toLowerCase() === String(activeCol).toLowerCase() ? ' active' : '');
    btn.style.backgroundColor = hex;
    btn.title = hex;
    btn.addEventListener('click', () => {
      wrap.querySelectorAll('.color-swatch').forEach(el => el.classList.remove('active'));
      btn.classList.add('active');
      onSelect(hex);
    });
    wrap.appendChild(btn);
  });
}

function updateAuthUI() {
  document.querySelectorAll('.auth-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.mode === authMode);
  });

  const nameInput = $('loginName');
  const passGroup = $('loginPassGroup');
  const passInput = $('loginPass');
  const passLabel = $('loginPassLabel');
  const colorGroup = $('loginColorGroup');
  const nameVal = (nameInput ? nameInput.value.trim().toLowerCase() : '');

  const isAdminTyped = nameVal === 'admin';

  if (isAdminTyped) {
    if (passGroup) passGroup.style.display = 'block';
    if (passLabel) passLabel.textContent = 'Admin lozinka:';
    if (passInput) passInput.placeholder = 'Unesi Admin lozinku...';
    if (colorGroup) colorGroup.style.display = 'block';
  } else if (authMode === 'guest') {
    if (passGroup) passGroup.style.display = 'none';
    if (colorGroup) colorGroup.style.display = 'block';
  } else if (authMode === 'login') {
    if (passGroup) passGroup.style.display = 'block';
    if (passLabel) passLabel.textContent = 'Lozinka:';
    if (passInput) passInput.placeholder = 'Unesi svoju lozinku...';
    if (colorGroup) colorGroup.style.display = 'block';
  } else if (authMode === 'register') {
    if (passGroup) passGroup.style.display = 'block';
    if (passLabel) passLabel.textContent = 'Nova lozinka (min. 4 znaka):';
    if (passInput) passInput.placeholder = 'Odaberi lozinku za nadimak...';
    if (colorGroup) colorGroup.style.display = 'block';
  }
}

function showAuthError(msg) {
  const errEl = $('loginError');
  if (!errEl) return;
  if (!msg) {
    errEl.style.display = 'none';
    errEl.textContent = '';
  } else {
    errEl.textContent = msg;
    errEl.style.display = 'block';
  }
}

function initLoginScreen() {
  const savedName = localStorage.getItem('bc_name') || '';
  const savedColor = localStorage.getItem('bc_color') || ALLOWED_COLORS[0];
  if (ALLOWED_COLORS.includes(savedColor)) selectedColor = savedColor;

  const nameInput = $('loginName');
  if (nameInput && savedName) {
    nameInput.value = savedName;
  }

  renderColorGrid('loginColorGrid', selectedColor, (hex) => {
    selectedColor = hex;
  });

  document.querySelectorAll('.auth-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      authMode = tab.dataset.mode || 'guest';
      showAuthError('');
      updateAuthUI();
    });
  });

  if (nameInput) {
    nameInput.addEventListener('input', () => {
      showAuthError('');
      updateAuthUI();
    });
  }

  const form = $('loginForm');
  if (form) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      showAuthError('');
      const name = ($('loginName')?.value || '').trim();
      const password = $('loginPass')?.value || '';
      if (!name) {
        showAuthError('Unesite nadimak prije ulaska u chat.');
        return;
      }
      const effectiveMode = name.toLowerCase() === 'admin' ? 'login' : authMode;
      const payload = {
        mode: effectiveMode,
        name,
        password,
        color: selectedColor,
        status: localStorage.getItem('bc_status') || ''
      };
      lastJoinPayload = payload;
      socket.emit('join', payload);
    });
  }

  updateAuthUI();
}

// ==========================================
// 2. PRIKVAČENA OBAVIJEST (ADMIN I MOD)
// ==========================================
function applyPinnedNotice(rawVal) {
  const text = extractNoticeText(rawVal);
  currentPinnedNotice = text;

  const bar = $('pinnedNoticeBar');
  const textEl = $('pinnedNoticeText');
  if (!bar || !textEl) return;

  if (!text) {
    textEl.textContent = '';
    bar.style.display = 'none';
  } else {
    textEl.textContent = text;
    bar.style.display = 'flex';
  }
}

function openPinModal() {
  if (!currentUser || (!currentUser.isAdmin && !currentUser.isMod)) return;
  const modal = $('pinModal');
  const input = $('pinNoticeInput');
  if (input) input.value = currentPinnedNotice || '';
  if (modal) modal.style.display = 'flex';
  if (input) setTimeout(() => input.focus(), 50);
}

function closePinModal() {
  const modal = $('pinModal');
  if (modal) modal.style.display = 'none';
}

function savePinnedNotice() {
  if (!currentUser || (!currentUser.isAdmin && !currentUser.isMod)) return;
  const input = $('pinNoticeInput');
  const val = input ? input.value.trim() : '';
  socket.emit('setPinnedNotice', val);
  closePinModal();
}

function clearPinnedNotice() {
  if (!currentUser || (!currentUser.isAdmin && !currentUser.isMod)) return;
  socket.emit('setPinnedNotice', '');
  closePinModal();
}

// ==========================================
// 3. ULOGE, ZAGLAVLJE I KARTICE SOBA (MAIN + PVT)
// ==========================================
function updateRoleVisibility() {
  const isAdmin = !!(currentUser && currentUser.isAdmin);
  const isMod = !!(currentUser && currentUser.isMod);

  document.querySelectorAll('.admin-only').forEach(el => {
    el.style.display = isAdmin ? '' : 'none';
  });
  document.querySelectorAll('.mod-only').forEach(el => {
    el.style.display = (isAdmin || isMod) ? '' : 'none';
  });
}

function renderRoomTabs() {
  const tabsWrap = $('roomTabs');
  if (!tabsWrap) return;
  tabsWrap.innerHTML = '';

  // Glavna soba tab
  const mainBtn = document.createElement('button');
  mainBtn.type = 'button';
  mainBtn.className = 'room-tab' + (activeRoom === 'main' ? ' active' : '');
  mainBtn.textContent = 'Glavna soba';
  mainBtn.addEventListener('click', () => switchRoom('main'));
  tabsWrap.appendChild(mainBtn);

  // PVT tabovi
  openPvts.forEach((info, lowerPeer) => {
    const wrap = document.createElement('div');
    wrap.className = 'room-tab pvt-tab' + (activeRoom.toLowerCase() === lowerPeer ? ' active' : '') + (info.unread > 0 ? ' has-unread' : '');

    const label = document.createElement('span');
    label.textContent = info.peerName + (info.unread > 0 ? ` (${info.unread})` : '');
    label.addEventListener('click', () => switchRoom(info.peerName));

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tab-close';
    closeBtn.textContent = '×';
    closeBtn.title = 'Zatvori privatni razgovor';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closePvtRoom(info.peerName);
    });

    wrap.appendChild(label);
    wrap.appendChild(closeBtn);
    tabsWrap.appendChild(wrap);
  });
}

function ensurePvtContainer(peerName) {
  const lower = peerName.toLowerCase();
  const safeId = 'room-pvt-' + lower.replace(/[^a-z0-9]/g, '_');
  let box = $(safeId);
  if (!box) {
    box = document.createElement('div');
    box.id = safeId;
    box.className = 'messages-area pvt-area';
    box.style.display = 'none';
    const container = $('messagesContainer');
    if (container) container.appendChild(box);
  }
  return box;
}

function openPvtRoom(peerName, switchToIt = true) {
  if (!peerName || !currentUser) return;
  if (peerName.toLowerCase() === currentUser.name.toLowerCase()) return;
  const lower = peerName.toLowerCase();

  if (!openPvts.has(lower)) {
    openPvts.set(lower, { peerName, unread: 0, loaded: false });
    ensurePvtContainer(peerName);
    socket.emit('getPvtHistory', peerName);
  }

  if (switchToIt) {
    switchRoom(peerName);
  } else {
    renderRoomTabs();
  }
}

function closePvtRoom(peerName) {
  const lower = peerName.toLowerCase();
  openPvts.delete(lower);
  const safeId = 'room-pvt-' + lower.replace(/[^a-z0-9]/g, '_');
  const box = $(safeId);
  if (box) box.remove();

  if (activeRoom.toLowerCase() === lower) {
    switchRoom('main');
  } else {
    renderRoomTabs();
  }
}

function switchRoom(roomName) {
  activeRoom = roomName;
  cancelReply();

  const mainBox = $('room-main');
  if (mainBox) mainBox.style.display = (roomName === 'main') ? 'flex' : 'none';

  // Prikvačena obavijest prikazuje se samo u Glavnoj sobi
  const pinBar = $('pinnedNoticeBar');
  if (pinBar) {
    pinBar.style.display = (roomName === 'main' && currentPinnedNotice) ? 'flex' : 'none';
  }

  document.querySelectorAll('.pvt-area').forEach(el => {
    el.style.display = 'none';
  });

  if (roomName !== 'main') {
    const lower = roomName.toLowerCase();
    const info = openPvts.get(lower);
    if (info) {
      info.unread = 0;
      const box = ensurePvtContainer(info.peerName);
      box.style.display = 'flex';
      box.scrollTop = box.scrollHeight;
    }
  } else if (mainBox) {
    mainBox.scrollTop = mainBox.scrollHeight;
  }

  const input = $('msgInput');
  if (input) {
    input.placeholder = roomName === 'main'
      ? 'Napiši poruku, @ime ili zalijepi link...'
      : `Privatna poruka za ${roomName}...`;
  }

  renderRoomTabs();
}

// ==========================================
// 4. ODGOVOR NA PORUKU (REPLY)
// ==========================================
function setReply(from, rawSnippet) {
  const snippet = String(rawSnippet || '').trim().slice(0, 120);
  replyState = { from, text: snippet };

  const bar = $('replyBar');
  const barText = $('replyBarText');
  if (bar && barText) {
    barText.textContent = `↩️ Odgovaraš prema ${from}${snippet ? ': „' + snippet + '”' : ''}`;
    bar.style.display = 'flex';
  }

  const input = $('msgInput');
  if (input) {
    input.placeholder = `Odgovor prema ${from}: napiši poruku...`;
    input.focus();
  }
}

function cancelReply() {
  replyState = null;
  const bar = $('replyBar');
  if (bar) bar.style.display = 'none';

  const input = $('msgInput');
  if (input) {
    input.placeholder = activeRoom === 'main'
      ? 'Napiši poruku, @ime ili zalijepi link...'
      : `Privatna poruka za ${activeRoom}...`;
  }
}

// ==========================================
// 5. FORMATIRANJE TEKSTA, LINKOVA I YOUTUBE-A
// ==========================================
function extractYouTubeId(url) {
  const m = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function formatMessageContent(rawText) {
  let escaped = escapeHtml(rawText);
  const ytIds = [];

  // Pretvori URL-ove u klikabilne linkove i izdvoji YouTube ID
  escaped = escaped.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
    const ytId = extractYouTubeId(url);
    if (ytId && !ytIds.includes(ytId)) ytIds.push(ytId);
    return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="chat-link">${url}</a>`;
  });

  // Istakni @spominjanja
  if (currentUser) {
    const myTag = '@' + currentUser.name.toLowerCase();
    escaped = escaped.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_.-]+)/g, (full, space, tag) => {
      const isMe = tag.toLowerCase() === myTag;
      return `${space}<span class="mention-tag${isMe ? ' mention-me' : ''}">${tag}</span>`;
    });
  }

  let ytHtml = '';
  ytIds.forEach(id => {
    ytHtml += `
      <div class="yt-embed-wrap">
        <iframe src="https://www.youtube.com/embed/${id}" loading="lazy" allowfullscreen></iframe>
      </div>`;
  });

  return `<span class="msg-text-body">${escaped}</span>${ytHtml}`;
}

// ==========================================
// 6. ISCRTAVANJE PORUKA (MAIN I PVT)
// ==========================================
function createMessageElement(msg, targetRoom) {
  if (msg.type === 'system') {
    const div = document.createElement('div');
    div.className = 'sys-msg';
    div.id = msg.id || '';
    div.textContent = msg.text;
    return div;
  }

  // Provjeri je li pošiljatelj blokiran
  if (msg.from && blockedUsers.has(msg.from.toLowerCase()) && (!currentUser || msg.from.toLowerCase() !== currentUser.name.toLowerCase())) {
    return null;
  }

  const isOwn = currentUser && msg.from && msg.from.toLowerCase() === currentUser.name.toLowerCase();
  const row = document.createElement('div');
  row.className = 'msg-row' + (isOwn ? ' own-msg' : '');
  if (msg.id) row.dataset.msgId = msg.id;

  const badge = msg.isAdmin ? '👑 ' : msg.isMod ? '🛡️ ' : '';
  const senderColor = msg.color || '#38bdf8';

  // Citat odgovora (Reply)
  let quoteHtml = '';
  if (msg.replyTo && msg.replyTo.from) {
    const qText = msg.replyTo.text ? `: ${escapeHtml(msg.replyTo.text)}` : '';
    quoteHtml = `<div class="reply-quote">↩️ <strong>${escapeHtml(msg.replyTo.from)}</strong>${qText}</div>`;
  }

  // Sadržaj poruke
  let bodyHtml = '';
  let replySnippet = '';

  if (msg.type === 'image') {
    replySnippet = '📷 Slika';
    bodyHtml = `
      <div class="msg-img-wrap">
        <img src="${msg.image}" alt="Slika" class="chat-img" loading="lazy" onclick="openLightbox('${msg.image}')">
      </div>`;
  } else if (msg.type === 'voice') {
    replySnippet = `🎤 Glasovna poruka (${msg.duration || 1}s)`;
    bodyHtml = `
      <div class="msg-voice-wrap">
        <audio controls preload="metadata" src="${msg.audio}" class="chat-audio"></audio>
        <span class="voice-dur">${msg.duration || 1}s</span>
      </div>`;
  } else {
    replySnippet = msg.text || '';
    bodyHtml = formatMessageContent(msg.text || '');
    if (msg.edited) {
      bodyHtml += ` <span class="edited-tag">(uređeno)</span>`;
    }
  }

  // Gumbi akcija uz poruku
  let actionsHtml = `<button type="button" class="msg-act-btn btn-reply" title="Odgovori na poruku">↩️</button>`;

  if (isOwn && msg.type === 'text' && (Date.now() - (msg.time || 0) < 60000)) {
    actionsHtml += `<button type="button" class="msg-act-btn btn-edit" title="Uredi poruku (unutar 60s)">✏️</button>`;
  }

  const canDelete = currentUser && (
    currentUser.isAdmin ||
    (currentUser.isMod && !msg.isAdmin && !msg.isMod)
  );
  if (canDelete && targetRoom === 'main') {
    actionsHtml += `<button type="button" class="msg-act-btn btn-del" title="Obriši poruku">🗑️</button>`;
  }

  row.innerHTML = `
    <div class="msg-bubble">
      ${quoteHtml}
      <div class="msg-header">
        <span class="msg-sender" style="color:${escapeHtml(senderColor)}">${badge}${escapeHtml(msg.from)}</span>
        <span class="msg-time">${formatTime(msg.time)}</span>
        <span class="msg-actions">${actionsHtml}</span>
      </div>
      <div class="msg-content">${bodyHtml}</div>
    </div>
  `;

  // Klik na ime pošiljatelja otvara PVT
  const senderEl = row.querySelector('.msg-sender');
  if (senderEl && !isOwn) {
    senderEl.style.cursor = 'pointer';
    senderEl.title = `Otvori privatni razgovor s ${msg.from}`;
    senderEl.addEventListener('click', () => openPvtRoom(msg.from, true));
  }

  // Gumb Reply
  const replyBtn = row.querySelector('.btn-reply');
  if (replyBtn) {
    replyBtn.addEventListener('click', () => setReply(msg.from, replySnippet));
  }

  // Gumb Edit
  const editBtn = row.querySelector('.btn-edit');
  if (editBtn) {
    editBtn.addEventListener('click', () => {
      const updated = prompt('Uredi svoju poruku:', msg.text || '');
      if (updated !== null && updated.trim() && updated.trim() !== msg.text) {
        socket.emit('editMsg', {
          id: msg.id,
          newText: updated.trim(),
          target: targetRoom
        });
      }
    });
  }

  // Gumb Delete (Admin / Moderator)
  const delBtn = row.querySelector('.btn-del');
  if (delBtn) {
    delBtn.addEventListener('click', () => {
      socket.emit('deleteMsg', { id: msg.id, target: targetRoom });
    });
  }

  return row;
}

function appendMessage(container, msg, targetRoom) {
  if (!container) return;
  const wasAtBottom = (container.scrollHeight - container.scrollTop - container.clientHeight) < 90;
  const el = createMessageElement(msg, targetRoom);
  if (!el) return;
  container.appendChild(el);
  if (wasAtBottom || (currentUser && msg.from === currentUser.name)) {
    container.scrollTop = container.scrollHeight;
  }
}

function openLightbox(src) {
  const lb = $('imageLightbox');
  const img = $('lightboxImg');
  if (lb && img) {
    img.src = src;
    lb.style.display = 'flex';
  }
}

// ==========================================
// 7. POPIS ONLINE KORISNIKA (DESNI STUPAC)
// ==========================================
function toggleBlockUser(name) {
  const lower = name.toLowerCase();
  if (blockedUsers.has(lower)) {
    blockedUsers.delete(lower);
  } else {
    blockedUsers.add(lower);
  }
  saveBlockedList();
  renderUserList();
}

function renderUserList() {
  const listEl = $('userList');
  const countEl = $('onlineCount');
  if (!listEl) return;

  if (countEl) countEl.textContent = String(onlineUsers.length);
  listEl.innerHTML = '';

  onlineUsers.forEach(u => {
    const isMe = currentUser && u.name.toLowerCase() === currentUser.name.toLowerCase();
    const isBlocked = blockedUsers.has(u.name.toLowerCase());
    const badge = u.isAdmin ? '👑 ' : u.isMod ? '🛡️ ' : '';

    const item = document.createElement('div');
    item.className = 'user-item' + (isMe ? ' is-me' : '');

    const topRow = document.createElement('div');
    topRow.className = 'user-top-row';

    const nameBtn = document.createElement('span');
    nameBtn.className = 'user-name';
    nameBtn.style.color = u.color || '#38bdf8';
    nameBtn.textContent = badge + u.name + (u.isMuted ? ' 🔇' : '');
    if (!isMe) {
      nameBtn.style.cursor = 'pointer';
      nameBtn.title = `Privatna poruka za ${u.name}`;
      nameBtn.addEventListener('click', () => openPvtRoom(u.name, true));
    }

    topRow.appendChild(nameBtn);

    // Gumbi pokraj korisnika (ako nije sam sebi)
    if (!isMe && currentUser) {
      const btns = document.createElement('div');
      btns.className = 'user-controls';

      // Privatni razgovor gumb
      const pvtBtn = document.createElement('button');
      pvtBtn.type = 'button';
      pvtBtn.className = 'u-btn';
      pvtBtn.textContent = '💬';
      pvtBtn.title = 'Privatna poruka (PVT)';
      pvtBtn.addEventListener('click', () => openPvtRoom(u.name, true));
      btns.appendChild(pvtBtn);

      // Blokiraj / Odblokiraj za sebe
      const blkBtn = document.createElement('button');
      blkBtn.type = 'button';
      blkBtn.className = 'u-btn' + (isBlocked ? ' active-block' : '');
      blkBtn.textContent = isBlocked ? '✅' : '🚫';
      blkBtn.title = isBlocked ? 'Odblokiraj korisnika' : 'Blokiraj poruke ovog korisnika';
      blkBtn.addEventListener('click', () => toggleBlockUser(u.name));
      btns.appendChild(blkBtn);

      // Moderatorske i Admin kontrole (nitko ne može dirati Admina, Moderator ne može dirati drugog Moderatora)
      const canModerateTarget = !u.isAdmin && (currentUser.isAdmin || (currentUser.isMod && !u.isMod));
      if (canModerateTarget) {
        const muteBtn = document.createElement('button');
        muteBtn.type = 'button';
        muteBtn.className = 'u-btn mod-btn';
        muteBtn.textContent = u.isMuted ? 'Unmute' : 'Mute';
        muteBtn.title = 'Utišaj / Ukloni utišanje';
        muteBtn.addEventListener('click', () => socket.emit('modAction', { action: 'mute', targetName: u.name }));
        btns.appendChild(muteBtn);

        const kickBtn = document.createElement('button');
        kickBtn.type = 'button';
        kickBtn.className = 'u-btn mod-btn';
        kickBtn.textContent = 'Kick';
        kickBtn.title = 'Izbaci iz sobe';
        kickBtn.addEventListener('click', () => socket.emit('modAction', { action: 'kick', targetName: u.name }));
        btns.appendChild(kickBtn);
      }

      // Isključivo Admin kontrole (Ban + Imenuj/Skini Moderatora)
      if (currentUser.isAdmin && !u.isAdmin) {
        const modToggleBtn = document.createElement('button');
        modToggleBtn.type = 'button';
        modToggleBtn.className = 'u-btn admin-mod-btn' + (u.isMod ? ' is-mod' : '');
        modToggleBtn.textContent = u.isMod ? '-Mod' : '+Mod';
        modToggleBtn.title = u.isMod ? 'Ukloni status Moderatora' : 'Imenuj Moderatorom (🛡️)';
        modToggleBtn.addEventListener('click', () => socket.emit('modAction', { action: 'toggleMod', targetName: u.name }));
        btns.appendChild(modToggleBtn);

        const banBtn = document.createElement('button');
        banBtn.type = 'button';
        banBtn.className = 'u-btn ban-btn';
        banBtn.textContent = 'Ban';
        banBtn.title = 'Trajno blokiraj (Ban)';
        banBtn.addEventListener('click', () => {
          if (confirm(`Trajno blokirati (Ban) korisnika ${u.name}?`)) {
            socket.emit('modAction', { action: 'ban', targetName: u.name });
          }
        });
        btns.appendChild(banBtn);
      }

      topRow.appendChild(btns);
    }

    item.appendChild(topRow);

    // Status poruka ispod nadimka
    if (u.status) {
      const stEl = document.createElement('div');
      stEl.className = 'user-status-line';
      stEl.textContent = u.status;
      item.appendChild(stEl);
    }

    listEl.appendChild(item);
  });
}

// ==========================================
// 8. SLANJE PORUKA, SLIKA I GLASOVNIH PORUKA
// ==========================================
function sendCurrentMessage() {
  const input = $('msgInput');
  if (!input || !currentUser) return;
  const text = input.value.trim();
  if (!text) return;

  const payload = {
    text,
    replyTo: replyState
  };

  if (activeRoom === 'main') {
    socket.emit('pubMsg', payload);
  } else {
    socket.emit('pvtMsg', { to: activeRoom, ...payload });
  }

  input.value = '';
  cancelReply();
}

function handleImageUpload(file) {
  if (!file || !currentUser) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      // Smanji prevelike slike s mobitela radi brzine
      const maxDim = 1280;
      let w = img.width;
      let h = img.height;
      if (w > maxDim || h > maxDim) {
        if (w > h) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);

      if (activeRoom === 'main') {
        socket.emit('pubImg', { image: dataUrl, replyTo: replyState });
      } else {
        socket.emit('pvtImg', { to: activeRoom, image: dataUrl, replyTo: replyState });
      }
      cancelReply();
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

// Univerzalni 16kHz mono WAV snimač (radi na iOS, Android i PC preglednicima)
function encodeWav16k(samples, sourceRate) {
  const targetRate = 16000;
  const ratio = sourceRate / targetRate;
  const newLength = Math.round(samples.length / ratio);
  const downsampled = new Float32Array(newLength);

  for (let i = 0; i < newLength; i++) {
    const idx = Math.min(samples.length - 1, Math.floor(i * ratio));
    downsampled[i] = samples[idx];
  }

  const buffer = new ArrayBuffer(44 + downsampled.length * 2);
  const view = new DataView(buffer);

  function writeStr(offset, str) {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  }

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + downsampled.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, downsampled.length * 2, true);

  let offset = 44;
  for (let i = 0; i < downsampled.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, downsampled[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

async function toggleVoiceRecord() {
  const btn = $('btnVoice');
  const recStatus = $('voiceRecStatus');

  if (!isRecording) {
    try {
      recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      recAudioCtx = new AudioCtx();
      if (recAudioCtx.state === 'suspended') {
        await recAudioCtx.resume();
      }
      const source = recAudioCtx.createMediaStreamSource(recStream);
      recProcessor = recAudioCtx.createScriptProcessor(4096, 1, 1);
      recChunks = [];

      recProcessor.onaudioprocess = (e) => {
        if (!isRecording) return;
        const inputData = e.inputBuffer.getChannelData(0);
        recChunks.push(new Float32Array(inputData));
      };

      source.connect(recProcessor);
      recProcessor.connect(recAudioCtx.destination);

      isRecording = true;
      recStartTime = Date.now();
      if (btn) btn.classList.add('recording');
      if (recStatus) {
        recStatus.style.display = 'inline-block';
        recStatus.textContent = '🔴 0s';
      }

      recTimerInterval = setInterval(() => {
        const sec = Math.floor((Date.now() - recStartTime) / 1000);
        if (recStatus) recStatus.textContent = `🔴 ${sec}s`;
        if (sec >= 45) toggleVoiceRecord();
      }, 500);
    } catch (err) {
      alert('Nije moguće pristupiti mikrofonu. Provjerite dozvole u pregledniku.');
    }
  } else {
    isRecording = false;
    clearInterval(recTimerInterval);
    if (btn) btn.classList.remove('recording');
    if (recStatus) recStatus.style.display = 'none';

    const duration = Math.max(1, Math.round((Date.now() - recStartTime) / 1000));
    const sampleRate = recAudioCtx ? recAudioCtx.sampleRate : 44100;

    try {
      if (recProcessor) recProcessor.disconnect();
      if (recStream) recStream.getTracks().forEach(t => t.stop());
      if (recAudioCtx) await recAudioCtx.close();
    } catch (_) {}

    if (recChunks.length > 0) {
      const totalLen = recChunks.reduce((acc, c) => acc + c.length, 0);
      const merged = new Float32Array(totalLen);
      let pos = 0;
      recChunks.forEach(c => {
        merged.set(c, pos);
        pos += c.length;
      });

      const wavBlob = encodeWav16k(merged, sampleRate);
      const reader = new FileReader();
      reader.onloadend = () => {
        const audioDataUrl = reader.result;
        if (activeRoom === 'main') {
          socket.emit('pubVoice', { audio: audioDataUrl, duration, replyTo: replyState });
        } else {
          socket.emit('pvtVoice', { to: activeRoom, audio: audioDataUrl, duration, replyTo: replyState });
        }
        cancelReply();
      };
      reader.readAsDataURL(wavBlob);
    }
  }
}

// ==========================================
// 9. ADMIN PANEL I MODALI
// ==========================================
function renderAdminPanel(data) {
  if (!data) return;

  // Popis registriranih korisnika i moderatora
  const regList = $('adminRegList');
  if (regList) {
    regList.innerHTML = '';
    const regs = data.registeredUsers || [];
    if (regs.length === 0) {
      regList.innerHTML = '<div class="admin-empty">Nema registriranih korisnika.</div>';
    } else {
      regs.forEach(r => {
        const row = document.createElement('div');
        row.className = 'admin-list-row';
        row.innerHTML = `
          <span style="color:${escapeHtml(r.color)}">${r.isMod ? '🛡️ ' : ''}${escapeHtml(r.name)}</span>
          <div class="admin-row-btns">
            <button type="button" class="btn-sm btn-mod-toggle">${r.isMod ? 'Skini Mod' : 'Imenuj Mod'}</button>
            <button type="button" class="btn-sm btn-danger btn-del-reg">Obriši</button>
          </div>
        `;
        row.querySelector('.btn-mod-toggle').addEventListener('click', () => {
          socket.emit('modAction', { action: 'toggleMod', targetName: r.name });
        });
        row.querySelector('.btn-del-reg').addEventListener('click', () => {
          if (confirm(`Obrisati registraciju korisnika ${r.name}?`)) {
            socket.emit('adminAction', { type: 'deleteReg', value: r.name });
          }
        });
        regList.appendChild(row);
      });
    }
  }

  // Popis blokiranih nadimaka i IP adresa
  const banList = $('adminBanList');
  if (banList) {
    banList.innerHTML = '';
    const bNames = data.bannedNames || [];
    const bIps = data.bannedIps || [];
    if (bNames.length === 0 && bIps.length === 0) {
      banList.innerHTML = '<div class="admin-empty">Nema aktivnih banova.</div>';
    } else {
      bNames.forEach(n => {
        const row = document.createElement('div');
        row.className = 'admin-list-row';
        row.innerHTML = `<span>Nadimak: <strong>${escapeHtml(n)}</strong></span><button type="button" class="btn-sm">Odbaniraj</button>`;
        row.querySelector('button').addEventListener('click', () => {
          socket.emit('adminAction', { type: 'unbanName', value: n });
        });
        banList.appendChild(row);
      });
      bIps.forEach(ip => {
        const row = document.createElement('div');
        row.className = 'admin-list-row';
        row.innerHTML = `<span>IP: <strong>${escapeHtml(ip)}</strong></span><button type="button" class="btn-sm">Odbaniraj</button>`;
        row.querySelector('button').addEventListener('click', () => {
          socket.emit('adminAction', { type: 'unbanIp', value: ip });
        });
        banList.appendChild(row);
      });
    }
  }
}

function initChatControls() {
  // Brzi emotikoni iznad polja za unos
  const emojiBar = $('quickEmojiBar');
  if (emojiBar) {
    emojiBar.innerHTML = '';
    QUICK_EMOJIS.forEach(em => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji-btn';
      b.textContent = em;
      b.addEventListener('click', () => {
        const inp = $('msgInput');
        if (inp) {
          inp.value += em;
          inp.focus();
        }
      });
      emojiBar.appendChild(b);
    });
  }

  // Slanje poruke
  const sendBtn = $('btnSend');
  const msgInput = $('msgInput');
  if (sendBtn) sendBtn.addEventListener('click', sendCurrentMessage);
  if (msgInput) {
    msgInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendCurrentMessage();
      }
    });
  }

  // Odustani od odgovora (Reply)
  const cancelReplyBtn = $('btnCancelReply');
  if (cancelReplyBtn) cancelReplyBtn.addEventListener('click', cancelReply);

  // Slika upload
  const imgBtn = $('btnImage');
  const imgInput = $('imageFileInput');
  if (imgBtn && imgInput) {
    imgBtn.addEventListener('click', () => imgInput.click());
    imgInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        handleImageUpload(e.target.files[0]);
        e.target.value = '';
      }
    });
  }

  // Glasovna poruka
  const voiceBtn = $('btnVoice');
  if (voiceBtn) voiceBtn.addEventListener('click', toggleVoiceRecord);

  // Tema (Tamna / Bijela)
  const themeBtn = $('btnThemeToggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      isLightTheme = !isLightTheme;
      localStorage.setItem('bc_theme', isLightTheme ? 'light' : 'dark');
      applyTheme();
    });
  }

  // Status modal
  const statusBtn = $('btnStatus');
  if (statusBtn) {
    statusBtn.addEventListener('click', () => {
      const inp = $('statusInput');
      if (inp) inp.value = (currentUser && currentUser.status) || '';
      $('statusModal').style.display = 'flex';
    });
  }
  if ($('btnSaveStatus')) {
    $('btnSaveStatus').addEventListener('click', () => {
      const val = ($('statusInput')?.value || '').trim();
      if (currentUser) currentUser.status = val;
      localStorage.setItem('bc_status', val);
      socket.emit('updateProfile', { status: val });
      $('statusModal').style.display = 'none';
    });
  }
  if ($('btnClearStatus')) {
    $('btnClearStatus').addEventListener('click', () => {
      if (currentUser) currentUser.status = '';
      localStorage.removeItem('bc_status');
      socket.emit('updateProfile', { status: '' });
      $('statusModal').style.display = 'none';
    });
  }
  if ($('btnCloseStatusModal')) {
    $('btnCloseStatusModal').addEventListener('click', () => {
      $('statusModal').style.display = 'none';
    });
  }

  // Boja modal
  const colorBtn = $('btnColor');
  if (colorBtn) {
    colorBtn.addEventListener('click', () => {
      renderColorGrid('modalColorGrid', currentUser ? currentUser.color : selectedColor, (hex) => {
        selectedColor = hex;
        if (currentUser) currentUser.color = hex;
        localStorage.setItem('bc_color', hex);
        socket.emit('updateProfile', { color: hex });
        $('colorModal').style.display = 'none';
      });
      $('colorModal').style.display = 'flex';
    });
  }
  if ($('btnCloseColorModal')) {
    $('btnCloseColorModal').addEventListener('click', () => {
      $('colorModal').style.display = 'none';
    });
  }

  // Prikvačena obavijest gumbi
  if ($('btnPinNotice')) $('btnPinNotice').addEventListener('click', openPinModal);
  if ($('btnSavePin')) $('btnSavePin').addEventListener('click', savePinnedNotice);
  if ($('btnClearPin')) $('btnClearPin').addEventListener('click', clearPinnedNotice);
  if ($('btnClosePinModal')) $('btnClosePinModal').addEventListener('click', closePinModal);
  if ($('btnDismissPinBar')) $('btnDismissPinBar').addEventListener('click', clearPinnedNotice);

  // Očisti sobu (Admin)
  if ($('btnClearRoom')) {
    $('btnClearRoom').addEventListener('click', () => {
      if (confirm('Obrisati sve poruke u glavnoj sobi svima?')) {
        socket.emit('clearRoom');
      }
    });
  }

  // Admin Panel modal
  if ($('btnAdminPanel')) {
    $('btnAdminPanel').addEventListener('click', () => {
      $('adminModal').style.display = 'flex';
    });
  }
  if ($('btnCloseAdminModal')) {
    $('btnCloseAdminModal').addEventListener('click', () => {
      $('adminModal').style.display = 'none';
    });
  }
  if ($('btnChangeAdminPass')) {
    $('btnChangeAdminPass').addEventListener('click', () => {
      const np = ($('newAdminPassInput')?.value || '').trim();
      if (np.length < 4) {
        alert('Nova Admin lozinka mora imati najmanje 4 znaka.');
        return;
      }
      socket.emit('adminAction', { type: 'changeAdminPass', value: np });
      $('newAdminPassInput').value = '';
    });
  }

  // Mobitel gumb za prikaz/sakrivanje popisa korisnika
  if ($('btnToggleUsersMobile')) {
    $('btnToggleUsersMobile').addEventListener('click', () => {
      const sidebar = $('usersSidebar');
      if (sidebar) sidebar.classList.toggle('mobile-open');
    });
  }

  // Lightbox zatvaranje
  if ($('imageLightbox')) {
    $('imageLightbox').addEventListener('click', () => {
      $('imageLightbox').style.display = 'none';
    });
  }

  // Odjava
  if ($('btnLogout')) {
    $('btnLogout').addEventListener('click', () => {
      lastJoinPayload = null;
      currentUser = null;
      location.reload();
    });
  }
}

// ==========================================
// 10. SOCKET.IO DOGAĐAJI
// ==========================================
socket.on('authError', (msg) => {
  showAuthError(msg);
});

socket.on('joinSuccess', ({ user, pinnedNotice, history }) => {
  currentUser = user;
  localStorage.setItem('bc_name', user.name);
  localStorage.setItem('bc_color', user.color);

  const loginScreen = $('loginScreen');
  const chatApp = $('chatApp');
  if (loginScreen) loginScreen.style.display = 'none';
  if (chatApp) chatApp.style.display = 'flex';

  updateRoleVisibility();
  applyPinnedNotice(pinnedNotice);

  const mainBox = $('room-main');
  if (mainBox) {
    mainBox.innerHTML = '';
    (history || []).forEach(m => appendMessage(mainBox, m, 'main'));
    mainBox.scrollTop = mainBox.scrollHeight;
  }

  switchRoom('main');
});

socket.on('connect', () => {
  if (currentUser && lastJoinPayload) {
    socket.emit('resume', {
      ...lastJoinPayload,
      color: currentUser.color,
      status: currentUser.status
    });
  }
});

socket.on('userList', (list) => {
  onlineUsers = Array.isArray(list) ? list : [];
  renderUserList();
});

socket.on('roleUpdated', ({ isAdmin, isMod }) => {
  if (!currentUser) return;
  currentUser.isAdmin = !!isAdmin;
  currentUser.isMod = !!isMod;
  updateRoleVisibility();
  renderUserList();
});

socket.on('pinnedNotice', (notice) => {
  applyPinnedNotice(notice);
});

socket.on('mainMsg', (msg) => {
  const mainBox = $('room-main');
  appendMessage(mainBox, msg, 'main');
});

socket.on('pvtHistory', ({ peer, messages }) => {
  if (!peer) return;
  const lower = peer.toLowerCase();
  const info = openPvts.get(lower);
  if (!info) return;
  info.loaded = true;
  const box = ensurePvtContainer(info.peerName);
  box.innerHTML = '';
  (messages || []).forEach(m => appendMessage(box, m, info.peerName));
  box.scrollTop = box.scrollHeight;
});

socket.on('pvtMsg', ({ peer, msg }) => {
  if (!peer || !msg) return;
  if (blockedUsers.has(peer.toLowerCase())) return;

  const lower = peer.toLowerCase();
  if (!openPvts.has(lower)) {
    openPvts.set(lower, { peerName: peer, unread: 0, loaded: true });
    ensurePvtContainer(peer);
  }

  const info = openPvts.get(lower);
  const box = ensurePvtContainer(info.peerName);
  appendMessage(box, msg, info.peerName);

  if (activeRoom.toLowerCase() !== lower) {
    info.unread = (info.unread || 0) + 1;
  }
  renderRoomTabs();
});

socket.on('msgEdited', ({ target, id, text }) => {
  const row = document.querySelector(`.msg-row[data-msg-id="${id}"]`);
  if (!row) return;
  const contentEl = row.querySelector('.msg-content');
  if (contentEl) {
    contentEl.innerHTML = formatMessageContent(text) + ` <span class="edited-tag">(uređeno)</span>`;
  }
});

socket.on('msgDeleted', ({ id }) => {
  const row = document.querySelector(`.msg-row[data-msg-id="${id}"]`);
  if (row) row.remove();
});

socket.on('roomCleared', () => {
  const mainBox = $('room-main');
  if (mainBox) {
    mainBox.innerHTML = '<div class="sys-msg">👑 Admin je očistio poruke u glavnoj sobi.</div>';
  }
});

socket.on('adminData', (data) => {
  renderAdminPanel(data);
});

socket.on('sysNotice', (text) => {
  const mainBox = $('room-main');
  appendMessage(mainBox, {
    id: 'sys-' + Date.now(),
    type: 'system',
    text
  }, 'main');
});

socket.on('forceDisconnect', (reason) => {
  lastJoinPayload = null;
  currentUser = null;
  alert(reason || 'Veza je prekinuta.');
  location.reload();
});

// Pokretanje pri učitavanju stranice
document.addEventListener('DOMContentLoaded', () => {
  applyTheme();
  initLoginScreen();
  initChatControls();
});
