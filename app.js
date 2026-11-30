// Balkanci Chat v7.2 - Client Application (Full Unabridged Version)
(function () {
  'use strict';

  const COLORS = [
    '#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899',
    '#06b6d4', '#f97316', '#84cc16', '#14b8a6', '#6366f1', '#d946ef',
    '#f43f5e', '#0ea5e9', '#22c55e', '#eab308', '#a855f7', '#fb7185'
  ];

  const EMOJIS = [
    '😀','😂','🤣','😊','😍','🥰','😘','😎','🤩','🥳','😜','🤪',
    '🤔','🙄','😏','😴','😢','😭','😡','🤬','😱','🤯','🥺','😇',
    '👍','👎','👏','🙌','🤝','🙏','💪','✌️','🤞','🤟','🤘','👌',
    '❤️','🧡','💛','💚','💙','💜','🖤','💔','❣️','💕','💞','💓',
    '🔥','⭐','🌟','✨','💥','💯','🎉','🎊','🎵','🎶','🎤','🎧',
    '🍺','🍻','🍷','🥂','☕','🍕','🍔','🍟','🍰','🍫','🌹','🍀',
    '🇭🇷','🇧🇦','🇷🇸','🇸🇮','🇲🇪','🇲🇰','🇩🇪','🇦🇹','🇨🇭','🇺🇸','⚽','🏀'
  ];

  const STORAGE_KEY = 'balkanci_chat_v72_session';
  const BLOCKED_KEY = 'balkanci_chat_v72_blocked';
  const THEME_KEY = 'balkanci_chat_v72_theme';
  const SOUND_KEY = 'balkanci_chat_v72_sound';

  let socket = null;
  let loginMode = 'guest'; // 'guest' | 'login' | 'register'
  let selectedColor = COLORS[0];
  let currentUser = null; // { nick, color, status, role, isGuest }
  let activeRoom = 'main'; // 'main' or targetNick
  let rooms = {
    main: { title: 'Glavna soba', unread: 0, messages: [] }
  };
  let onlineUsers = [];
  let blockedUsers = new Set();
  let soundEnabled = true;
  let isLightTheme = false;
  let replyTarget = null; // { id, from, text }
  let currentPinnedNotice = '';
  let adminData = { users: [], bans: [], mods: [] };

  // Voice recording state
  let isRecording = false;
  let recStream = null;
  let recAudioCtx = null;
  let recProcessor = null;
  let recChunks = [];
  let recTimer = null;
  let recSeconds = 0;

  // Helpers
  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function extractNoticeText(val) {
    if (!val) return '';
    if (typeof val === 'string') {
      const t = val.trim();
      if (t === '[object Object]' || t === 'null' || t === 'undefined') return '';
      return t;
    }
    if (typeof val === 'object') {
      if (typeof val.text === 'string') return extractNoticeText(val.text);
      if (typeof val.notice === 'string') return extractNoticeText(val.notice);
      return '';
    }
    return '';
  }

  function loadLocalPrefs() {
    try {
      const savedBlocked = JSON.parse(localStorage.getItem(BLOCKED_KEY) || '[]');
      if (Array.isArray(savedBlocked)) {
        blockedUsers = new Set(savedBlocked.map(u => String(u).toLowerCase()));
      }
    } catch (e) {}

    try {
      const t = localStorage.getItem(THEME_KEY);
      if (t === 'light') {
        isLightTheme = true;
        document.body.classList.add('light-theme');
      }
    } catch (e) {}

    try {
      const s = localStorage.getItem(SOUND_KEY);
      if (s === 'off') soundEnabled = false;
    } catch (e) {}
  }

  function saveBlockedUsers() {
    try {
      localStorage.setItem(BLOCKED_KEY, JSON.stringify(Array.from(blockedUsers)));
    } catch (e) {}
  }

  function playBeep(freq, duration) {
    if (!soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq || 620;
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + (duration || 0.14));
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (duration || 0.14));
    } catch (e) {}
  }

  function showToast(msg, isError) {
    let toast = $('chatToast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'chatToast';
      toast.className = 'chat-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.className = 'chat-toast show' + (isError ? ' error' : '');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      toast.classList.remove('show');
    }, 3200);
  }

  // Color Grids (Login + Header Color Picker)
  function renderColorSwatches(containerId, activeColor, onSelect) {
    const container = $(containerId);
    if (!container) return;
    container.innerHTML = '';
    COLORS.forEach(hex => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch' + (hex.toLowerCase() === activeColor.toLowerCase() ? ' active' : '');
      btn.style.backgroundColor = hex;
      btn.title = hex;
      btn.onclick = () => {
        onSelect(hex);
      };
      container.appendChild(btn);
    });
  }

  function initLoginScreen() {
    renderColorSwatches('loginColorGrid', selectedColor, (hex) => {
      selectedColor = hex;
      renderColorSwatches('loginColorGrid', selectedColor, arguments.callee);
      const nickInput = $('loginNick');
      if (nickInput) nickInput.style.color = selectedColor;
    });

    const tabBtns = document.querySelectorAll('.auth-tab');
    tabBtns.forEach(btn => {
      btn.onclick = () => {
        const mode = btn.getAttribute('data-mode') || 'guest';
        setLoginMode(mode);
      };
    });

    const nickInput = $('loginNick');
    if (nickInput) {
      nickInput.addEventListener('input', () => {
        const val = nickInput.value.trim().toLowerCase();
        if (val === 'admin' && loginMode === 'guest') {
          setLoginMode('login');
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

    const pass2Input = $('loginPass2');
    if (pass2Input) {
      pass2Input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') handleJoinSubmit();
      });
    }

    const joinBtn = $('btnJoinChat');
    if (joinBtn) {
      joinBtn.onclick = handleJoinSubmit;
    }

    setLoginMode('guest');
  }

  function setLoginMode(mode) {
    loginMode = mode;
    document.querySelectorAll('.auth-tab').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-mode') === mode);
    });

    const passGroup = $('loginPassGroup');
    const pass2Group = $('loginPass2Group');
    const colorGroup = $('loginColorGroup');
    const hint = $('loginHint');

    if (mode === 'guest') {
      if (passGroup) passGroup.style.display = 'none';
      if (pass2Group) pass2Group.style.display = 'none';
      if (colorGroup) colorGroup.style.display = 'block';
      if (hint) hint.textContent = 'Brzi ulaz bez lozinke. Odaberi nadimak i boju.';
    } else if (mode === 'login') {
      if (passGroup) passGroup.style.display = 'block';
      if (pass2Group) pass2Group.style.display = 'none';
      if (colorGroup) colorGroup.style.display = 'block';
      if (hint) hint.textContent = 'Prijava za registrirane članove i Admina.';
    } else if (mode === 'register') {
      if (passGroup) passGroup.style.display = 'block';
      if (pass2Group) pass2Group.style.display = 'block';
      if (colorGroup) colorGroup.style.display = 'block';
      if (hint) hint.textContent = 'Registriraj nadimak s lozinkom da ga nitko drugi ne može koristiti.';
    }
  }

  function setLoginError(msg) {
    const err = $('loginError');
    if (!err) return;
    if (!msg) {
      err.style.display = 'none';
      err.textContent = '';
    } else {
      err.style.display = 'block';
      err.textContent = msg;
    }
  }

  function handleJoinSubmit() {
    setLoginError('');
    const nickEl = $('loginNick');
    const passEl = $('loginPass');
    const pass2El = $('loginPass2');

    const nick = nickEl ? nickEl.value.trim() : '';
    const password = passEl ? passEl.value : '';
    const password2 = pass2El ? pass2El.value : '';

    if (!nick || nick.length < 2 || nick.length > 20) {
      setLoginError('Nadimak mora imati između 2 i 20 znakova.');
      return;
    }

    if (loginMode === 'login' && !password) {
      setLoginError('Unesi lozinku za prijavu.');
      return;
    }

    if (loginMode === 'register') {
      if (!password || password.length < 4) {
        setLoginError('Lozinka mora imati najmanje 4 znaka.');
        return;
      }
      if (password !== password2) {
        setLoginError('Lozinke se ne podudaraju.');
        return;
      }
    }

    if (!socket || !socket.connected) {
      setLoginError('Povezivanje s poslužiteljem... Pokušaj ponovno za sekundu.');
      return;
    }

    socket.emit('join', {
      mode: loginMode,
      nick,
      password,
      color: selectedColor
    });
  }

  // Socket Setup
  function initSocket() {
    socket = io({
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000
    });

    socket.on('connect', () => {
      // Try auto-resume if session exists
      try {
        const raw = sessionStorage.getItem(STORAGE_KEY) || localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const saved = JSON.parse(raw);
          if (saved && saved.nick) {
            socket.emit('resume', {
              nick: saved.nick,
              token: saved.token || '',
              color: saved.color || selectedColor,
              status: saved.status || ''
            });
          }
        }
      } catch (e) {}
    });

    socket.on('joinError', (msg) => {
      setLoginError(msg || 'Greška pri ulasku u chat.');
      // Clear stale saved session if login rejected
      try {
        sessionStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(STORAGE_KEY);
      } catch (e) {}
    });

    socket.on('joined', (data) => {
      currentUser = {
        nick: data.nick,
        color: data.color || selectedColor,
        status: data.status || '',
        role: data.role || 'user', // 'admin' | 'mod' | 'user'
        isGuest: !!data.isGuest
      };
      selectedColor = currentUser.color;

      try {
        const sessionObj = {
          nick: currentUser.nick,
          token: data.token || '',
          color: currentUser.color,
          status: currentUser.status
        };
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(sessionObj));
        if (!currentUser.isGuest) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(sessionObj));
        }
      } catch (e) {}

      const loginOverlay = $('loginOverlay');
      const chatApp = $('chatApp');
      if (loginOverlay) loginOverlay.style.display = 'none';
      if (chatApp) chatApp.style.display = 'flex';

      updateRoleUI();
      applyPinnedNotice(data.pinnedNotice || '');

      if (Array.isArray(data.history)) {
        rooms.main.messages = data.history;
      }
      renderRoomTabs();
      renderActiveRoomMessages();
      updateInputPlaceholder();
    });

    socket.on('roleUpdated', (data) => {
      if (!currentUser) return;
      if (data && data.role) {
        currentUser.role = data.role;
        updateRoleUI();
        renderActiveRoomMessages();
        renderUsers();
        if (data.role === 'mod') {
          showToast('Imenovan si Moderatorom 🛡️!');
        } else if (data.role === 'user') {
          showToast('Uloga Moderatora ti je uklonjena.');
        }
      }
    });

    socket.on('users', (list) => {
      onlineUsers = Array.isArray(list) ? list : [];
      renderUsers();
    });

    socket.on('pinnedNotice', (notice) => {
      applyPinnedNotice(notice);
    });

    socket.on('pubMsg', (msg) => {
      if (!msg) return;
      addMessageToRoom('main', msg);
      if (msg.from !== (currentUser && currentUser.nick) && !isBlocked(msg.from)) {
        playBeep(560, 0.1);
      }
    });

    socket.on('pvtMsg', (msg) => {
      if (!msg || !currentUser) return;
      const partner = msg.from === currentUser.nick ? msg.to : msg.from;
      if (!partner) return;
      if (msg.from !== currentUser.nick && isBlocked(msg.from)) return;

      ensurePvtRoom(partner);
      addMessageToRoom(partner, msg);

      if (msg.from !== currentUser.nick) {
        playBeep(760, 0.16);
      }
    });

    socket.on('pvtHistory', (data) => {
      if (!data || !data.partner) return;
      ensurePvtRoom(data.partner);
      rooms[data.partner].messages = Array.isArray(data.messages) ? data.messages : [];
      if (activeRoom === data.partner) {
        renderActiveRoomMessages();
      }
    });

    socket.on('msgEdited', (data) => {
      if (!data || !data.id) return;
      const roomKey = data.room === 'main' ? 'main' : data.room;
      if (rooms[roomKey] && Array.isArray(rooms[roomKey].messages)) {
        const target = rooms[roomKey].messages.find(m => m.id === data.id);
        if (target) {
          target.text = data.text;
          target.rawText = data.rawText || data.text;
          target.edited = true;
          if (activeRoom === roomKey) renderActiveRoomMessages();
        }
      }
    });

    socket.on('msgDeleted', (data) => {
      if (!data || !data.id) return;
      Object.keys(rooms).forEach(rk => {
        rooms[rk].messages = rooms[rk].messages.filter(m => m.id !== data.id);
      });
      renderActiveRoomMessages();
    });

    socket.on('roomCleared', () => {
      rooms.main.messages = [];
      if (activeRoom === 'main') {
        renderActiveRoomMessages();
      }
      showToast('Admin je očistio glavnu sobu.');
    });

    socket.on('sysMsg', (text) => {
      if (!text) return;
      addMessageToRoom('main', {
        id: 'sys_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        type: 'system',
        text: String(text),
        time: formatNowTime()
      });
    });

    socket.on('errorMsg', (text) => {
      if (text) showToast(String(text), true);
    });

    socket.on('kicked', (reason) => {
      alert(reason || 'Isključen si iz sobe.');
      performLogout(true);
    });

    socket.on('adminData', (data) => {
      adminData = data || { users: [], bans: [], mods: [] };
      renderAdminPanelLists();
    });
  }

  function formatNowTime() {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function isAdmin() {
    return currentUser && currentUser.role === 'admin';
  }

  function isMod() {
    return currentUser && currentUser.role === 'mod';
  }

  function isStaff() {
    return isAdmin() || isMod();
  }

  function isBlocked(nick) {
    if (!nick) return false;
    return blockedUsers.has(String(nick).toLowerCase());
  }

  function updateRoleUI() {
    document.querySelectorAll('.admin-only').forEach(el => {
      el.style.display = isAdmin() ? '' : 'none';
    });
    document.querySelectorAll('.mod-only').forEach(el => {
      el.style.display = isStaff() ? '' : 'none';
    });
  }

  // Pinned Notice Handling (Strictly hidden when empty)
  function applyPinnedNotice(rawNotice) {
    const clean = extractNoticeText(rawNotice);
    currentPinnedNotice = clean;

    const bar = $('pinnedNoticeBar');
    const txt = $('pinnedNoticeText');
    const inp = $('inpPinNotice');

    if (inp && document.activeElement !== inp) {
      inp.value = clean;
    }

    if (!bar || !txt) return;

    if (!clean) {
      txt.textContent = '';
      bar.style.display = 'none';
    } else {
      txt.textContent = clean;
      bar.style.display = 'flex';
    }
  }

  window.openPinModal = function () {
    if (!isStaff()) return;
    const modal = $('pinModal');
    const inp = $('inpPinNotice');
    if (inp) inp.value = currentPinnedNotice || '';
    if (modal) {
      modal.style.display = 'flex';
      if (inp) setTimeout(() => inp.focus(), 50);
    }
  };

  window.closePinModal = function () {
    const modal = $('pinModal');
    if (modal) modal.style.display = 'none';
  };

  window.savePinnedNotice = function () {
    if (!isStaff() || !socket) return;
    const inp = $('inpPinNotice');
    const text = inp ? inp.value.trim() : '';
    socket.emit('setPinnedNotice', { text });
    applyPinnedNotice(text);
    window.closePinModal();
  };

  window.clearPinnedNotice = function () {
    if (!isStaff() || !socket) return;
    const inp = $('inpPinNotice');
    if (inp) inp.value = '';
    socket.emit('setPinnedNotice', { text: '' });
    applyPinnedNotice('');
    window.closePinModal();
  };

  // Rooms & Tabs
  function ensurePvtRoom(partnerNick) {
    if (!rooms[partnerNick]) {
      rooms[partnerNick] = {
        title: partnerNick,
        unread: 0,
        messages: []
      };
      renderRoomTabs();
    }
  }

  window.switchRoom = function (roomKey) {
    if (!rooms[roomKey]) return;
    activeRoom = roomKey;
    rooms[roomKey].unread = 0;
    cancelReply();
    renderRoomTabs();
    renderActiveRoomMessages();
    updateInputPlaceholder();

    // Scroll active tab into view on mobile
    const activeTab = document.querySelector('.room-tab.active');
    if (activeTab && activeTab.scrollIntoView) {
      activeTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  };

  window.closePvtRoom = function (e, roomKey) {
    if (e) e.stopPropagation();
    if (roomKey === 'main') return;
    delete rooms[roomKey];
    if (activeRoom === roomKey) {
      activeRoom = 'main';
      cancelReply();
    }
    renderRoomTabs();
    renderActiveRoomMessages();
    updateInputPlaceholder();
  };

  function renderRoomTabs() {
    const bar = $('roomTabsBar');
    if (!bar) return;
    bar.innerHTML = '';

    Object.keys(rooms).forEach(key => {
      const r = rooms[key];
      const tab = document.createElement('div');
      tab.className = 'room-tab' + (activeRoom === key ? ' active' : '');
      tab.onclick = () => window.switchRoom(key);

      const label = document.createElement('span');
      label.textContent = key === 'main' ? 'Glavna soba' : '💬 ' + r.title;
      tab.appendChild(label);

      if (r.unread > 0 && activeRoom !== key) {
        const badge = document.createElement('span');
        badge.className = 'unread-badge';
        badge.textContent = r.unread > 99 ? '99+' : String(r.unread);
        tab.appendChild(badge);
      }

      if (key !== 'main') {
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'tab-close-btn';
        closeBtn.textContent = '✕';
        closeBtn.title = 'Zatvori razgovor';
        closeBtn.onclick = (e) => window.closePvtRoom(e, key);
        tab.appendChild(closeBtn);
      }

      bar.appendChild(tab);
    });
  }

  function addMessageToRoom(roomKey, msg) {
    if (!rooms[roomKey]) ensurePvtRoom(roomKey);
    const list = rooms[roomKey].messages;
    // Prevent duplicate message IDs
    if (msg.id && list.some(m => m.id === msg.id)) return;
    list.push(msg);
    if (list.length > 150) list.shift();

    if (activeRoom === roomKey) {
      appendMessageElement(msg);
      scrollToBottom();
    } else {
      rooms[roomKey].unread = (rooms[roomKey].unread || 0) + 1;
      renderRoomTabs();
    }
  }

  function scrollToBottom() {
    const box = $('messagesContainer');
    if (box) {
      box.scrollTop = box.scrollHeight;
    }
  }

  function renderActiveRoomMessages() {
    const box = $('messagesContainer');
    if (!box) return;
    box.innerHTML = '';
    const msgs = (rooms[activeRoom] && rooms[activeRoom].messages) || [];
    msgs.forEach(m => {
      if (m.from && isBlocked(m.from) && m.from !== (currentUser && currentUser.nick)) return;
      appendMessageElement(m);
    });
    scrollToBottom();
  }

  function getRoleBadgeHtml(role) {
    if (role === 'admin') return '<span class="role-badge admin" title="Administrator">👑</span> ';
    if (role === 'mod') return '<span class="role-badge mod" title="Moderator">🛡️</span> ';
    return '';
  }

  function formatMessageText(rawText) {
    let safe = escapeHtml(rawText || '');
    // Convert URLs to clickable links opening in new tab
    safe = safe.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer" class="chat-link">' + url + '</a>';
    });
    return safe;
  }

  function extractYouTubeId(text) {
    if (!text) return null;
    const reg = /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/;
    const match = String(text).match(reg);
    return match ? match[1] : null;
  }

  function appendMessageElement(msg) {
    const box = $('messagesContainer');
    if (!box) return;

    if (msg.type === 'system') {
      const sys = document.createElement('div');
      sys.className = 'sys-message';
      sys.textContent = msg.text;
      box.appendChild(sys);
      return;
    }

    const isOwn = currentUser && msg.from === currentUser.nick;
    const row = document.createElement('div');
    row.className = 'msg-row' + (isOwn ? ' own-msg' : '');
    row.setAttribute('data-msg-id', msg.id || '');

    // Reply quote block if present
    if (msg.replyTo && msg.replyTo.from) {
      const q = document.createElement('div');
      q.className = 'reply-quote';
      const qText = msg.replyTo.text ? ': ' + msg.replyTo.text : '';
      q.textContent = '↩️ ' + msg.replyTo.from + qText;
      row.appendChild(q);
    }

    // Header line (Badge + Nick + Time + Action buttons)
    const header = document.createElement('div');
    header.className = 'msg-header';

    const authorSpan = document.createElement('span');
    authorSpan.className = 'msg-author';
    authorSpan.style.color = msg.color || '#3b82f6';
    authorSpan.innerHTML = getRoleBadgeHtml(msg.role) + escapeHtml(msg.from || 'Korisnik');
    if (!isOwn && msg.from) {
      authorSpan.style.cursor = 'pointer';
      authorSpan.title = 'Klikni za PVT ili @spominjanje';
      authorSpan.onclick = () => insertMention(msg.from);
    }
    header.appendChild(authorSpan);

    const timeSpan = document.createElement('span');
    timeSpan.className = 'msg-time';
    timeSpan.textContent = msg.time || '';
    header.appendChild(timeSpan);

    // Reply button
    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'msg-action-btn';
    replyBtn.textContent = '↩️';
    replyBtn.title = 'Odgovori na poruku';
    replyBtn.onclick = () => {
      let preview = msg.rawText || msg.text || '';
      if (msg.type === 'image') preview = '📷 Slika';
      if (msg.type === 'voice') preview = '🎤 Glasovna poruka';
      setReply(msg.id, msg.from, preview);
    };
    header.appendChild(replyBtn);

    // Edit button (own text message within 60s)
    if (isOwn && (!msg.type || msg.type === 'text') && msg.ts && (Date.now() - msg.ts < 60000)) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'msg-action-btn';
      editBtn.textContent = '✏️';
      editBtn.title = 'Uredi poruku';
      editBtn.onclick = () => editOwnMessage(msg);
      header.appendChild(editBtn);
    }

    // Delete button (Own message, Admin for all, Mod only for non-admin/non-mod)
    const canDelete = isOwn || isAdmin() || (isMod() && msg.role !== 'admin' && msg.role !== 'mod');
    if (canDelete && msg.id) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'msg-action-btn del';
      delBtn.textContent = '🗑️';
      delBtn.title = 'Obriši poruku';
      delBtn.onclick = () => {
        if (socket) socket.emit('deleteMsg', { id: msg.id, room: activeRoom });
      };
      header.appendChild(delBtn);
    }

    row.appendChild(header);

    // Body content
    const body = document.createElement('div');
    body.className = 'msg-body';

    if (msg.type === 'image' && msg.image) {
      const img = document.createElement('img');
      img.src = msg.image;
      img.alt = 'Poslana slika';
      img.className = 'chat-image';
      img.onclick = () => window.open(msg.image, '_blank');
      body.appendChild(img);
    } else if (msg.type === 'voice' && msg.audio) {
      const wrap = document.createElement('div');
      wrap.className = 'voice-msg-wrap';
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = msg.audio;
      wrap.appendChild(audio);
      body.appendChild(wrap);
    } else {
      const textDiv = document.createElement('div');
      textDiv.className = 'msg-text';
      textDiv.innerHTML = formatMessageText(msg.text || '');
      if (msg.edited) {
        const ed = document.createElement('span');
        ed.className = 'edited-tag';
        ed.textContent = ' (uređeno)';
        textDiv.appendChild(ed);
      }
      body.appendChild(textDiv);

      // YouTube mini player
      const ytId = extractYouTubeId(msg.text || '');
      if (ytId) {
        const ytWrap = document.createElement('div');
        ytWrap.className = 'yt-embed-wrap';
        const iframe = document.createElement('iframe');
        iframe.src = 'https://www.youtube.com/embed/' + ytId;
        iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture';
        iframe.allowFullscreen = true;
        ytWrap.appendChild(iframe);
        body.appendChild(ytWrap);
      }
    }

    row.appendChild(body);
    box.appendChild(row);
  }

  // Reply System
  function setReply(id, from, text) {
    const cleanText = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    replyTarget = { id, from, text: cleanText };

    const bar = $('replyBar');
    const lbl = $('replyBarText');
    if (bar && lbl) {
      lbl.textContent = '↩️ Odgovaraš prema ' + from + (cleanText ? ': „' + cleanText + '”' : '');
      bar.style.display = 'flex';
    }
    updateInputPlaceholder();
    const inp = $('msgInput');
    if (inp) inp.focus();
  }

  window.cancelReply = function () {
    replyTarget = null;
    const bar = $('replyBar');
    if (bar) bar.style.display = 'none';
    updateInputPlaceholder();
  };

  function updateInputPlaceholder() {
    const inp = $('msgInput');
    if (!inp) return;
    if (replyTarget && replyTarget.from) {
      inp.placeholder = 'Odgovor prema ' + replyTarget.from + ': napiši poruku...';
    } else if (activeRoom === 'main') {
      inp.placeholder = 'Napiši poruku u Glavnu sobu, @ime ili zalijepi link...';
    } else {
      inp.placeholder = 'Privatna poruka za ' + activeRoom + '...';
    }
  }

  function insertMention(nick) {
    const inp = $('msgInput');
    if (!inp) return;
    const prefix = inp.value && !inp.value.endsWith(' ') ? inp.value + ' ' : inp.value;
    inp.value = prefix + '@' + nick + ' ';
    inp.focus();
  }

  function editOwnMessage(msg) {
    const updated = prompt('Uredi svoju poruku:', msg.rawText || msg.text || '');
    if (updated === null) return;
    const trimmed = updated.trim();
    if (!trimmed) return;
    if (socket) {
      socket.emit('editMsg', {
        id: msg.id,
        room: activeRoom,
        text: trimmed
      });
    }
  }

  // Sending Messages
  window.sendMessage = function () {
    const inp = $('msgInput');
    if (!inp || !socket) return;
    const text = inp.value.trim();
    if (!text) return;

    const payload = {
      text,
      replyTo: replyTarget ? { id: replyTarget.id, from: replyTarget.from, text: replyTarget.text } : null
    };

    if (activeRoom === 'main') {
      socket.emit('pubMsg', payload);
    } else {
      payload.to = activeRoom;
      socket.emit('pvtMsg', payload);
    }

    inp.value = '';
    window.cancelReply();
  };

  // Online Users Sidebar & Moderation
  function renderUsers() {
    const listEl = $('usersList');
    const countEl = $('onlineCount');
    if (countEl) countEl.textContent = String(onlineUsers.length);
    if (!listEl) return;

    listEl.innerHTML = '';

    // Sort: Admin first, then Mods, then regular users alphabetically
    const sorted = [...onlineUsers].sort((a, b) => {
      const rank = (u) => (u.role === 'admin' ? 0 : u.role === 'mod' ? 1 : 2);
      const rDiff = rank(a) - rank(b);
      if (rDiff !== 0) return rDiff;
      return String(a.nick || '').localeCompare(String(b.nick || ''), 'hr');
    });

    sorted.forEach(u => {
      const isSelf = currentUser && u.nick === currentUser.nick;
      const item = document.createElement('div');
      item.className = 'user-item' + (isSelf ? ' self-user' : '');

      const topRow = document.createElement('div');
      topRow.className = 'user-top-row';

      const nameWrap = document.createElement('div');
      nameWrap.className = 'user-name-wrap';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'user-nick';
      nameSpan.style.color = u.color || '#3b82f6';
      nameSpan.innerHTML = getRoleBadgeHtml(u.role) + escapeHtml(u.nick) + (isSelf ? ' (ti)' : '');
      if (!isSelf) {
        nameSpan.style.cursor = 'pointer';
        nameSpan.title = 'Otvori privatni razgovor (PVT)';
        nameSpan.onclick = () => openPrivateChat(u.nick);
      }
      nameWrap.appendChild(nameSpan);

      if (u.status) {
        const st = document.createElement('div');
        st.className = 'user-status-sub';
        st.textContent = u.status;
        nameWrap.appendChild(st);
      }

      topRow.appendChild(nameWrap);

      // Action buttons for other users
      if (!isSelf) {
        const actions = document.createElement('div');
        actions.className = 'user-actions-row';

        // PVT button
        const pvtBtn = document.createElement('button');
        pvtBtn.type = 'button';
        pvtBtn.className = 'u-btn pvt';
        pvtBtn.textContent = '💬';
        pvtBtn.title = 'Privatna poruka (PVT)';
        pvtBtn.onclick = () => openPrivateChat(u.nick);
        actions.appendChild(pvtBtn);

        // Block / Unblock button
        const blkBtn = document.createElement('button');
        blkBtn.type = 'button';
        blkBtn.className = 'u-btn block' + (isBlocked(u.nick) ? ' blocked' : '');
        blkBtn.textContent = isBlocked(u.nick) ? '✅' : '🚫';
        blkBtn.title = isBlocked(u.nick) ? 'Odblokiraj korisnika' : 'Blokiraj korisnika';
        blkBtn.onclick = () => toggleBlockUser(u.nick);
        actions.appendChild(blkBtn);

        // Admin controls (can manage everyone except self)
        if (isAdmin()) {
          const modBtn = document.createElement('button');
          modBtn.type = 'button';
          modBtn.className = 'u-btn mod' + (u.role === 'mod' ? ' active' : '');
          modBtn.textContent = u.role === 'mod' ? '-Mod' : '+Mod';
          modBtn.title = u.role === 'mod' ? 'Ukloni Moderatora' : 'Imenuj Moderatorom 🛡️';
          modBtn.onclick = () => {
            if (socket) socket.emit('toggleMod', { nick: u.nick });
          };
          actions.appendChild(modBtn);

          const muteBtn = document.createElement('button');
          muteBtn.type = 'button';
          muteBtn.className = 'u-btn mute' + (u.muted ? ' active' : '');
          muteBtn.textContent = u.muted ? 'Unmute' : 'Mute';
          muteBtn.onclick = () => {
            if (socket) socket.emit('adminAction', { action: 'mute', target: u.nick });
          };
          actions.appendChild(muteBtn);

          const kickBtn = document.createElement('button');
          kickBtn.type = 'button';
          kickBtn.className = 'u-btn kick';
          kickBtn.textContent = 'Kick';
          kickBtn.onclick = () => {
            if (socket) socket.emit('adminAction', { action: 'kick', target: u.nick });
          };
          actions.appendChild(kickBtn);

          const banBtn = document.createElement('button');
          banBtn.type = 'button';
          banBtn.className = 'u-btn ban';
          banBtn.textContent = 'Ban';
          banBtn.onclick = () => {
            if (confirm('Trajno zabraniti korisnika ' + u.nick + '?')) {
              if (socket) socket.emit('adminAction', { action: 'ban', target: u.nick });
            }
          };
          actions.appendChild(banBtn);
        } else if (isMod() && u.role !== 'admin' && u.role !== 'mod') {
          // Moderator controls: ONLY Mute and Kick on regular users (cannot touch Admin or other Mods, cannot Ban)
          const muteBtn = document.createElement('button');
          muteBtn.type = 'button';
          muteBtn.className = 'u-btn mute' + (u.muted ? ' active' : '');
          muteBtn.textContent = u.muted ? 'Unmute' : 'Mute';
          muteBtn.onclick = () => {
            if (socket) socket.emit('modAction', { action: 'mute', target: u.nick });
          };
          actions.appendChild(muteBtn);

          const kickBtn = document.createElement('button');
          kickBtn.type = 'button';
          kickBtn.className = 'u-btn kick';
          kickBtn.textContent = 'Kick';
          kickBtn.onclick = () => {
            if (socket) socket.emit('modAction', { action: 'kick', target: u.nick });
          };
          actions.appendChild(kickBtn);
        }

        topRow.appendChild(actions);
      }

      item.appendChild(topRow);
      listEl.appendChild(item);
    });
  }

  function openPrivateChat(partnerNick) {
    if (!partnerNick || (currentUser && partnerNick === currentUser.nick)) return;
    if (isBlocked(partnerNick)) {
      showToast('Korisnik je blokiran. Prvo ga odblokiraj (✅).', true);
      return;
    }
    ensurePvtRoom(partnerNick);
    window.switchRoom(partnerNick);
    if (socket) {
      socket.emit('getPvtHistory', { partner: partnerNick });
    }
    // Close mobile user drawer if open
    const sidebar = $('usersSidebar');
    if (sidebar) sidebar.classList.remove('open');
  }

  function toggleBlockUser(nick) {
    const key = String(nick).toLowerCase();
    if (blockedUsers.has(key)) {
      blockedUsers.delete(key);
      showToast('Korisnik ' + nick + ' je odblokiran.');
    } else {
      blockedUsers.add(key);
      showToast('Korisnik ' + nick + ' je blokiran.');
    }
    saveBlockedUsers();
    renderUsers();
    renderActiveRoomMessages();
  }

  // Image Upload
  function initImageUpload() {
    const btn = $('btnImage');
    const inp = $('imageInput');
    if (!btn || !inp) return;

    btn.onclick = () => inp.click();
    inp.onchange = () => {
      const file = inp.files && inp.files[0];
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        showToast('Odaberi ispravnu slikovnu datoteku.', true);
        inp.value = '';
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

          if (socket) {
            if (activeRoom === 'main') {
              socket.emit('pubImage', { image: dataUrl });
            } else {
              socket.emit('pvtImage', { to: activeRoom, image: dataUrl });
            }
          }
          inp.value = '';
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    };
  }

  // Universal WAV Voice Recording (16kHz Mono 16-bit PCM - works on Mobile & PC)
  function initVoiceRecording() {
    const btn = $('btnVoice');
    if (!btn) return;
    btn.onclick = toggleVoiceRecord;
  }

  async function toggleVoiceRecord() {
    if (isRecording) {
      stopAndSendVoice();
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Tvoj preglednik ne podržava snimanje mikrofona.', true);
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
        const inputData = e.inputBuffer.getChannelData(0);
        recChunks.push(new Float32Array(inputData));
      };

      source.connect(recProcessor);
      recProcessor.connect(recAudioCtx.destination);

      isRecording = true;
      recSeconds = 0;
      updateVoiceBtnUI();

      recTimer = setInterval(() => {
        recSeconds++;
        updateVoiceBtnUI();
        if (recSeconds >= 12) {
          stopAndSendVoice();
        }
      }, 1000);
    } catch (err) {
      showToast('Pristup mikrofonu nije dopušten.', true);
      cleanupVoiceResources();
    }
  }

  function updateVoiceBtnUI() {
    const btn = $('btnVoice');
    if (!btn) return;
    if (isRecording) {
      btn.classList.add('recording');
      btn.textContent = '⏹️ ' + recSeconds + 's';
    } else {
      btn.classList.remove('recording');
      btn.textContent = '🎤';
    }
  }

  function cleanupVoiceResources() {
    isRecording = false;
    clearInterval(recTimer);
    recTimer = null;
    if (recProcessor) {
      try { recProcessor.disconnect(); } catch (e) {}
      recProcessor = null;
    }
    const sampleRate = recAudioCtx ? recAudioCtx.sampleRate : 44100;
    if (recAudioCtx) {
      try { recAudioCtx.close(); } catch (e) {}
      recAudioCtx = null;
    }
    if (recStream) {
      recStream.getTracks().forEach(t => t.stop());
      recStream = null;
    }
    updateVoiceBtnUI();
    return sampleRate;
  }

  function stopAndSendVoice() {
    const chunksCopy = recChunks.slice();
    recChunks = [];
    const origSampleRate = cleanupVoiceResources();

    if (!chunksCopy.length || !socket) return;

    // Flatten Float32 arrays
    let totalLen = 0;
    chunksCopy.forEach(c => { totalLen += c.length; });
    if (totalLen < origSampleRate * 0.35) {
      showToast('Glasovna poruka je prekratka.', true);
      return;
    }

    const merged = new Float32Array(totalLen);
    let offset = 0;
    chunksCopy.forEach(c => {
      merged.set(c, offset);
      offset += c.length;
    });

    // Downsample to 16000 Hz mono WAV
    const targetRate = 16000;
    const downsampled = downsampleBuffer(merged, origSampleRate, targetRate);
    const wavDataUrl = encodeWavDataUrl(downsampled, targetRate);

    if (activeRoom === 'main') {
      socket.emit('pubVoice', { audio: wavDataUrl });
    } else {
      socket.emit('pvtVoice', { to: activeRoom, audio: wavDataUrl });
    }
  }

  function downsampleBuffer(buffer, sampleRate, outRate) {
    if (outRate === sampleRate) return buffer;
    const ratio = sampleRate / outRate;
    const newLen = Math.round(buffer.length / ratio);
    const result = new Float32Array(newLen);
    let offsetResult = 0;
    let offsetBuffer = 0;
    while (offsetResult < result.length) {
      const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
      let accum = 0;
      let count = 0;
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

  function encodeWavDataUrl(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);

    function writeString(offset, str) {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, samples.length * 2, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i++, offset += 2) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }

    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return 'data:audio/wav;base64,' + btoa(binary);
  }

  // Emoji Picker
  function initEmojiBar() {
    const quickBar = $('emojiQuickBar');
    const drawer = $('emojiDrawer');
    if (quickBar) {
      quickBar.innerHTML = '';
      EMOJIS.slice(0, 22).forEach(em => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'emoji-btn';
        b.textContent = em;
        b.onclick = () => insertEmoji(em);
        quickBar.appendChild(b);
      });

      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'emoji-more-btn';
      moreBtn.textContent = '😀 Više';
      moreBtn.onclick = () => {
        if (drawer) {
          drawer.style.display = drawer.style.display === 'grid' ? 'none' : 'grid';
        }
      };
      quickBar.appendChild(moreBtn);
    }

    if (drawer) {
      drawer.innerHTML = '';
      EMOJIS.forEach(em => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'emoji-btn';
        b.textContent = em;
        b.onclick = () => {
          insertEmoji(em);
          drawer.style.display = 'none';
        };
        drawer.appendChild(b);
      });
    }
  }

  function insertEmoji(em) {
    const inp = $('msgInput');
    if (!inp) return;
    inp.value += em;
    inp.focus();
  }

  // Header Controls (Status, Color, Theme, Sound, Admin Panel, Clear Room, Logout)
  function initHeaderControls() {
    // Status modal
    const btnStatus = $('btnStatus');
    if (btnStatus) {
      btnStatus.onclick = () => {
        const modal = $('statusModal');
        const inp = $('inpUserStatus');
        if (inp && currentUser) inp.value = currentUser.status || '';
        if (modal) modal.style.display = 'flex';
      };
    }

    // Header Color modal
    const btnColor = $('btnColor');
    if (btnColor) {
      btnColor.onclick = () => {
        const modal = $('colorModal');
        renderColorSwatches('headerColorGrid', selectedColor, (hex) => {
          selectedColor = hex;
          if (currentUser) currentUser.color = hex;
          if (socket) socket.emit('changeColor', { color: hex });
          if (modal) modal.style.display = 'none';
        });
        if (modal) modal.style.display = 'flex';
      };
    }

    // Theme toggle
    const btnTheme = $('btnTheme');
    if (btnTheme) {
      btnTheme.textContent = isLightTheme ? '🌙' : '☀️';
      btnTheme.onclick = () => {
        isLightTheme = !isLightTheme;
        document.body.classList.toggle('light-theme', isLightTheme);
        btnTheme.textContent = isLightTheme ? '🌙' : '☀️';
        try { localStorage.setItem(THEME_KEY, isLightTheme ? 'light' : 'dark'); } catch (e) {}
      };
    }

    // Sound toggle
    const btnSound = $('btnSound');
    if (btnSound) {
      btnSound.textContent = soundEnabled ? '🔔' : '🔕';
      btnSound.onclick = () => {
        soundEnabled = !soundEnabled;
        btnSound.textContent = soundEnabled ? '🔔' : '🔕';
        try { localStorage.setItem(SOUND_KEY, soundEnabled ? 'on' : 'off'); } catch (e) {}
      };
    }

    // Pinned notice button
    const btnPin = $('btnPinNotice');
    if (btnPin) {
      btnPin.onclick = window.openPinModal;
    }

    // Clear room (Admin)
    const btnClear = $('btnClearRoom');
    if (btnClear) {
      btnClear.onclick = () => {
        if (!isAdmin()) return;
        if (confirm('Obrisati sve poruke u Glavnoj sobi?')) {
          if (socket) socket.emit('clearRoom');
        }
      };
    }

    // Admin Panel button
    const btnAdmin = $('btnAdminPanel');
    if (btnAdmin) {
      btnAdmin.onclick = () => {
        if (!isAdmin()) return;
        if (socket) socket.emit('getAdminData');
        const modal = $('adminModal');
        if (modal) modal.style.display = 'flex';
      };
    }

    // Logout button
    const btnLogout = $('btnLogout');
    if (btnLogout) {
      btnLogout.onclick = () => performLogout(false);
    }

    // Mobile users drawer toggle
    const btnMobileUsers = $('btnMobileUsers');
    if (btnMobileUsers) {
      btnMobileUsers.onclick = () => {
        const sidebar = $('usersSidebar');
        if (sidebar) sidebar.classList.toggle('open');
      };
    }

    // Send message button & Enter key
    const btnSend = $('btnSend');
    if (btnSend) btnSend.onclick = window.sendMessage;

    const msgInput = $('msgInput');
    if (msgInput) {
      msgInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          window.sendMessage();
        }
      });
    }
  }

  window.saveUserStatus = function () {
    const inp = $('inpUserStatus');
    const st = inp ? inp.value.trim().slice(0, 40) : '';
    if (currentUser) currentUser.status = st;
    if (socket) socket.emit('changeStatus', { status: st });
    const modal = $('statusModal');
    if (modal) modal.style.display = 'none';
  };

  window.closeModal = function (id) {
    const m = $(id);
    if (m) m.style.display = 'none';
  };

  function performLogout(forced) {
    if (!forced && socket) {
      socket.emit('explicitLogout');
    }
    try {
      sessionStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(STORAGE_KEY);
    } catch (e) {}

    currentUser = null;
    activeRoom = 'main';
    rooms = { main: { title: 'Glavna soba', unread: 0, messages: [] } };
    replyTarget = null;

    const chatApp = $('chatApp');
    const loginOverlay = $('loginOverlay');
    if (chatApp) chatApp.style.display = 'none';
    if (loginOverlay) loginOverlay.style.display = 'flex';
  }

  // Admin Panel Rendering
  function renderAdminPanelLists() {
    const modsList = $('adminModsList');
    const usersList = $('adminRegUsersList');
    const bansList = $('adminBansList');

    if (modsList) {
      modsList.innerHTML = '';
      const mods = adminData.mods || [];
      if (!mods.length) {
        modsList.innerHTML = '<div class="empty-admin-row">Nema imenovanih moderatora.</div>';
      } else {
        mods.forEach(nick => {
          const row = document.createElement('div');
          row.className = 'admin-list-row';
          row.innerHTML = '<span>🛡️ <strong>' + escapeHtml(nick) + '</strong></span>';
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'u-btn ban';
          btn.textContent = 'Ukloni Mod';
          btn.onclick = () => {
            if (socket) socket.emit('toggleMod', { nick });
          };
          row.appendChild(btn);
          modsList.appendChild(row);
        });
      }
    }

    if (usersList) {
      usersList.innerHTML = '';
      const users = adminData.users || [];
      if (!users.length) {
        usersList.innerHTML = '<div class="empty-admin-row">Nema registriranih korisnika.</div>';
      } else {
        users.forEach(u => {
          const row = document.createElement('div');
          row.className = 'admin-list-row';
          const isM = (adminData.mods || []).some(m => m.toLowerCase() === u.nick.toLowerCase());
          row.innerHTML = '<span>' + (isM ? '🛡️ ' : '') + '<strong>' + escapeHtml(u.nick) + '</strong></span>';

          const btnGroup = document.createElement('div');
          btnGroup.style.display = 'flex';
          btnGroup.style.gap = '6px';

          const modBtn = document.createElement('button');
          modBtn.type = 'button';
          modBtn.className = 'u-btn mod';
          modBtn.textContent = isM ? '-Mod' : '+Mod';
          modBtn.onclick = () => {
            if (socket) socket.emit('toggleMod', { nick: u.nick });
          };
          btnGroup.appendChild(modBtn);

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'u-btn ban';
          delBtn.textContent = 'Obriši';
          delBtn.onclick = () => {
            if (confirm('Obrisati registraciju za ' + u.nick + '?')) {
              if (socket) socket.emit('adminDeleteUser', { nick: u.nick });
            }
          };
          btnGroup.appendChild(delBtn);

          row.appendChild(btnGroup);
          usersList.appendChild(row);
        });
      }
    }

    if (bansList) {
      bansList.innerHTML = '';
      const bans = adminData.bans || [];
      if (!bans.length) {
        bansList.innerHTML = '<div class="empty-admin-row">Nema zabranjenih korisnika.</div>';
      } else {
        bans.forEach(b => {
          const row = document.createElement('div');
          row.className = 'admin-list-row';
          row.innerHTML = '<span>🚫 <strong>' + escapeHtml(b.nick || b.ip || 'Korisnik') + '</strong></span>';
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'u-btn mute';
          btn.textContent = 'Unban';
          btn.onclick = () => {
            if (socket) socket.emit('adminUnban', { id: b.id || b.nick });
          };
          row.appendChild(btn);
          bansList.appendChild(row);
        });
      }
    }
  }

  window.adminAddModByNick = function () {
    const inp = $('inpNewModNick');
    const nick = inp ? inp.value.trim() : '';
    if (!nick || !socket) return;
    socket.emit('toggleMod', { nick, forceAdd: true });
    inp.value = '';
  };

  window.adminChangePassword = function () {
    const inp = $('inpNewAdminPass');
    const newPass = inp ? inp.value.trim() : '';
    if (!newPass || newPass.length < 4) {
      showToast('Nova lozinka mora imati najmanje 4 znaka.', true);
      return;
    }
    if (socket) {
      socket.emit('adminChangePass', { newPass });
      inp.value = '';
      showToast('Admin lozinka je uspješno promijenjena.');
    }
  };

  // Boot
  document.addEventListener('DOMContentLoaded', () => {
    loadLocalPrefs();
    initLoginScreen();
    initHeaderControls();
    initImageUpload();
    initVoiceRecording();
    initEmojiBar();
    initSocket();
  });
})();
