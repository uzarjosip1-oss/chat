/* Balkanci Chat v7.1 - Stabilna klijentska aplikacija (100% usklađena s server.js, index.html i style.css) */
'use strict';

const COLORS = [
  '#60a5fa', '#34d399', '#fbbf24', '#f87171', '#a78bfa', '#f472b6',
  '#38bdf8', '#4ade80', '#facc15', '#fb923c', '#c084fc', '#fb7185',
  '#2dd4bf', '#a3e635', '#e879f9', '#818cf8', '#22d3ee', '#f59e0b'
];

const QUICK_EMOJIS = [
  '😀','😂','🤣','😊','😍','😘','😎','🤔','😢','😡',
  '👍','👎','❤️','🔥','🎉','🍻','☕','🎶','🇭🇷','🇧🇦',
  '🇷🇸','🇸🇮','🇲🇪','🇲🇰','🙏','💪','👏','🙌','👀','💯'
];

const ALL_EMOJIS = [
  ...QUICK_EMOJIS,
  '😁','😅','😉','😋','😜','🤪','🤩','🥳','😏','😒','🙄','😬','😴','🤤','😷','🤒',
  '🤕','🤢','🤮','🤧','🥵','🥶','🥴','😵','🤯','🤠','😇','🥺','😭','😤','🤬','😈',
  '👿','💀','☠️','💩','🤡','👻','👽','🤖','🎃','😺','😸','😹','😻','😼','😽','🙀',
  '👋','🤚','🖐️','✋','🖖','👌','🤌','🤏','✌️','🤞','🤟','🤘','🤙','👈','👉','👆',
  '👇','☝️','✊','👊','🤛','🤜','🫶','👐','🤲','🤝','💅','🤳','💃','🕺','🌹','🌺',
  '🌸','🌼','🌻','🌞','🌝','🌙','⭐','🌟','✨','⚡','☀️','🌈','☔','❄️','🍕','🍔',
  '🍟','🌭','🍿','🥓','🥚','🍳','🥞','🧇','🥖','🥨','🧀','🥗','🥙','🌮','🌯','🍖',
  '🍗','🥩','🍰','🎂','🧁','🍫','🍬','🍭','🍩','🍪','🍺','🍷','🥂','🥃','🍸','🍹',
  '⚽','🏀','🏈','⚾','🎾','🏐','🎱','🏓','🏸','🥊','🎮','🎲','🎸','🎹','🎺','🎻',
  '🚗','🚕','🚙','🚌','🏎️','🚓','🚑','🚒','✈️','🚀','🛸','⛵','🚤','🛳️','🏠','🏖️'
];

let socket = null;
let myNick = '';
let myColor = COLORS[0];
let myStatus = '';
let myAuthType = 'guest';
let myPassword = '';
let isAdmin = false;

let activeTab = 'main'; // 'main' ili 'pvt:Nadimak'
let onlineUsers = [];
let blockedUsers = new Set();
let pvtTabs = new Map(); // nick -> { unread: 0, messages: [] }
let mainMessages = [];
let currentPinnedNotice = '';
let replyContext = null; // { id, from, text }
let unreadMain = 0;

// Glasovne poruke
let isRecording = false;
let recStream = null;
let recAudioCtx = null;
let recProcessor = null;
let recChunks = [];
let recTimer = null;
let recSeconds = 0;

// Zvuk obavijesti
let soundEnabled = true;

// DOM pomoćnici
const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractNoticeText(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || trimmed === '[object Object]') return '';
    return trimmed;
  }
  if (typeof val === 'object') {
    if (typeof val.text === 'string') return val.text.trim();
    if (typeof val.notice === 'string') return val.notice.trim();
    if (typeof val.message === 'string') return val.message.trim();
  }
  return '';
}

function showToast(msg, type = 'info') {
  let container = $('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 300);
  }, 3200);
}

function playBeep(freq = 660, duration = 0.08) {
  if (!soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch (e) {}
}

// ==========================================
// 1. INICIJALIZACIJA ULAZNOG EKRANA
// ==========================================
function initLoginScreen() {
  const colorGrid = $('loginColorGrid') || $('colorGrid');
  if (colorGrid) {
    colorGrid.innerHTML = '';
    COLORS.forEach((col, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch' + (idx === 0 ? ' selected' : '');
      btn.style.backgroundColor = col;
      btn.title = col;
      btn.onclick = () => {
        myColor = col;
        colorGrid.querySelectorAll('.color-swatch').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
      };
      colorGrid.appendChild(btn);
    });
  }

  // Tabovi: Gost / Prijava / Registracija
  const tabBtns = document.querySelectorAll('.auth-tab, [data-auth-tab]');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-auth-tab') || btn.getAttribute('data-tab') || 'guest';
      setAuthMode(mode);
    });
  });

  const nickInput = $('loginNick');
  if (nickInput) {
    nickInput.addEventListener('input', () => {
      const val = nickInput.value.trim().toLowerCase();
      const passGroup = $('loginPassGroup') || $('passFieldWrap');
      if (val === 'admin') {
        if (passGroup) passGroup.style.display = 'block';
      } else if (myAuthType === 'guest') {
        if (passGroup) passGroup.style.display = 'none';
      }
    });
    nickInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleJoinSubmit();
    });
  }

  const passInput = $('loginPass');
  if (passInput) {
    passInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleJoinSubmit();
    });
  }

  const joinBtn = $('btnJoinChat') || $('joinBtn');
  if (joinBtn) {
    joinBtn.addEventListener('click', handleJoinSubmit);
  }

  setAuthMode('guest');
}

