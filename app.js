(function () {
  const socket = io();

  const COLORS = [
    '#38bdf8', '#4ade80', '#facc15', '#fb923c', '#f87171', '#f472b6',
    '#c084fc', '#818cf8', '#2dd4bf', '#a3e635', '#fbbf24', '#f97316',
    '#ef4444', '#ec4899', '#a855f7', '#6366f1', '#14b8a6', '#e2e8f0'
  ];

  const EMOJI_CATS = {
    faces: ['😀','😁','😂','🤣','😃','😄','😅','😆','😉','😊','😋','😎','😍','😘','🥰','😗','😙','😚','🙂','🤗','🤩','🤔','🤨','😐','😑','😶','🙄','😏','😣','😥','😮','🤐','😯','😪','😫','🥱','😴','😌','😛','😜','😝','🤤','😒','😓','😔','😕','🙃','🤑','😲','☹️','🙁','😖','😞','😟','😤','😢','😭','😦','😧','😨','😩','🤯','😬','😰','😱','🥵','🥶','😳','🤪','😵','🥴','😠','😡','🤬','😷','🤒','🤕','🤢','🤮','🤧','😇','🥳','🥺','🤠','🤡','🤥','🤫','🤭','🧐','🤓'],
    gestures: ['👍','👎','👌','🤌','🤏','✌️','🤞','🤟','🤘','🤙','👈','👉','👆','👇','☝️','👋','🤚','🖐️','✋','🖖','👏','🙌','👐','🤲','🤝','🙏','💪','🦾','🧠','👀','👁️','💋','🫂','💃','🕺','🙋','💁','🤷','🤦'],
    hearts: ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔','❣️','💕','💞','💓','💗','💖','💘','💝','🔥','✨','⭐','🌟','💫','💥','💯','🎉','🎊','🎈','🎁','🏆','🥇','👑','🛡️','💎','⚡','☀️','🌙','🌈','🍀','🌹'],
    food: ['☕','🍵','🍺','🍻','🥂','🍷','🥃','🍸','🍹','🍾','🍕','🍔','🍟','🌭','🥪','🌮','🌯','🥙','🥗','🍝','🍜','🍲','🍛','🍣','🍱','🍤','🥟','🍦','🍩','🍪','🎂','🍰','🍫','🍬','🍭','🍎','🍉','🍓','🍒','🍌'],
    music: ['🎵','🎶','🎤','🎧','🎼','🎹','🥁','🎷','🎺','🎸','🎻','🎬','🎮','🎯','🎲','⚽','🏀','🏈','⚾','🎾','🏐','🎱','🚗','✈️','🚀','⚓','🏖️','🏔️','🏠','📱','💻','📷','🔔','🔒','🔑','✅','❌','⚠️','❓','❗']
  };

  let state = {
    mode: 'guest',
    selectedColor: COLORS[0],
    user: null,
    activeRoom: 'main',
    openPvts: [], // [peerName]
    unreadPvts: {}, // { peerName: count }
    onlineUsers: [],
    blockedUsers: new Set(JSON.parse(localStorage.getItem('bc_blocked') || '[]')),
    replyTo: null,
    pinnedNotice: '',
    lightTheme: localStorage.getItem('bc_theme') === 'light',
    soundEnabled: localStorage.getItem('bc_sound') !== 'off',
    isRecording: false,
    recStartTime: 0,
    recTimer: null,
    recStream: null,
    recAudioCtx: null,
    recProcessor: null,
    recChunks: []
  };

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
      const s = val.trim();
      return s === '[object Object]' ? '' : s;
    }
    if (typeof val === 'object' && typeof val.text === 'string') {
      return val.text.trim();
    }
    return '';
  }

  // Inicijalizacija tema i zvuka
  if (state.lightTheme) document.body.classList.add('light-theme');

  function playBeep() {
    if (!state.soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      gain.gain.setValueAtTime(0.05, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
    } catch (e) {}
  }

  // Kreiranje kružića boja (sa jasnim bijelim obrubom i sjajem kad su odabrani)
  function renderColorSwatches(containerId, activeColor, onSelect) {
    const box = $(containerId);
    if (!box) return;
    box.innerHTML = '';
    COLORS.forEach((col) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch' + (col.toLowerCase() === String(activeColor).toLowerCase() ? ' active' : '');
      btn.style.backgroundColor = col;
      btn.style.width = '28px';
      btn.style.height = '28px';
      btn.style.borderRadius = '50%';
      btn.style.padding = '0';
      btn.style.cursor = 'pointer';
      btn.style.transition = 'transform 0.15s ease, box-shadow 0.15s ease';
      if (col.toLowerCase() === String(activeColor).toLowerCase()) {
        btn.style.border = '3px solid #ffffff';
        btn.style.boxShadow = '0 0 0 2px #0f172a, 0 0 12px ' + col;
        btn.style.transform = 'scale(1.18)';
      } else {
        btn.style.border = '2px solid rgba(255,255,255,0.22)';
        btn.style.boxShadow = 'none';
        btn.style.transform = 'scale(1)';
      }
      btn.title = col;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        onSelect(col);
        renderColorSwatches(containerId, col, onSelect);
      });
      box.appendChild(btn);
    });
  }

  function updateLoginPassVisibility() {
    const nickEl = $('inpNick') || $('loginName');
    const passWrap = $('passWrap') || $('loginPassGroup');
    const passLabel = $('passLabel');
    if (!nickEl || !passWrap) return;
    const isAdminNick = nickEl.value.trim().toLowerCase() === 'admin';
    if (isAdminNick || state.mode === 'login' || state.mode === 'register') {
      passWrap.style.display = 'block';
      if (passLabel) {
        passLabel.textContent = isAdminNick
          ? 'Admin lozinka:'
          : state.mode === 'register'
          ? 'Odaberi lozinku (min. 4 znaka):'
          : 'Lozinka:';
      }
    } else {
      passWrap.style.display = 'none';
    }
  }

  function initLoginScreen() {
    renderColorSwatches('loginColors', state.selectedColor, (c) => {
      state.selectedColor = c;
    });

    const tabBtns = document.querySelectorAll('.auth-tab');
    tabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        tabBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.mode = btn.getAttribute('data-mode') || 'guest';
        const err = $('authError') || $('loginError');
        if (err) err.textContent = '';
        updateLoginPassVisibility();
      });
    });

    const nickEl = $('inpNick') || $('loginName');
    const passEl = $('inpPass') || $('loginPass');
    const enterBtn = $('btnEnter') || $('btnJoin');

    if (nickEl) {
      nickEl.addEventListener('input', updateLoginPassVisibility);
      nickEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          triggerJoin();
        }
      });
    }
    if (passEl) {
      passEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          triggerJoin();
        }
      });
    }
    if (enterBtn) {
      enterBtn.addEventListener('click', (e) => {
        e.preventDefault();
        triggerJoin();
      });
    }

    updateLoginPassVisibility();
  }

  function triggerJoin() {
    const nickEl = $('inpNick') || $('loginName');
    const passEl = $('inpPass') || $('loginPass');
    const errEl = $('authError') || $('loginError');
    const name = nickEl ? nickEl.value.trim() : '';
    const password = passEl ? passEl.value : '';

    if (!name || name.length < 2) {
      if (errEl) {
        errEl.style.display = 'block';
        errEl.textContent = 'Unesite nadimak (najmanje 2 znaka).';
      }
      return;
    }
    if (errEl) {
      errEl.textContent = '';
      errEl.style.display = 'none';
    }

    const modeToSend = name.toLowerCase() === 'admin' ? 'login' : state.mode;
    socket.emit('join', {
      mode: modeToSend,
      name,
      password,
      color: state.selectedColor,
      status: localStorage.getItem('bc_status') || ''
    });
  }

  // Prikaz prikvačene obavijesti (potpuno skrivena dok nije zadana)
  function applyPinnedNotice(raw) {
    const text = extractNoticeText(raw);
    state.pinnedNotice = text;
    const bar = $('pinnedNoticeBar');
    const txtEl = $('pinnedNoticeText');
    if (!bar) return;
    if (!text) {
      bar.style.display = 'none';
      if (txtEl) txtEl.textContent = '';
    } else {
      bar.style.display = 'flex';
      if (txtEl) txtEl.textContent = text;
    }
  }

  function applyRolePermissions() {
    const isAdmin = !!(state.user && state.user.isAdmin);
    const isMod = !!(state.user && state.user.isMod);
    document.querySelectorAll('.admin-only').forEach((el) => {
      el.style.display = isAdmin ? '' : 'none';
    });
    document.querySelectorAll('.mod-only').forEach((el) => {
      el.style.display = isAdmin || isMod ? '' : 'none';
    });
  }

  // Parsiranje linkova i YouTube videa
  function formatMessageBody(text) {
    let escaped = escapeHtml(text);

    // Isticanje @spominjanja
    if (state.user) {
      const myRegex = new RegExp('(@' + state.user.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
      escaped = escaped.replace(myRegex, '<span class="mention-me">$1</span>');
    }

    const urlRegex = /(https?:\/\/[^\s<]+)/g;
    let ytId = null;

    escaped = escaped.replace(urlRegex, (url) => {
      const ytMatch = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/);
      if (ytMatch && !ytId) ytId = ytMatch[1];
      return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="chat-link">${url}</a>`;
    });

    let extra = '';
    if (ytId) {
      extra = `<div class="yt-card">
        <button type="button" class="btn-yt-play" data-yt="${ytId}">▶️ Pokreni YouTube mini-player</button>
      </div>`;
    }

    return `<div class="msg-text">${escaped}</div>${extra}`;
  }

  function buildReplyQuoteHtml(replyTo) {
    if (!replyTo || !replyTo.from) return '';
    return `<div class="reply-quote">↩️ <strong>${escapeHtml(replyTo.from)}:</strong> ${escapeHtml(replyTo.text || '')}</div>`;
  }

  function renderMessageElement(msg, targetRoom) {
    if (msg.type === 'system') {
      const div = document.createElement('div');
      div.className = 'sys-msg';
      div.textContent = msg.text;
      return div;
    }

    if (msg.from && state.blockedUsers.has(msg.from.toLowerCase())) {
      return null;
    }

    const isOwn = state.user && msg.from && msg.from.toLowerCase() === state.user.name.toLowerCase();
    const isAdmin = !!(state.user && state.user.isAdmin);
    const isMod = !!(state.user && state.user.isMod);

    const row = document.createElement('div');
    row.className = 'msg-row' + (isOwn ? ' own-msg' : '');
    row.setAttribute('data-msg-id', msg.id);

    const badge = msg.isAdmin ? '👑 ' : msg.isMod ? '🛡️ ' : '';
    const replyHtml = buildReplyQuoteHtml(msg.replyTo);

    let bodyHtml = '';
    if (msg.type === 'text') {
      bodyHtml = formatMessageBody(msg.text) + (msg.edited ? ' <span class="edited-tag">(uređeno)</span>' : '');
    } else if (msg.type === 'image') {
      bodyHtml = `<div class="msg-img-wrap"><img src="${msg.image}" class="chat-img" alt="Slika" loading="lazy" /></div>`;
    } else if (msg.type === 'voice') {
      bodyHtml = `<div class="voice-box">🎤 <audio controls preload="metadata" src="${msg.audio}"></audio> <span class="voice-dur">${msg.duration || 1}s</span></div>`;
    }

    // Gumbi uz poruku
    let actionsHtml = `<button type="button" class="msg-act-btn btn-reply" title="Odgovori">↩️</button>`;
    if (isOwn && msg.type === 'text' && Date.now() - msg.time < 60000) {
      actionsHtml += `<button type="button" class="msg-act-btn btn-edit" title="Uredi poruku">✏️</button>`;
    }
    const canDelete =
      targetRoom === 'main' &&
      (isAdmin || (isMod && !msg.isAdmin && !msg.isMod));
    if (canDelete) {
      actionsHtml += `<button type="button" class="msg-act-btn btn-del-msg" title="Obriši poruku">🗑️</button>`;
    }

    row.innerHTML = `
      <div class="msg-header">
        <span class="msg-author" style="color:${escapeHtml(msg.color || '#38bdf8')}">${badge}${escapeHtml(msg.from)}</span>
        <span class="msg-time">${formatTime(msg.time)}</span>
        <span class="msg-actions">${actionsHtml}</span>
      </div>
      ${replyHtml}
      <div class="msg-body">${bodyHtml}</div>
    `;

    // Odgovor na poruku
    const replyBtn = row.querySelector('.btn-reply');
    if (replyBtn) {
      replyBtn.addEventListener('click', () => {
        const preview =
          msg.type === 'image'
            ? '📷 Slika'
            : msg.type === 'voice'
            ? '🎤 Glasovna poruka'
            : msg.text;
        setReply({ from: msg.from, text: preview });
      });
    }

    // Uređivanje vlastite poruke
    const editBtn = row.querySelector('.btn-edit');
    if (editBtn) {
      editBtn.addEventListener('click', () => {
        const updated = prompt('Uredi svoju poruku:', msg.text);
        if (updated !== null && updated.trim() && updated.trim() !== msg.text) {
          socket.emit('editMsg', {
            id: msg.id,
            newText: updated.trim(),
            target: targetRoom
          });
        }
      });
    }

    // Brisanje poruke
    const delBtn = row.querySelector('.btn-del-msg');
    if (delBtn) {
      delBtn.addEventListener('click', () => {
        socket.emit('deleteMsg', { id: msg.id, target: targetRoom });
      });
    }

    // Otvaranje slike u punoj veličini
    const imgEl = row.querySelector('.chat-img');
    if (imgEl) {
      imgEl.addEventListener('click', () => openLightbox(msg.image));
    }

    // YouTube mini-player
    const ytBtn = row.querySelector('.btn-yt-play');
    if (ytBtn) {
      ytBtn.addEventListener('click', () => {
        openYoutubePlayer(ytBtn.getAttribute('data-yt'));
      });
    }

    return row;
  }

  function getRoomContainer(room) {
    if (room === 'main') return $('messages-main') || $('chatMessages');
    const safeId = 'messages-pvt-' + room.toLowerCase().replace(/[^a-z0-9]/g, '_');
    let el = $(safeId);
    if (!el) {
      const wrap = $('messagesContainer') || $('chatArea');
      if (!wrap) return null;
      el = document.createElement('div');
      el.id = safeId;
      el.className = 'messages-list';
      el.style.display = 'none';
      wrap.appendChild(el);
    }
    return el;
  }

  function appendMessage(room, msg) {
    const box = getRoomContainer(room);
    if (!box) return;
    const el = renderMessageElement(msg, room);
    if (!el) return;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    box.appendChild(el);
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  // Odgovaranje na poruku (traka + placeholder u polju za unos)
  function setReply(replyObj) {
    state.replyTo = replyObj;
    const bar = $('replyBar');
    const txt = $('replyText');
    const inp = $('msgInput');
    if (bar && txt) {
      bar.style.display = 'flex';
      txt.textContent = `↩️ Odgovaraš prema ${replyObj.from}: „${replyObj.text}”`;
    }
    if (inp) {
      inp.placeholder = `Odgovor prema ${replyObj.from}: napiši poruku...`;
      inp.focus();
    }
  }

  function cancelReply() {
    state.replyTo = null;
    const bar = $('replyBar');
    const inp = $('msgInput');
    if (bar) bar.style.display = 'none';
    if (inp) inp.placeholder = 'Napiši poruku, @ime ili zalijepi link...';
  }

  // Kartice soba (Glavna soba + PVT-ovi)
  function renderRoomTabs() {
    const tabs = $('roomTabs');
    if (!tabs) return;
    tabs.innerHTML = '';

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'room-tab' + (state.activeRoom === 'main' ? ' active' : '');
    mainBtn.textContent = '💬 Glavna soba';
    mainBtn.addEventListener('click', () => switchRoom('main'));
    tabs.appendChild(mainBtn);

    state.openPvts.forEach((peer) => {
      const unread = state.unreadPvts[peer] || 0;
      const wrap = document.createElement('div');
      wrap.className = 'room-tab pvt-tab' + (state.activeRoom === peer ? ' active' : '');

      const label = document.createElement('span');
      label.textContent = `🔒 ${peer}` + (unread > 0 ? ` (${unread})` : '');
      label.addEventListener('click', () => switchRoom(peer));

      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'pvt-close';
      close.textContent = '✕';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        closePvt(peer);
      });

      wrap.appendChild(label);
      wrap.appendChild(close);
      tabs.appendChild(wrap);
    });
  }

  function switchRoom(room) {
    state.activeRoom = room;
    if (room !== 'main') {
      state.unreadPvts[room] = 0;
    }

    document.querySelectorAll('.messages-list').forEach((el) => {
      el.style.display = 'none';
    });
    const activeEl = getRoomContainer(room);
    if (activeEl) {
      activeEl.style.display = 'flex';
      activeEl.scrollTop = activeEl.scrollHeight;
    }

    const pinBar = $('pinnedNoticeBar');
    if (pinBar) {
      pinBar.style.display = room === 'main' && state.pinnedNotice ? 'flex' : 'none';
    }

    cancelReply();
    renderRoomTabs();
  }

  function openPvt(peer) {
    if (!peer || !state.user || peer.toLowerCase() === state.user.name.toLowerCase()) return;
    if (!state.openPvts.includes(peer)) {
      state.openPvts.push(peer);
      socket.emit('getPvtHistory', peer);
    }
    switchRoom(peer);
    const sidebar = $('usersSidebar');
    if (sidebar) sidebar.classList.remove('open');
  }

  function closePvt(peer) {
    state.openPvts = state.openPvts.filter((p) => p !== peer);
    delete state.unreadPvts[peer];
    if (state.activeRoom === peer) switchRoom('main');
    else renderRoomTabs();
  }

  // Popis online korisnika (Admin uvijek prvi, zatim Moderatori, pa ostali)
  function renderOnlineUsers() {
    const listEl = $('usersList');
    const countEl = $('onlineCount');
    if (countEl) countEl.textContent = state.onlineUsers.length;
    if (!listEl) return;

    listEl.innerHTML = '';
    const me = state.user;
    const amAdmin = !!(me && me.isAdmin);
    const amMod = !!(me && me.isMod);

    state.onlineUsers.forEach((u) => {
      const isMe = me && u.name.toLowerCase() === me.name.toLowerCase();
      const isBlocked = state.blockedUsers.has(u.name.toLowerCase());

      const item = document.createElement('div');
      item.className = 'user-item';

      const badge = u.isAdmin ? '👑 ' : u.isMod ? '🛡️ ' : '';
      const muteTag = u.isMuted ? ' 🔇' : '';
      const statusHtml = u.status ? `<div class="user-status">${escapeHtml(u.status)}</div>` : '';

      let controlsHtml = '';
      if (!isMe) {
        controlsHtml += `<button type="button" class="u-btn btn-pvt" title="Privatna poruka">💬</button>`;
        controlsHtml += `<button type="button" class="u-btn btn-block" title="${isBlocked ? 'Odblokiraj' : 'Blokiraj za sebe'}">${isBlocked ? '✅' : '🚫'}</button>`;

        // Moderatorske i Admin kontrole (Moderator nikad ne vidi kontrole za Admina niti druge Moderatore)
        const canModerateTarget = !u.isAdmin && (amAdmin || (amMod && !u.isMod));
        if (canModerateTarget) {
          controlsHtml += `<button type="button" class="u-btn btn-mute" title="Utišaj / Ukloni mute">${u.isMuted ? '🔊' : '🔇'}</button>`;
          controlsHtml += `<button type="button" class="u-btn btn-kick" title="Izbaci (Kick)">👢</button>`;
        }
        if (amAdmin && !u.isAdmin) {
          controlsHtml += `<button type="button" class="u-btn btn-ban" title="Trajni Ban">⛔</button>`;
          controlsHtml += `<button type="button" class="u-btn btn-mod" title="${u.isMod ? 'Ukloni Moderatora' : 'Imenuj Moderatorom'}">${u.isMod ? '-Mod' : '+Mod'}</button>`;
        }
      }

      item.innerHTML = `
        <div class="user-info">
          <div class="user-name" style="color:${escapeHtml(u.color)}">${badge}${escapeHtml(u.name)}${muteTag}</div>
          ${statusHtml}
        </div>
        <div class="user-controls">${controlsHtml}</div>
      `;

      const infoBox = item.querySelector('.user-info');
      if (infoBox && !isMe) {
        infoBox.style.cursor = 'pointer';
        infoBox.addEventListener('click', () => openPvt(u.name));
      }

      const btnPvt = item.querySelector('.btn-pvt');
      if (btnPvt) btnPvt.addEventListener('click', () => openPvt(u.name));

      const btnBlock = item.querySelector('.btn-block');
      if (btnBlock) {
        btnBlock.addEventListener('click', () => {
          const lower = u.name.toLowerCase();
          if (state.blockedUsers.has(lower)) state.blockedUsers.delete(lower);
          else state.blockedUsers.add(lower);
          localStorage.setItem('bc_blocked', JSON.stringify(Array.from(state.blockedUsers)));
          renderOnlineUsers();
        });
      }

      const btnMute = item.querySelector('.btn-mute');
      if (btnMute) btnMute.addEventListener('click', () => socket.emit('modAction', { action: 'mute', targetName: u.name }));

      const btnKick = item.querySelector('.btn-kick');
      if (btnKick) btnKick.addEventListener('click', () => socket.emit('modAction', { action: 'kick', targetName: u.name }));

      const btnBan = item.querySelector('.btn-ban');
      if (btnBan) {
        btnBan.addEventListener('click', () => {
          if (confirm(`Trajno blokirati (Ban) korisnika ${u.name}?`)) {
            socket.emit('modAction', { action: 'ban', targetName: u.name });
          }
        });
      }

      const btnMod = item.querySelector('.btn-mod');
      if (btnMod) {
        btnMod.addEventListener('click', () => {
          socket.emit('modAction', { action: 'toggleMod', targetName: u.name });
        });
      }

      listEl.appendChild(item);
    });
  }

  // Slanje tekstualne poruke
  function sendCurrentMessage() {
    const inp = $('msgInput');
    if (!inp) return;
    const text = inp.value.trim();
    if (!text) return;

    if (state.activeRoom === 'main') {
      socket.emit('pubMsg', { text, replyTo: state.replyTo });
    } else {
      socket.emit('pvtMsg', { to: state.activeRoom, text, replyTo: state.replyTo });
    }

    inp.value = '';
    cancelReply();
  }

  // Slanje slike (uz automatsko smanjenje ako je prevelika)
  function handleImageUpload(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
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
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);

        if (state.activeRoom === 'main') {
          socket.emit('pubImg', { image: dataUrl, replyTo: state.replyTo });
        } else {
          socket.emit('pvtImg', { to: state.activeRoom, image: dataUrl, replyTo: state.replyTo });
        }
        cancelReply();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // Univerzalno WAV snimanje glasa (16 kHz mono WAV — radi na mobitelu i PC-u)
  function encodeWav(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    function writeStr(offset, str) {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }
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
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  function downsampleBuffer(buffer, inRate, outRate) {
    if (outRate >= inRate) return buffer;
    const ratio = inRate / outRate;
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

  async function toggleVoiceRecording() {
    const btn = $('btnVoice');
    if (state.isRecording) {
      stopVoiceRecording(true);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') await audioCtx.resume();

      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      state.recChunks = [];
      state.recStream = stream;
      state.recAudioCtx = audioCtx;
      state.recProcessor = processor;
      state.isRecording = true;
      state.recStartTime = Date.now();

      processor.onaudioprocess = (e) => {
        if (!state.isRecording) return;
        const ch = e.inputBuffer.getChannelData(0);
        state.recChunks.push(new Float32Array(ch));
      };

      source.connect(processor);
      processor.connect(audioCtx.destination);

      if (btn) {
        btn.classList.add('recording');
        btn.textContent = '⏹️ 0s';
      }
      state.recTimer = setInterval(() => {
        const sec = Math.floor((Date.now() - state.recStartTime) / 1000);
        if (btn) btn.textContent = `⏹️ ${sec}s`;
        if (sec >= 45) stopVoiceRecording(true);
      }, 500);
    } catch (err) {
      alert('Mikrofon nije dostupan ili nije dopušten u pregledniku.');
    }
  }

  function stopVoiceRecording(sendIt) {
    if (!state.isRecording) return;
    state.isRecording = false;
    clearInterval(state.recTimer);

    const btn = $('btnVoice');
    if (btn) {
      btn.classList.remove('recording');
      btn.textContent = '🎤';
    }

    const duration = Math.max(1, Math.round((Date.now() - state.recStartTime) / 1000));
    const inRate = state.recAudioCtx ? state.recAudioCtx.sampleRate : 44100;

    if (state.recProcessor) {
      try { state.recProcessor.disconnect(); } catch (e) {}
    }
    if (state.recStream) {
      state.recStream.getTracks().forEach((t) => t.stop());
    }
    if (state.recAudioCtx) {
      try { state.recAudioCtx.close(); } catch (e) {}
    }

    if (!sendIt || state.recChunks.length === 0) return;

    let totalLen = 0;
    state.recChunks.forEach((c) => (totalLen += c.length));
    const merged = new Float32Array(totalLen);
    let offset = 0;
    state.recChunks.forEach((c) => {
      merged.set(c, offset);
      offset += c.length;
    });

    const downsampled = downsampleBuffer(merged, inRate, 16000);
    const wavBlob = encodeWav(downsampled, 16000);
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64Audio = reader.result;
      if (state.activeRoom === 'main') {
        socket.emit('pubVoice', { audio: base64Audio, duration, replyTo: state.replyTo });
      } else {
        socket.emit('pvtVoice', { to: state.activeRoom, audio: base64Audio, duration, replyTo: state.replyTo });
      }
      cancelReply();
    };
    reader.readAsDataURL(wavBlob);
  }

  // Emotikoni
  function initEmojiPicker() {
    const bar = $('quickEmojis');
    const grid = $('emojiGrid');
    const quickList = ['😀','😂','🤣','😍','😎','🥳','😢','😡','👍','👎','❤️','🔥','🎉','🍻','☕','🎤','👑','🛡️','🙏','💯'];

    if (bar) {
      bar.innerHTML = '';
      quickList.forEach((em) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'q-emoji';
        b.textContent = em;
        b.addEventListener('click', () => insertEmoji(em));
        bar.appendChild(b);
      });
    }

    function renderCat(cat) {
      if (!grid) return;
      grid.innerHTML = '';
      (EMOJI_CATS[cat] || EMOJI_CATS.faces).forEach((em) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'grid-emoji';
        b.textContent = em;
        b.addEventListener('click', () => insertEmoji(em));
        grid.appendChild(b);
      });
    }

    document.querySelectorAll('.emoji-cat-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.emoji-cat-btn').forEach((x) => x.classList.remove('active'));
        btn.classList.add('active');
        renderCat(btn.getAttribute('data-cat'));
      });
    });

    renderCat('faces');
  }

  function insertEmoji(em) {
    const inp = $('msgInput');
    if (!inp) return;
    inp.value += em;
    inp.focus();
  }

  // Lightbox i YouTube player
  function openLightbox(src) {
    const lb = $('lightboxModal');
    const img = $('lightboxImg');
    if (lb && img) {
      img.src = src;
      lb.style.display = 'flex';
    }
  }

  function openYoutubePlayer(ytId) {
    const box = $('ytPlayerBox');
    const frame = $('ytIframe');
    if (box && frame && ytId) {
      frame.src = `https://www.youtube.com/embed/${ytId}?autoplay=1`;
      box.style.display = 'block';
    }
  }

  // Povezivanje svih gumba i modala chata
  function bindChatControls() {
    const btnSend = $('btnSend');
    const msgInput = $('msgInput');
    if (btnSend) btnSend.addEventListener('click', sendCurrentMessage);
    if (msgInput) {
      msgInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendCurrentMessage();
        }
      });
    }

    const btnCancelReply = $('btnCancelReply');
    if (btnCancelReply) btnCancelReply.addEventListener('click', cancelReply);

    const btnImg = $('btnImg');
    const fileImg = $('fileImg');
    if (btnImg && fileImg) {
      btnImg.addEventListener('click', () => fileImg.click());
      fileImg.addEventListener('change', () => {
        if (fileImg.files && fileImg.files[0]) {
          handleImageUpload(fileImg.files[0]);
          fileImg.value = '';
        }
      });
    }

    const btnVoice = $('btnVoice');
    if (btnVoice) btnVoice.addEventListener('click', toggleVoiceRecording);

    const btnMoreEmoji = $('btnMoreEmoji');
    const emojiDrawer = $('emojiDrawer');
    if (btnMoreEmoji && emojiDrawer) {
      btnMoreEmoji.addEventListener('click', () => {
        emojiDrawer.style.display = emojiDrawer.style.display === 'block' ? 'none' : 'block';
      });
    }

    // Tema (Tamna / Bijela)
    const btnTheme = $('btnTheme');
    if (btnTheme) {
      btnTheme.textContent = state.lightTheme ? '🌙' : '☀️';
      btnTheme.addEventListener('click', () => {
        state.lightTheme = !state.lightTheme;
        document.body.classList.toggle('light-theme', state.lightTheme);
        btnTheme.textContent = state.lightTheme ? '🌙' : '☀️';
        localStorage.setItem('bc_theme', state.lightTheme ? 'light' : 'dark');
      });
    }

    // Zvuk obavijesti
    const btnSound = $('btnSound');
    if (btnSound) {
      btnSound.textContent = state.soundEnabled ? '🔔' : '🔕';
      btnSound.addEventListener('click', () => {
        state.soundEnabled = !state.soundEnabled;
        btnSound.textContent = state.soundEnabled ? '🔔' : '🔕';
        localStorage.setItem('bc_sound', state.soundEnabled ? 'on' : 'off');
      });
    }

    // Status modal
    const btnStatus = $('btnStatus');
    const statusModal = $('statusModal');
    const btnSaveStatus = $('btnSaveStatus');
    if (btnStatus && statusModal) {
      btnStatus.addEventListener('click', () => {
        statusModal.style.display = 'flex';
      });
    }
    if (btnSaveStatus) {
      btnSaveStatus.addEventListener('click', () => {
        const sel = $('statusSelect');
        const txt = $('statusCustom');
        const combined = [sel ? sel.value : '', txt ? txt.value.trim() : ''].filter(Boolean).join(' ');
        localStorage.setItem('bc_status', combined);
        socket.emit('updateProfile', { status: combined });
        if (statusModal) statusModal.style.display = 'none';
      });
    }

    // Boja modal
    const btnColor = $('btnColor');
    const colorModal = $('colorModal');
    if (btnColor && colorModal) {
      btnColor.addEventListener('click', () => {
        renderColorSwatches('modalColors', state.user ? state.user.color : state.selectedColor, (c) => {
          if (state.user) state.user.color = c;
          socket.emit('updateProfile', { color: c });
          colorModal.style.display = 'none';
        });
        colorModal.style.display = 'flex';
      });
    }

    // Prikvačena obavijest modal
    const btnPinNotice = $('btnPinNotice');
    const pinModal = $('pinModal');
    const inpPin = $('inpPinNotice');
    const btnSavePin = $('btnSavePin');
    const btnClearPin = $('btnClearPin');
    const btnUnpinBar = $('btnUnpinBar');

    if (btnPinNotice && pinModal) {
      btnPinNotice.addEventListener('click', () => {
        if (inpPin) inpPin.value = state.pinnedNotice || '';
        pinModal.style.display = 'flex';
      });
    }
    if (btnSavePin) {
      btnSavePin.addEventListener('click', () => {
        const val = inpPin ? inpPin.value.trim() : '';
        socket.emit('setPinnedNotice', val);
        if (pinModal) pinModal.style.display = 'none';
      });
    }
    if (btnClearPin) {
      btnClearPin.addEventListener('click', () => {
        if (inpPin) inpPin.value = '';
        socket.emit('setPinnedNotice', '');
        if (pinModal) pinModal.style.display = 'none';
      });
    }
    if (btnUnpinBar) {
      btnUnpinBar.addEventListener('click', () => {
        socket.emit('setPinnedNotice', '');
      });
    }

    // Očisti sobu (Admin)
    const btnClearRoom = $('btnClearRoom');
    if (btnClearRoom) {
      btnClearRoom.addEventListener('click', () => {
        if (confirm('Obrisati sve poruke u glavnoj sobi za sve korisnike?')) {
          socket.emit('clearRoom');
        }
      });
    }

    // Admin Panel modal
    const btnAdminPanel = $('btnAdminPanel');
    const adminModal = $('adminModal');
    if (btnAdminPanel && adminModal) {
      btnAdminPanel.addEventListener('click', () => {
        adminModal.style.display = 'flex';
      });
    }

    const btnChangeAdminPass = $('btnChangeAdminPass');
    if (btnChangeAdminPass) {
      btnChangeAdminPass.addEventListener('click', () => {
        const inp = $('inpNewAdminPass');
        if (inp && inp.value.trim().length >= 4) {
          socket.emit('adminAction', { type: 'changeAdminPass', value: inp.value.trim() });
          inp.value = '';
        } else {
          alert('Nova lozinka mora imati najmanje 4 znaka.');
        }
      });
    }

    // Zatvaranje modala
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-close-modal');
        const m = $(targetId);
        if (m) m.style.display = 'none';
      });
    });

    const btnCloseYt = $('btnCloseYt');
    if (btnCloseYt) {
      btnCloseYt.addEventListener('click', () => {
        const box = $('ytPlayerBox');
        const frame = $('ytIframe');
        if (frame) frame.src = '';
        if (box) box.style.display = 'none';
      });
    }

    // Mobitel sidebar toggle
    const btnToggleUsers = $('btnToggleUsers');
    const usersSidebar = $('usersSidebar');
    if (btnToggleUsers && usersSidebar) {
      btnToggleUsers.addEventListener('click', () => {
        usersSidebar.classList.toggle('open');
      });
    }

    // Odjava
    const btnLogout = $('btnLogout');
    if (btnLogout) {
      btnLogout.addEventListener('click', () => {
        sessionStorage.removeItem('bc_session');
        location.reload();
      });
    }
  }

  // Socket događaji
  socket.on('connect', () => {
    const statusDot = $('connStatus');
    if (statusDot) statusDot.textContent = '● Povezano sa serverom';

    const saved = sessionStorage.getItem('bc_session');
    if (saved && !state.user) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.name) {
          socket.emit('resume', parsed);
        }
      } catch (e) {}
    }
  });

  socket.on('disconnect', () => {
    const statusDot = $('connStatus');
    if (statusDot) statusDot.textContent = '● Ponovno spajanje...';
  });

  socket.on('authError', (msg) => {
    const errEl = $('authError') || $('loginError');
    if (errEl) {
      errEl.style.display = 'block';
      errEl.textContent = msg;
    } else {
      alert(msg);
    }
  });

  socket.on('joinSuccess', ({ user, pinnedNotice, history }) => {
    state.user = user;
    const nickEl = $('inpNick') || $('loginName');
    const passEl = $('inpPass') || $('loginPass');

    sessionStorage.setItem(
      'bc_session',
      JSON.stringify({
        mode: user.isAdmin ? 'login' : state.mode,
        name: user.name,
        password: passEl ? passEl.value : '',
        color: user.color,
        status: user.status || ''
      })
    );

    const loginScreen = $('loginScreen');
    const chatScreen = $('chatScreen');
    if (loginScreen) loginScreen.style.display = 'none';
    if (chatScreen) chatScreen.style.display = 'flex';

    applyRolePermissions();
    applyPinnedNotice(pinnedNotice);

    const mainBox = getRoomContainer('main');
    if (mainBox) {
      mainBox.innerHTML = '';
      (history || []).forEach((m) => appendMessage('main', m));
      mainBox.scrollTop = mainBox.scrollHeight;
    }

    renderRoomTabs();
  });

  socket.on('roleUpdated', ({ isAdmin, isMod }) => {
    if (!state.user) return;
    state.user.isAdmin = !!isAdmin;
    state.user.isMod = !!isMod;
    applyRolePermissions();
    renderOnlineUsers();
  });

  socket.on('pinnedNotice', (notice) => {
    applyPinnedNotice(notice);
  });

  socket.on('userList', (list) => {
    state.onlineUsers = Array.isArray(list) ? list : [];
    renderOnlineUsers();
  });

  socket.on('mainMsg', (msg) => {
    appendMessage('main', msg);
    if (msg.type !== 'system' && state.user && msg.from !== state.user.name) {
      playBeep();
    }
  });

  socket.on('msgEdited', ({ target, id, text }) => {
    const box = getRoomContainer(target || 'main');
    if (!box) return;
    const row = box.querySelector(`[data-msg-id="${id}"]`);
    if (row) {
      const body = row.querySelector('.msg-body');
      if (body) {
        body.innerHTML = formatMessageBody(text) + ' <span class="edited-tag">(uređeno)</span>';
      }
    }
  });

  socket.on('msgDeleted', ({ target, id }) => {
    const box = getRoomContainer(target || 'main');
    if (!box) return;
    const row = box.querySelector(`[data-msg-id="${id}"]`);
    if (row) row.remove();
  });

  socket.on('roomCleared', () => {
    const mainBox = getRoomContainer('main');
    if (mainBox) {
      mainBox.innerHTML = '<div class="sys-msg">👑 Admin je očistio povijest glavne sobe.</div>';
    }
  });

  socket.on('pvtHistory', ({ peer, messages }) => {
    const box = getRoomContainer(peer);
    if (!box) return;
    box.innerHTML = '';
    (messages || []).forEach((m) => appendMessage(peer, m));
    box.scrollTop = box.scrollHeight;
  });

  socket.on('pvtMsg', ({ peer, msg }) => {
    if (!state.openPvts.includes(peer)) {
      state.openPvts.push(peer);
      socket.emit('getPvtHistory', peer);
    } else {
      appendMessage(peer, msg);
    }
    if (state.activeRoom !== peer) {
      state.unreadPvts[peer] = (state.unreadPvts[peer] || 0) + 1;
      playBeep();
    }
    renderRoomTabs();
  });

  socket.on('sysNotice', (text) => {
    appendMessage(state.activeRoom, { type: 'system', text });
  });

  socket.on('forceDisconnect', (reason) => {
    sessionStorage.removeItem('bc_session');
    alert(reason || 'Odspojeni ste sa servera.');
    location.reload();
  });

  socket.on('adminData', ({ registeredUsers, moderators, bannedNames, bannedIps }) => {
    const regList = $('adminRegList');
    if (regList) {
      regList.innerHTML = '';
      (registeredUsers || []).forEach((r) => {
        const row = document.createElement('div');
        row.className = 'admin-list-row';
        row.innerHTML = `
          <span style="color:${escapeHtml(r.color)}">${r.isMod ? '🛡️ ' : ''}${escapeHtml(r.name)}</span>
          <div>
            <button type="button" class="a-btn btn-tog-mod">${r.isMod ? 'Ukloni Mod' : 'Imenuj Mod'}</button>
            <button type="button" class="a-btn danger btn-del-reg">Obriši</button>
          </div>
        `;
        row.querySelector('.btn-tog-mod').addEventListener('click', () => {
          socket.emit('modAction', { action: 'toggleMod', targetName: r.name });
        });
        row.querySelector('.btn-del-reg').addEventListener('click', () => {
          socket.emit('adminAction', { type: 'deleteReg', value: r.name });
        });
        regList.appendChild(row);
      });
    }

    const banList = $('adminBanList');
    if (banList) {
      banList.innerHTML = '';
      (bannedNames || []).forEach((bn) => {
        const row = document.createElement('div');
        row.className = 'admin-list-row';
        row.innerHTML = `<span>⛔ ${escapeHtml(bn)}</span><button type="button" class="a-btn">Odbanuj</button>`;
        row.querySelector('button').addEventListener('click', () => {
          socket.emit('adminAction', { type: 'unbanName', value: bn });
        });
        banList.appendChild(row);
      });
      (bannedIps || []).forEach((bip) => {
        const row = document.createElement('div');
        row.className = 'admin-list-row';
        row.innerHTML = `<span>🌐 IP: ${escapeHtml(bip)}</span><button type="button" class="a-btn">Ukloni IP</button>`;
        row.querySelector('button').addEventListener('click', () => {
          socket.emit('adminAction', { type: 'unbanIp', value: bip });
        });
        banList.appendChild(row);
      });
    }
  });

  // Pokretanje aplikacije
  document.addEventListener('DOMContentLoaded', () => {
    initLoginScreen();
    initEmojiPicker();
    bindChatControls();
  });
})();