function setAuthMode(mode) {
  myAuthType = mode;
  document.querySelectorAll('.auth-tab, [data-auth-tab]').forEach(btn => {
    const t = btn.getAttribute('data-auth-tab') || btn.getAttribute('data-tab');
    btn.classList.toggle('active', t === mode);
  });

  const passGroup = $('loginPassGroup') || $('passFieldWrap');
  const passConfirmGroup = $('loginPassConfirmGroup');
  const nickVal = ($('loginNick')?.value || '').trim().toLowerCase();

  if (passGroup) {
    if (mode === 'login' || mode === 'register' || nickVal === 'admin') {
      passGroup.style.display = 'block';
    } else {
      passGroup.style.display = 'none';
    }
  }
  if (passConfirmGroup) {
    passConfirmGroup.style.display = mode === 'register' ? 'block' : 'none';
  }
}
window.setAuthMode = setAuthMode;

function handleJoinSubmit() {
  const nickEl = $('loginNick');
  const passEl = $('loginPass');
  const passConfirmEl = $('loginPassConfirm');
  const errEl = $('loginError');

  const nick = (nickEl?.value || '').trim();
  const pass = (passEl?.value || '').trim();
  const passConfirm = (passConfirmEl?.value || '').trim();

  if (errEl) {
    errEl.textContent = '';
    errEl.style.display = 'none';
  }

  if (!nick || nick.length < 2 || nick.length > 20) {
    showLoginError('Nadimak mora imati između 2 i 20 znakova.');
    return;
  }

  if (nick.toLowerCase() === 'admin' && !pass) {
    const passGroup = $('loginPassGroup') || $('passFieldWrap');
    if (passGroup) passGroup.style.display = 'block';
    showLoginError('Unesi Admin lozinku.');
    return;
  }

  if (myAuthType === 'login' && !pass) {
    showLoginError('Unesi lozinku za prijavu.');
    return;
  }

  if (myAuthType === 'register') {
    if (!pass || pass.length < 4) {
      showLoginError('Lozinka mora imati najmanje 4 znaka.');
      return;
    }
    if (passConfirmEl && pass !== passConfirm) {
      showLoginError('Lozinke se ne podudaraju.');
      return;
    }
  }

  myNick = nick;
  myPassword = pass;

  if (!socket) initSocket();

  socket.emit('join', {
    nick: myNick,
    color: myColor,
    authType: nick.toLowerCase() === 'admin' ? 'login' : myAuthType,
    password: myPassword
  });
}
window.handleJoinSubmit = handleJoinSubmit;

function showLoginError(msg) {
  const errEl = $('loginError');
  if (errEl) {
    errEl.textContent = msg;
    errEl.style.display = 'block';
  } else {
    showToast(msg, 'error');
  }
}

// ==========================================
// 2. SOCKET.IO POVEZIVANJE I DOGAĐAJI
// ==========================================
function initSocket() {
  socket = io({
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000
  });

  socket.on('connect', () => {
    if (myNick && $('chatScreen')?.style.display !== 'none') {
      socket.emit('resume', {
        nick: myNick,
        color: myColor,
        status: myStatus,
        authType: myNick.toLowerCase() === 'admin' ? 'login' : myAuthType,
        password: myPassword
      });
    }
  });

  socket.on('joinError', (msg) => {
    showLoginError(msg || 'Greška pri ulasku u chat.');
  });

  socket.on('joined', (data) => {
    myNick = data.nick || myNick;
    myColor = data.color || myColor;
    myStatus = data.status || '';
    isAdmin = !!data.isAdmin;

    const loginScreen = $('loginScreen');
    const chatScreen = $('chatScreen');
    if (loginScreen) loginScreen.style.display = 'none';
    if (chatScreen) chatScreen.style.display = 'flex';

    // Admin kontrole
    document.querySelectorAll('.admin-only').forEach(el => {
      el.style.display = isAdmin ? '' : 'none';
    });

    if (data.pinnedNotice !== undefined) {
      applyPinnedNotice(data.pinnedNotice);
    } else {
      applyPinnedNotice('');
    }

    if (Array.isArray(data.history)) {
      mainMessages = data.history;
      renderMessages();
    }

    initChatUI();
    showToast(`Dobrodošao u chat, ${myNick}!`, 'success');
  });

  socket.on('pinnedNotice', (notice) => {
    applyPinnedNotice(notice);
  });

  socket.on('users', (list) => {
    onlineUsers = Array.isArray(list) ? list : [];
    renderUsers();
  });

  socket.on('sysMsg', (text) => {
    addSystemMessage('main', text);
  });

  socket.on('pubMsg', (msg) => {
    if (!msg) return;
    if (msg.from && blockedUsers.has(msg.from.toLowerCase())) return;
    mainMessages.push(msg);
    if (mainMessages.length > 150) mainMessages.shift();
    if (activeTab === 'main') {
      appendMessageElement(msg, 'main');
      scrollToBottom();
    } else {
      unreadMain++;
      updateRoomTabsUI();
    }
    if (msg.from !== myNick) playBeep(620, 0.06);
  });

  socket.on('pvtMsg', (msg) => {
    if (!msg) return;
    const partner = msg.from === myNick ? msg.to : msg.from;
    if (!partner) return;
    if (msg.from !== myNick && blockedUsers.has(msg.from.toLowerCase())) return;

    ensurePvtTab(partner, false);
    const tabData = pvtTabs.get(partner);
    tabData.messages.push(msg);
    if (tabData.messages.length > 150) tabData.messages.shift();

    if (activeTab === `pvt:${partner}`) {
      appendMessageElement(msg, `pvt:${partner}`);
      scrollToBottom();
    } else if (msg.from !== myNick) {
      tabData.unread++;
      updateRoomTabsUI();
      playBeep(820, 0.1);
    }
  });

  socket.on('pvtHistory', ({ withUser, messages }) => {
    if (!withUser) return;
    ensurePvtTab(withUser, false);
    const tabData = pvtTabs.get(withUser);
    tabData.messages = Array.isArray(messages) ? messages : [];
    if (activeTab === `pvt:${withUser}`) {
      renderMessages();
    }
  });

  socket.on('msgEdited', ({ id, room, newText }) => {
    if (!id) return;
    if (room === 'main' || !room) {
      const m = mainMessages.find(x => x.id === id);
      if (m) {
        m.text = newText;
        m.edited = true;
      }
      if (activeTab === 'main') renderMessages();
    } else {
      pvtTabs.forEach((tab, partner) => {
        const m = tab.messages.find(x => x.id === id);
        if (m) {
          m.text = newText;
          m.edited = true;
          if (activeTab === `pvt:${partner}`) renderMessages();
        }
      });
    }
  });

  socket.on('msgDeleted', ({ id, room }) => {
    if (!id) return;
    mainMessages = mainMessages.filter(x => x.id !== id);
    pvtTabs.forEach(tab => {
      tab.messages = tab.messages.filter(x => x.id !== id);
    });
    const el = document.querySelector(`[data-msg-id="${CSS.escape(String(id))}"]`);
    if (el) el.remove();
  });

  socket.on('roomCleared', () => {
    mainMessages = [];
    if (activeTab === 'main') renderMessages();
    showToast('Admin je očistio glavnu sobu.', 'info');
  });

  socket.on('kicked', (reason) => {
    alert(reason || 'Izbacili su te iz sobe.');
    location.reload();
  });

  socket.on('banned', (reason) => {
    alert(reason || 'Zabranjen ti je pristup chatu.');
    location.reload();
  });

  socket.on('adminData', (data) => {
    renderAdminModalData(data);
  });

  socket.on('toast', ({ msg, type }) => {
    showToast(msg, type || 'info');
  });
}

// ==========================================
// 3. PRIKVAČENA OBAVIJEST (PINNED NOTICE)
// ==========================================
function applyPinnedNotice(rawNotice) {
  const cleanText = extractNoticeText(rawNotice);
  currentPinnedNotice = cleanText;

  const bar = $('pinnedNoticeBar');
  const textEl = $('pinnedNoticeText');

  if (!bar) return;

  if (cleanText) {
    if (textEl) textEl.textContent = cleanText;
    bar.style.display = 'flex';
  } else {
    if (textEl) textEl.textContent = '';
    bar.style.display = 'none';
  }
}

function openPinModal() {
  if (!isAdmin) return;
  const modal = $('pinModal');
  if (!modal) return;
  const inp = $('inpPinNotice') || modal.querySelector('input, textarea');
  if (inp) {
    inp.value = currentPinnedNotice || '';
  }
  modal.style.display = 'flex';
  if (inp) setTimeout(() => inp.focus(), 50);
}
window.openPinModal = openPinModal;

function closePinModal() {
  const modal = $('pinModal');
  if (modal) modal.style.display = 'none';
}
window.closePinModal = closePinModal;

function savePinnedNotice() {
  if (!isAdmin || !socket) return;
  const modal = $('pinModal');
  const inp = $('inpPinNotice') || modal?.querySelector('input, textarea');
  const text = (inp?.value || '').trim();
  socket.emit('setPinnedNotice', text);
  applyPinnedNotice(text);
  closePinModal();
  showToast(text ? 'Obavijest je prikvačena na vrh sobe.' : 'Obavijest je uklonjena.', 'success');
}
window.savePinnedNotice = savePinnedNotice;
window.savePin = savePinnedNotice;

function clearPinnedNotice() {
  if (!isAdmin || !socket) return;
  socket.emit('setPinnedNotice', '');
  applyPinnedNotice('');
  closePinModal();
  showToast('Obavijest je uklonjena.', 'info');
}
window.clearPinnedNotice = clearPinnedNotice;

// ==========================================
// 4. INICIJALIZACIJA GLAVNOG SUČELJA CHATA
// ==========================================
let chatUIInitialized = false;
function initChatUI() {
  if (chatUIInitialized) return;
  chatUIInitialized = true;

  // Brzi emojiji
  const quickBar = $('quickEmojiBar');
  if (quickBar) {
    quickBar.innerHTML = '';
    QUICK_EMOJIS.forEach(em => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji-btn';
      b.textContent = em;
      b.onclick = () => insertTextAtCursor(em);
      quickBar.appendChild(b);
    });
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'emoji-more-btn';
    moreBtn.textContent = '😀 Više (300+)';
    moreBtn.onclick = toggleFullEmojiPicker;
    quickBar.appendChild(moreBtn);
  }

  // Veliki emoji picker
  const emojiGrid = $('fullEmojiGrid');
  if (emojiGrid) {
    emojiGrid.innerHTML = '';
    ALL_EMOJIS.forEach(em => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji-btn';
      b.textContent = em;
      b.onclick = () => {
        insertTextAtCursor(em);
        const picker = $('fullEmojiPicker');
        if (picker) picker.style.display = 'none';
      };
      emojiGrid.appendChild(b);
    });
  }

  // Izbornik boja u zaglavlju
  const headerColorGrid = $('headerColorGrid');
  if (headerColorGrid) {
    headerColorGrid.innerHTML = '';
    COLORS.forEach(col => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'color-swatch';
      b.style.backgroundColor = col;
      b.onclick = () => {
        myColor = col;
        if (socket) socket.emit('changeColor', col);
        const pop = $('colorPopover');
        if (pop) pop.style.display = 'none';
      };
      headerColorGrid.appendChild(b);
    });
  }

  // Unos poruke i slanje
  const msgInput = $('msgInput');
  if (msgInput) {
    msgInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });
  }

  const sendBtn = $('btnSend');
  if (sendBtn) {
    sendBtn.addEventListener('click', sendMessage);
  }

  // Slanje slike
  const imgInput = $('imgFileInput');
  if (imgInput) {
    imgInput.addEventListener('change', handleImageUpload);
  }

  // Tema (tamna / svijetla)
  const savedTheme = localStorage.getItem('balkanci_theme');
  if (savedTheme === 'light') {
    document.body.classList.add('light-theme');
  }

  updateRoomTabsUI();
}

function toggleFullEmojiPicker() {
  const picker = $('fullEmojiPicker');
  if (!picker) return;
  picker.style.display = picker.style.display === 'block' ? 'none' : 'block';
}
window.toggleFullEmojiPicker = toggleFullEmojiPicker;

function insertTextAtCursor(txt) {
  const inp = $('msgInput');
  if (!inp) return;
  const start = inp.selectionStart ?? inp.value.length;
  const end = inp.selectionEnd ?? inp.value.length;
  inp.value = inp.value.slice(0, start) + txt + inp.value.slice(end);
  inp.focus();
  inp.selectionStart = inp.selectionEnd = start + txt.length;
}

function toggleTheme() {
  document.body.classList.toggle('light-theme');
  const isLight = document.body.classList.contains('light-theme');
  localStorage.setItem('balkanci_theme', isLight ? 'light' : 'dark');
}
window.toggleTheme = toggleTheme;

function toggleSound() {
  soundEnabled = !soundEnabled;
  const btn = $('btnSound');
  if (btn) btn.textContent = soundEnabled ? '🔔' : '🔕';
  showToast(soundEnabled ? 'Zvuk obavijesti uključen.' : 'Zvuk obavijesti isključen.', 'info');
}
window.toggleSound = toggleSound;

function toggleColorPopover() {
  const pop = $('colorPopover');
  if (!pop) return;
  pop.style.display = pop.style.display === 'block' ? 'none' : 'block';
}
window.toggleColorPopover = toggleColorPopover;

function openStatusModal() {
  const modal = $('statusModal');
  const inp = $('inpStatus');
  if (inp) inp.value = myStatus || '';
  if (modal) modal.style.display = 'flex';
}
window.openStatusModal = openStatusModal;

function closeStatusModal() {
  const modal = $('statusModal');
  if (modal) modal.style.display = 'none';
}
window.closeStatusModal = closeStatusModal;

function saveStatus() {
  const inp = $('inpStatus');
  myStatus = (inp?.value || '').trim().slice(0, 40);
  if (socket) socket.emit('changeStatus', myStatus);
  closeStatusModal();
}
window.saveStatus = saveStatus;

function clearMainRoom() {
  if (!isAdmin || !socket) return;
  if (confirm('Očistiti sve poruke u glavnoj sobi?')) {
    socket.emit('clearRoom');
  }
}
window.clearMainRoom = clearMainRoom;

function logoutChat() {
  if (confirm('Odjaviti se iz chata?')) {
    if (socket) socket.disconnect();
    location.reload();
  }
}
window.logoutChat = logoutChat;

function toggleUsersDrawer() {
  const sidebar = $('usersSidebar');
  if (sidebar) sidebar.classList.toggle('open');
}
window.toggleUsersDrawer = toggleUsersDrawer;

// ==========================================
// 5. SOBE I PRIVATNI RAZGOVORI (PVT)
// ==========================================
function switchTab(tabKey) {
  activeTab = tabKey;
  cancelReply();

  if (tabKey === 'main') {
    unreadMain = 0;
  } else if (tabKey.startsWith('pvt:')) {
    const partner = tabKey.slice(4);
    const tab = pvtTabs.get(partner);
    if (tab) tab.unread = 0;
    if (socket) socket.emit('getPvtHistory', partner);
  }

  updateRoomTabsUI();
  renderMessages();

  const sidebar = $('usersSidebar');
  if (sidebar) sidebar.classList.remove('open');
}
window.switchTab = switchTab;

function ensurePvtTab(partner, switchToIt = true) {
  if (!partner || partner === myNick) return;
  if (!pvtTabs.has(partner)) {
    pvtTabs.set(partner, { unread: 0, messages: [] });
  }
  updateRoomTabsUI();
  if (switchToIt) {
    switchTab(`pvt:${partner}`);
  }
}
window.openPvt = (partner) => ensurePvtTab(partner, true);

function closePvtTab(partner, e) {
  if (e) e.stopPropagation();
  pvtTabs.delete(partner);
  if (activeTab === `pvt:${partner}`) {
    switchTab('main');
  } else {
    updateRoomTabsUI();
  }
}
window.closePvtTab = closePvtTab;

function updateRoomTabsUI() {
  const bar = $('roomTabsBar');
  if (!bar) return;
  bar.innerHTML = '';

  // Glavna soba
  const mainBtn = document.createElement('button');
  mainBtn.type = 'button';
  mainBtn.className = 'room-tab' + (activeTab === 'main' ? ' active' : '');
  mainBtn.innerHTML = `Glavna soba${unreadMain > 0 ? ` <span class="badge">${unreadMain}</span>` : ''}`;
  mainBtn.onclick = () => switchTab('main');
  bar.appendChild(mainBtn);

  // PVT tabovi
  pvtTabs.forEach((data, partner) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'room-tab pvt-tab' + (activeTab === `pvt:${partner}` ? ' active' : '');
    tab.innerHTML = `💬 ${escapeHtml(partner)}${data.unread > 0 ? ` <span class="badge">${data.unread}</span>` : ''} <span class="close-tab" title="Zatvori">✕</span>`;
    tab.onclick = () => switchTab(`pvt:${partner}`);
    const closeEl = tab.querySelector('.close-tab');
    if (closeEl) closeEl.onclick = (e) => closePvtTab(partner, e);
    bar.appendChild(tab);
  });
}

// ==========================================
// 6. POPIS ONLINE KORISNIKA (ADMIN PRVI)
// ==========================================
function renderUsers() {
  const listEl = $('usersList');
  const countEl = $('onlineCount');
  if (countEl) countEl.textContent = String(onlineUsers.length);
  if (!listEl) return;

  listEl.innerHTML = '';

  const sorted = [...onlineUsers].sort((a, b) => {
    if (a.isAdmin && !b.isAdmin) return -1;
    if (!a.isAdmin && b.isAdmin) return 1;
    return (a.nick || '').localeCompare(b.nick || '');
  });

  sorted.forEach(u => {
    const item = document.createElement('div');
    item.className = 'user-item';

    const isMe = u.nick === myNick;
    const isBlocked = blockedUsers.has((u.nick || '').toLowerCase());

    const topRow = document.createElement('div');
    topRow.className = 'user-row-top';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'user-nick';
    nameSpan.style.color = u.color || '#60a5fa';
    nameSpan.innerHTML = `${u.isAdmin ? '👑 ' : ''}${escapeHtml(u.nick)}${u.muted ? ' 🔇' : ''}${isBlocked ? ' 🚫' : ''}`;
    if (!isMe) {
      nameSpan.style.cursor = 'pointer';
      nameSpan.title = 'Klikni za privatni razgovor';
      nameSpan.onclick = () => ensurePvtTab(u.nick, true);
    }
    topRow.appendChild(nameSpan);

    // Gumb za blokiranje (za druge korisnike)
    if (!isMe && !u.isAdmin) {
      const blkBtn = document.createElement('button');
      blkBtn.type = 'button';
      blkBtn.className = 'btn-mini-icon';
      blkBtn.title = isBlocked ? 'Odblokiraj korisnika' : 'Blokiraj poruke ovog korisnika';
      blkBtn.textContent = isBlocked ? '✅' : '🚫';
      blkBtn.onclick = (e) => {
        e.stopPropagation();
        toggleBlockUser(u.nick);
      };
      topRow.appendChild(blkBtn);
    }

    item.appendChild(topRow);

    if (u.status) {
      const st = document.createElement('div');
      st.className = 'user-status-sub';
      st.textContent = u.status;
      item.appendChild(st);
    }

    // Admin kontrole nad drugim korisnicima
    if (isAdmin && !isMe && !u.isAdmin) {
      const actions = document.createElement('div');
      actions.className = 'user-admin-actions';

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'btn-mod btn-mute';
      muteBtn.textContent = u.muted ? 'Unmute' : 'Mute';
      muteBtn.onclick = () => socket.emit('adminAction', { action: 'mute', target: u.nick });

      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.className = 'btn-mod btn-kick';
      kickBtn.textContent = 'Kick';
      kickBtn.onclick = () => socket.emit('adminAction', { action: 'kick', target: u.nick });

      const banBtn = document.createElement('button');
      banBtn.type = 'button';
      banBtn.className = 'btn-mod btn-ban';
      banBtn.textContent = 'Ban';
      banBtn.onclick = () => {
        if (confirm(`Trajno banirati korisnika ${u.nick}?`)) {
          socket.emit('adminAction', { action: 'ban', target: u.nick });
        }
      };

      actions.append(muteBtn, kickBtn, banBtn);
      item.appendChild(actions);
    }

    listEl.appendChild(item);
  });
}

function toggleBlockUser(nick) {
  const key = nick.toLowerCase();
  if (blockedUsers.has(key)) {
    blockedUsers.delete(key);
    showToast(`Korisnik ${nick} je odblokiran.`, 'info');
  } else {
    blockedUsers.add(key);
    showToast(`Korisnik ${nick} je blokiran (njegove poruke su skrivene).`, 'info');
  }
  renderUsers();
  renderMessages();
}

// ==========================================
// 7. SLANJE, CITIRANJE (REPLY) I UREĐIVANJE PORUKA
// ==========================================
function setReply(msg) {
  if (!msg) return;
  let snippet = '';
  if (msg.type === 'image') snippet = '📷 Slika';
  else if (msg.type === 'voice') snippet = '🎤 Glasovna poruka';
  else snippet = (msg.text || '').trim();

  if (snippet.length > 70) snippet = snippet.slice(0, 67) + '...';

  replyContext = {
    id: msg.id || '',
    from: msg.from || 'Korisnik',
    text: snippet
  };

  const replyBar = $('replyBar');
  const replyText = $('replyBarText');
  if (replyText) {
    replyText.textContent = `↩️ Odgovaraš prema ${replyContext.from}: „${replyContext.text}”`;
  }
  if (replyBar) {
    replyBar.style.display = 'flex';
  }

  const inp = $('msgInput');
  if (inp) {
    inp.placeholder = `Odgovor prema ${replyContext.from}: napiši poruku...`;
    inp.focus();
  }
}

function cancelReply() {
  replyContext = null;
  const replyBar = $('replyBar');
  if (replyBar) replyBar.style.display = 'none';
  const inp = $('msgInput');
  if (inp) inp.placeholder = 'Napiši poruku, @ime ili zalijepi link...';
}
window.cancelReply = cancelReply;

function sendMessage() {
  const inp = $('msgInput');
  if (!inp || !socket) return;
  const text = inp.value.trim();
  if (!text) return;

  const payload = {
    text,
    replyTo: replyContext ? { ...replyContext } : null
  };

  if (activeTab === 'main') {
    socket.emit('pubMsg', payload);
  } else if (activeTab.startsWith('pvt:')) {
    const to = activeTab.slice(4);
    socket.emit('pvtMsg', { ...payload, to });
  }

  inp.value = '';
  cancelReply();
}
window.sendMessage = sendMessage;

function editOwnMessage(msg) {
  if (!msg || !msg.id || !socket) return;
  const updated = prompt('Uredi svoju poruku:', msg.text || '');
  if (updated === null) return;
  const clean = updated.trim();
  if (!clean || clean === msg.text) return;

  socket.emit('editMsg', {
    id: msg.id,
    room: activeTab === 'main' ? 'main' : activeTab.slice(4),
    newText: clean
  });
}

// ==========================================
// 8. PRIKAZ PORUKA, SLIKA, GLASOVNIH I YOUTUBE-A
// ==========================================
function formatMessageText(rawText) {
  let html = escapeHtml(rawText);

  // Isticanje @nadimak
  html = html.replace(/(^|\s)(@[a-zA-Z0-9_čćžšđČĆŽŠĐ]+)/g, '$1<span class="mention">$2</span>');

  // Pretvaranje URL-ova u klikabilne linkove (novi tab)
  html = html.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="chat-link">${url}</a>`;
  });

  return html;
}

function extractYouTubeId(text) {
  if (!text) return null;
  const m = text.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function renderMessages() {
  const box = $('messagesBox');
  if (!box) return;
  box.innerHTML = '';

  const list = activeTab === 'main'
    ? mainMessages
    : (pvtTabs.get(activeTab.slice(4))?.messages || []);

  list.forEach(msg => {
    if (msg.from && blockedUsers.has(msg.from.toLowerCase())) return;
    appendMessageElement(msg, activeTab);
  });

  scrollToBottom();
}

function addSystemMessage(room, text) {
  if (activeTab !== room) return;
  const box = $('messagesBox');
  if (!box) return;
  const div = document.createElement('div');
  div.className = 'sys-msg';
  div.textContent = text;
  box.appendChild(div);
  scrollToBottom();
}

function appendMessageElement(msg, roomKey) {
  const box = $('messagesBox');
  if (!box || !msg) return;

  const row = document.createElement('div');
  row.className = 'msg-row' + (msg.from === myNick ? ' own-msg' : '');
  if (msg.id) row.setAttribute('data-msg-id', String(msg.id));

  // Citat ako postoji
  if (msg.replyTo && (msg.replyTo.from || msg.replyTo.text)) {
    const q = document.createElement('div');
    q.className = 'reply-quote';
    const rFrom = escapeHtml(msg.replyTo.from || '');
    const rText = escapeHtml(msg.replyTo.text || '');
    q.textContent = rText ? `↩️ ${rFrom}: ${rText}` : `↩️ ${rFrom}`;
    row.appendChild(q);
  }

  const header = document.createElement('div');
  header.className = 'msg-header';

  const sender = document.createElement('span');
  sender.className = 'msg-sender';
  sender.style.color = msg.color || '#60a5fa';
  sender.innerHTML = `${msg.isAdmin ? '👑 ' : ''}${escapeHtml(msg.from || 'Gost')}`;
  if (msg.from && msg.from !== myNick) {
    sender.style.cursor = 'pointer';
    sender.onclick = () => ensurePvtTab(msg.from, true);
  }

  const time = document.createElement('span');
  time.className = 'msg-time';
  time.textContent = msg.time || '';

  header.append(sender, time);

  // Gumbi uz poruku: Reply (↩️), Edit (✏️ za svoje unutar 60s), Delete (🗑️ za Admina)
  const tools = document.createElement('span');
  tools.className = 'msg-tools';

  const replyBtn = document.createElement('button');
  replyBtn.type = 'button';
  replyBtn.className = 'msg-tool-btn';
  replyBtn.title = 'Odgovori na ovu poruku';
  replyBtn.textContent = '↩️';
  replyBtn.onclick = () => setReply(msg);
  tools.appendChild(replyBtn);

  if (msg.from === myNick && (!msg.type || msg.type === 'text') && msg.id) {
    const ageMs = Date.now() - (msg.ts || Date.now());
    if (ageMs < 65000) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'msg-tool-btn';
      editBtn.title = 'Uredi poruku';
      editBtn.textContent = '✏️';
      editBtn.onclick = () => editOwnMessage(msg);
      tools.appendChild(editBtn);
    }
  }

  if (isAdmin && msg.id) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'msg-tool-btn';
    delBtn.title = 'Obriši poruku';
    delBtn.textContent = '🗑️';
    delBtn.onclick = () => socket.emit('deleteMsg', { id: msg.id, room: roomKey === 'main' ? 'main' : roomKey.slice(4) });
    tools.appendChild(delBtn);
  }

  header.appendChild(tools);
  row.appendChild(header);

  const body = document.createElement('div');
  body.className = 'msg-body';

  if (msg.type === 'image' && msg.image) {
    const img = document.createElement('img');
    img.src = msg.image;
    img.className = 'chat-image';
    img.alt = 'Slika';
    img.onclick = () => window.open(msg.image, '_blank');
    body.appendChild(img);
  } else if (msg.type === 'voice' && msg.audio) {
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = msg.audio;
    audio.className = 'chat-audio';
    body.appendChild(audio);
  } else {
    body.innerHTML = formatMessageText(msg.text || '') + (msg.edited ? ' <span class="edited-tag">(uređeno)</span>' : '');
    const ytId = extractYouTubeId(msg.text || '');
    if (ytId) {
      const ytWrap = document.createElement('div');
      ytWrap.className = 'yt-embed';
      ytWrap.innerHTML = `<iframe src="https://www.youtube.com/embed/${ytId}" frameborder="0" allowfullscreen loading="lazy"></iframe>`;
      body.appendChild(ytWrap);
    }
  }

  row.appendChild(body);
  box.appendChild(row);
}

function scrollToBottom() {
  const box = $('messagesBox');
  if (box) box.scrollTop = box.scrollHeight;
}

// ==========================================
// 9. SLANJE SLIKA
// ==========================================
function triggerImageSelect() {
  const inp = $('imgFileInput');
  if (inp) inp.click();
}
window.triggerImageSelect = triggerImageSelect;

function handleImageUpload(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || !socket) return;

  if (!file.type.startsWith('image/')) {
    showToast('Odaberi ispravnu sliku.', 'error');
    return;
  }

  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 900;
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
      const dataUrl = canvas.toDataURL('image/jpeg', 0.78);

      const payload = {
        image: dataUrl,
        replyTo: replyContext ? { ...replyContext } : null
      };

      if (activeTab === 'main') {
        socket.emit('pubImage', payload);
      } else if (activeTab.startsWith('pvt:')) {
        socket.emit('pvtImage', { ...payload, to: activeTab.slice(4) });
      }
      cancelReply();
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

// ==========================================
// 10. UNIVERZALNE WAV GLASOVNE PORUKE (MOBITEL + PC)
// ==========================================
async function toggleVoiceRecord() {
  if (isRecording) {
    stopVoiceRecord(true);
  } else {
    await startVoiceRecord();
  }
}
window.toggleVoiceRecord = toggleVoiceRecord;

async function startVoiceRecord() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast('Preglednik ne podržava snimanje mikrofona.', 'error');
    return;
  }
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
      const input = e.inputBuffer.getChannelData(0);
      recChunks.push(new Float32Array(input));
    };

    source.connect(recProcessor);
    recProcessor.connect(recAudioCtx.destination);

    isRecording = true;
    recSeconds = 0;

    const btn = $('btnVoice');
    if (btn) {
      btn.classList.add('recording');
      btn.textContent = '⏹️ 0s';
    }

    recTimer = setInterval(() => {
      recSeconds++;
      if (btn) btn.textContent = `⏹️ ${recSeconds}s`;
      if (recSeconds >= 30) {
        stopVoiceRecord(true);
      }
    }, 1000);
  } catch (err) {
    showToast('Nema pristupa mikrofonu. Dozvoli mikrofon u pregledniku.', 'error');
  }
}

function stopVoiceRecord(sendAudio = true) {
  if (!isRecording) return;
  isRecording = false;
  clearInterval(recTimer);

  const btn = $('btnVoice');
  if (btn) {
    btn.classList.remove('recording');
    btn.textContent = '🎤';
  }

  const sampleRate = recAudioCtx ? recAudioCtx.sampleRate : 44100;

  try {
    if (recProcessor) recProcessor.disconnect();
    if (recStream) recStream.getTracks().forEach(t => t.stop());
    if (recAudioCtx) recAudioCtx.close();
  } catch (e) {}

  if (!sendAudio || recChunks.length === 0) return;

  const wavDataUrl = encodeChunksToWavDataUrl(recChunks, sampleRate, 16000);
  if (!wavDataUrl || !socket) return;

  const payload = {
    audio: wavDataUrl,
    replyTo: replyContext ? { ...replyContext } : null
  };

  if (activeTab === 'main') {
    socket.emit('pubVoice', payload);
  } else if (activeTab.startsWith('pvt:')) {
    socket.emit('pvtVoice', { ...payload, to: activeTab.slice(4) });
  }
  cancelReply();
}

function encodeChunksToWavDataUrl(chunks, inRate, outRate) {
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  if (totalLen === 0) return null;

  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  const ratio = inRate / outRate;
  const newLen = Math.round(merged.length / ratio);
  const resampled = new Float32Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const idx = Math.min(Math.floor(i * ratio), merged.length - 1);
    resampled[i] = merged[idx];
  }

  const buffer = new ArrayBuffer(44 + resampled.length * 2);
  const view = new DataView(buffer);

  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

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

  let pos = 44;
  for (let i = 0; i < resampled.length; i++) {
    const s = Math.max(-1, Math.min(1, resampled[i]));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return 'data:audio/wav;base64,' + btoa(binary);
}

// ==========================================
// 11. ADMIN PANEL
// ==========================================
function openAdminModal() {
  if (!isAdmin || !socket) return;
  const modal = $('adminModal');
  if (modal) modal.style.display = 'flex';
  socket.emit('getAdminData');
}
window.openAdminModal = openAdminModal;

function closeAdminModal() {
  const modal = $('adminModal');
  if (modal) modal.style.display = 'none';
}
window.closeAdminModal = closeAdminModal;

function renderAdminModalData(data) {
  const regList = $('adminRegList');
  const banList = $('adminBanList');

  if (regList && Array.isArray(data?.registered)) {
    regList.innerHTML = data.registered.length === 0
      ? '<div class="muted-text">Nema registriranih korisnika.</div>'
      : '';
    data.registered.forEach(nick => {
      const row = document.createElement('div');
      row.className = 'admin-list-row';
      row.innerHTML = `<span>${escapeHtml(nick)}</span><button type="button" class="btn-mod btn-ban">Obriši</button>`;
      row.querySelector('button').onclick = () => {
        if (confirm(`Obrisati registraciju za ${nick}?`)) {
          socket.emit('adminAction', { action: 'deleteReg', target: nick });
        }
      };
      regList.appendChild(row);
    });
  }

  if (banList && Array.isArray(data?.banned)) {
    banList.innerHTML = data.banned.length === 0
      ? '<div class="muted-text">Nema baniranih korisnika.</div>'
      : '';
    data.banned.forEach(item => {
      const label = typeof item === 'string' ? item : (item.nick || item.ip || 'Korisnik');
      const row = document.createElement('div');
      row.className = 'admin-list-row';
      row.innerHTML = `<span>${escapeHtml(label)}</span><button type="button" class="btn-mod btn-mute">Unban</button>`;
      row.querySelector('button').onclick = () => {
        socket.emit('adminAction', { action: 'unban', target: label });
      };
      banList.appendChild(row);
    });
  }
}

function changeAdminPassword() {
  if (!isAdmin || !socket) return;
  const inp = $('inpNewAdminPass');
  const newPass = (inp?.value || '').trim();
  if (!newPass || newPass.length < 4) {
    showToast('Nova lozinka mora imati najmanje 4 znaka.', 'error');
    return;
  }
  socket.emit('adminAction', { action: 'changeAdminPass', newPass });
  if (inp) inp.value = '';
}
window.changeAdminPassword = changeAdminPassword;

document.addEventListener('DOMContentLoaded', initLoginScreen);
