/* Balkanci Chat v8.0 - Klijentska logika (100% usklađeno s index.html i server.js) */
(function () {
  'use strict';

  const COLORS = [
    '#38bdf8', '#4ade80', '#facc15', '#fb923c', '#f87171', '#f472b6',
    '#c084fc', '#818cf8', '#2dd4bf', '#a3e635', '#fbbf24', '#f97316',
    '#ef4444', '#ec4899', '#a855f7', '#6366f1', '#14b8a6', '#e2e8f0'
  ];

  const EMOJIS = [
    '😀','😂','🤣','😊','😍','🥰','😘','😎','🤩','🥳','😜','🤪','😇','🤗','🤔',
    '🙄','😴','😭','😡','🤯','😱','🥶','🥵','🤢','👍','👎','👏','🙌','🤝','🙏',
    '💪','✌️','🤞','👌','❤️','🧡','💛','💚','💙','💜','🖤','💔','🔥','✨','🎉',
    '🎊','🎶','🎵','🍻','🥂','☕','🍕','🍔','⚽','🏀','🚗','✈️','👑','🛡️','💬'
  ];

  const socket = io({
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000
  });

  // Stanje korisnika i aplikacije
  let authMode = 'guest';
  let selectedColor = COLORS[0];
  let currentUser = null;
  let lastJoinPayload = null;

  let activeRoom = 'main'; // 'main' ili peerName
  let mainMessages = [];
  let pvtRooms = {}; // { peerName: { messages: [], unread: false } }
  let onlineUsers = [];
  let blockedUsers = new Set(JSON.parse(localStorage.getItem('bc_blocked') || '[]'));
  let replyContext = null; // { from, text }
  let currentPinnedNotice = '';

  // Snimanje zvuka (16kHz mono WAV - univerzalno za mobitel i PC)
  let isRecording = false;
  let recStream = null;
  let recAudioCtx = null;
  let recProcessor = null;
  let recChunks = [];
  let recStartTime = 0;

  // Pomoćne funkcije za DOM
  const $ = (id) => document.getElementById(id);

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

  function applyPinnedNotice(raw) {
    currentPinnedNotice = extractNoticeText(raw);
    const bar = $('pinnedNoticeBar') || $('pinnedBar');
    const txt = $('pinnedNoticeText') || $('pinnedText');
    const inp = $('inpPinNotice') || $('inpPin');

    if (inp) inp.value = currentPinnedNotice;
    if (!bar || !txt) return;

    if (currentPinnedNotice.length > 0) {
      txt.textContent = currentPinnedNotice;
      bar.style.display = 'flex';
    } else {
      txt.textContent = '';
      bar.style.display = 'none';
    }
  }

  function updateRoleUI() {
    if (!currentUser) return;
    const isAdmin = !!currentUser.isAdmin;
    const isMod = !!currentUser.isMod;

    document.querySelectorAll('.admin-only').forEach((el) => {
      el.style.display = isAdmin ? 'inline-flex' : 'none';
    });
    document.querySelectorAll('.mod-only').forEach((el) => {
      el.style.display = (isAdmin || isMod) ? 'inline-flex' : 'none';
    });

    const badge = $('meBadge');
    if (badge) {
      const icon = isAdmin ? '👑 ' : isMod ? '🛡️ ' : '';
      badge.textContent = `(${icon}${currentUser.name})`;
      badge.style.color = currentUser.color;
    }
  }

  // Boje (18 kružića s debelim bijelim obrubom oko odabrane)
  function renderColorGrid(containerId, activeCol, onSelect) {
    const box = $(containerId);
    if (!box) return;
    box.innerHTML = '';
    COLORS.forEach((col) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch' + (col.toLowerCase() === String(activeCol).toLowerCase() ? ' active' : '');
      btn.style.backgroundColor = col;
      btn.style.width = '28px';
      btn.style.height = '28px';
      btn.style.borderRadius = '50%';
      btn.style.padding = '0';
      btn.style.cursor = 'pointer';
      if (col.toLowerCase() === String(activeCol).toLowerCase()) {
        btn.style.border = '3px solid #ffffff';
        btn.style.boxShadow = '0 0 0 2px #0f172a, 0 0 12px rgba(255,255,255,0.9)';
        btn.style.transform = 'scale(1.18)';
      } else {
        btn.style.border = '2px solid transparent';
        btn.style.boxShadow = 'none';
        btn.style.transform = 'scale(1)';
      }
      btn.addEventListener('click', () => {
        onSelect(col);
        renderColorGrid(containerId, col, onSelect);
      });
      box.appendChild(btn);
    });
  }

  function updatePassVisibility() {
    const nickInp = $('inpNick');
    const passWrap = $('passField') || ($('inpPass') ? $('inpPass').parentElement : null);
    const passLabel = $('passLabel');
    if (!nickInp || !passWrap) return;

    const val = nickInp.value.trim().toLowerCase();
    if (val === 'admin') {
      passWrap.style.display = 'block';
      if (passLabel) passLabel.textContent = 'Admin lozinka:';
    } else if (authMode === 'login' || authMode === 'register') {
      passWrap.style.display = 'block';
      if (passLabel) passLabel.textContent = authMode === 'register' ? 'Odaberi lozinku (min. 4 znaka):' : 'Lozinka:';
    } else {
      passWrap.style.display = 'none';
    }
  }

  function initLoginScreen() {
    renderColorGrid('loginColors', selectedColor, (col) => {
      selectedColor = col;
    });

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        authMode = btn.dataset.mode || 'guest';
        const err = $('loginError');
        if (err) err.textContent = '';
        updatePassVisibility();
      });
    });

    const nickInp = $('inpNick');
    const passInp = $('inpPass');
    if (nickInp) {
      nickInp.addEventListener('input', updatePassVisibility);
      nickInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') triggerJoin();
      });
    }
    if (passInp) {
      passInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') triggerJoin();
      });
    }

    const enterBtn = $('btnEnter');
    if (enterBtn) {
      enterBtn.addEventListener('click', triggerJoin);
    }

    updatePassVisibility();
  }

  function triggerJoin() {
    const nickInp = $('inpNick');
    const passInp = $('inpPass');
    const err = $('loginError');
    if (!nickInp) return;

    const name = nickInp.value.trim();
    const password = passInp ? passInp.value : '';
    if (!name) {
      if (err) err.textContent = 'Upišite nadimak za ulazak u chat.';
      return;
    }
    if (err) err.textContent = '';

    const payload = {
      mode: name.toLowerCase() === 'admin' ? 'login' : authMode,
      name,
      password,
      color: selectedColor,
      status: ''
    };
    lastJoinPayload = payload;
    socket.emit('join', payload);
  }

  // Tema (tamna / bijela)
  function initTheme() {
    const saved = localStorage.getItem('bc_theme') || 'dark';
    if (saved === 'light') document.body.classList.add('light');
    const btn = $('btnTheme');
    if (btn) {
      btn.addEventListener('click', () => {
        document.body.classList.toggle('light');
        localStorage.setItem('bc_theme', document.body.classList.contains('light') ? 'light' : 'dark');
      });
    }
  }

  // Emotikoni
  function initEmojis() {
    const bar = $('emojiBar');
    const btn = $('btnEmoji');
    const inp = $('msgInput');
    if (!bar || !btn || !inp) return;

    bar.innerHTML = '';
    EMOJIS.forEach((em) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emo-btn';
      b.textContent = em;
      b.addEventListener('click', () => {
        inp.value += em;
        inp.focus();
      });
      bar.appendChild(b);
    });

    btn.addEventListener('click', () => {
      bar.style.display = bar.style.display === 'flex' ? 'none' : 'flex';
    });
  }

  // Kartice soba (Glavna soba + PVT)
  function renderRoomTabs() {
    const bar = $('roomTabs');
    if (!bar) return;
    bar.innerHTML = '';

    const mainTab = document.createElement('div');
    mainTab.className = 'rtab' + (activeRoom === 'main' ? ' active' : '');
    mainTab.textContent = '🏠 Glavna soba';
    mainTab.addEventListener('click', () => switchRoom('main'));
    bar.appendChild(mainTab);

    Object.keys(pvtRooms).forEach((peer) => {
      const room = pvtRooms[peer];
      const tab = document.createElement('div');
      tab.className = 'rtab' + (activeRoom === peer ? ' active' : '') + (room.unread ? ' unread' : '');
      const label = document.createElement('span');
      label.textContent = '💬 ' + peer;
      tab.appendChild(label);

      const close = document.createElement('span');
      close.className = 'rtab-close';
      close.textContent = '✕';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        delete pvtRooms[peer];
        if (activeRoom === peer) switchRoom('main');
        else renderRoomTabs();
      });
      tab.appendChild(close);

      tab.addEventListener('click', () => switchRoom(peer));
      bar.appendChild(tab);
    });
  }

  function openPvt(peerName) {
    if (!currentUser || !peerName || peerName.toLowerCase() === currentUser.name.toLowerCase()) return;
    if (!pvtRooms[peerName]) {
      pvtRooms[peerName] = { messages: [], unread: false };
      socket.emit('getPvtHistory', peerName);
    }
    switchRoom(peerName);
    const panel = $('usersPanel');
    if (panel) panel.classList.remove('open');
  }

  function switchRoom(target) {
    activeRoom = target;
    cancelReply();
    if (target !== 'main' && pvtRooms[target]) {
      pvtRooms[target].unread = false;
    }
    const pinnedBar = $('pinnedNoticeBar') || $('pinnedBar');
    if (pinnedBar) {
      pinnedBar.style.display = (target === 'main' && currentPinnedNotice) ? 'flex' : 'none';
    }
    renderRoomTabs();
    renderMessages();
  }

  // Linkovi i YouTube prepoznavanje
  function formatMessageText(rawText) {
    const safe = escapeHtml(rawText);
    const urlRegex = /(https?:\/\/[^\s<]+)/g;
    let ytId = null;

    const linked = safe.replace(urlRegex, (url) => {
      const ytMatch = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
      if (ytMatch && !ytId) ytId = ytMatch[1];
      return `<a href="${url}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);text-decoration:underline;">${url}</a>`;
    });

    let extra = '';
    if (ytId) {
      extra = `<div class="yt-box"><iframe src="https://www.youtube.com/embed/${ytId}" allowfullscreen loading="lazy"></iframe></div>`;
    }
    return linked + extra;
  }

  function setReply(from, text) {
    replyContext = { from, text: text || '[Medijska poruka]' };
    const bar = $('replyBar');
    const prev = $('replyPreview');
    const inp = $('msgInput');
    if (prev) prev.textContent = `↩️ Odgovor za ${replyContext.from}: ${replyContext.text}`;
    if (bar) bar.style.display = 'flex';
    if (inp) {
      inp.placeholder = `Odgovori korisniku ${replyContext.from}...`;
      inp.focus();
    }
  }

  function cancelReply() {
    replyContext = null;
    const bar = $('replyBar');
    const inp = $('msgInput');
    if (bar) bar.style.display = 'none';
    if (inp) inp.placeholder = 'Napiši poruku...';
  }

  function renderMessages() {
    const box = $('messages');
    if (!box) return;
    box.innerHTML = '';

    const list = activeRoom === 'main' ? mainMessages : (pvtRooms[activeRoom]?.messages || []);
    list.forEach((m) => {
      if (m.from && blockedUsers.has(m.from.toLowerCase())) return;

      const div = document.createElement('div');
      if (m.type === 'system') {
        div.className = 'msg sys';
        div.textContent = m.text;
        box.appendChild(div);
        return;
      }

      const isMine = currentUser && m.from === currentUser.name;
      div.className = 'msg' + (isMine ? ' mine' : '');

      const badge = m.isAdmin ? '👑 ' : m.isMod ? '🛡️ ' : '';
      const head = document.createElement('div');
      head.className = 'msg-head';

      const author = document.createElement('span');
      author.className = 'msg-author';
      author.style.color = m.color || '#38bdf8';
      author.textContent = badge + m.from;
      author.addEventListener('click', () => openPvt(m.from));
      head.appendChild(author);

      const time = document.createElement('span');
      time.className = 'msg-time';
      time.textContent = formatTime(m.time) + (m.edited ? ' (uređeno)' : '');
      head.appendChild(time);

      const tools = document.createElement('div');
      tools.className = 'msg-tools';

      // Odgovor (↩️)
      const btnRep = document.createElement('button');
      btnRep.type = 'button';
      btnRep.className = 'mtool';
      btnRep.title = 'Odgovori';
      btnRep.textContent = '↩️';
      btnRep.addEventListener('click', () => {
        const snippet = m.type === 'text' ? m.text : (m.type === 'image' ? '📷 Slika' : '🎤 Glasovna poruka');
        setReply(m.from, snippet);
      });
      tools.appendChild(btnRep);

      // Uređivanje vlastite tekstualne poruke unutar 60 sekundi (✏️)
      if (isMine && m.type === 'text' && (Date.now() - m.time <= 60000)) {
        const btnEdit = document.createElement('button');
        btnEdit.type = 'button';
        btnEdit.className = 'mtool';
        btnEdit.title = 'Uredi poruku';
        btnEdit.textContent = '✏️';
        btnEdit.addEventListener('click', () => {
          const updated = prompt('Uredi svoju poruku:', m.text);
          if (updated && updated.trim() && updated.trim() !== m.text) {
            socket.emit('editMsg', { id: m.id, newText: updated.trim(), target: activeRoom });
          }
        });
        tools.appendChild(btnEdit);
      }

      // Brisanje poruke u glavnoj sobi (Admin sve, Moderator samo obične korisnike)
      if (activeRoom === 'main' && currentUser && (currentUser.isAdmin || (currentUser.isMod && !m.isAdmin && !m.isMod))) {
        const btnDel = document.createElement('button');
        btnDel.type = 'button';
        btnDel.className = 'mtool';
        btnDel.title = 'Obriši poruku';
        btnDel.textContent = '🗑️';
        btnDel.addEventListener('click', () => {
          socket.emit('deleteMsg', { id: m.id, target: 'main' });
        });
        tools.appendChild(btnDel);
      }

      head.appendChild(tools);
      div.appendChild(head);

      // Citat odgovora
      if (m.replyTo && m.replyTo.from) {
        const q = document.createElement('div');
        q.className = 'reply-quote';
        q.innerHTML = `<strong>${escapeHtml(m.replyTo.from)}:</strong> ${escapeHtml(m.replyTo.text || '')}`;
        div.appendChild(q);
      }

      // Tijelo poruke
      const body = document.createElement('div');
      body.className = 'msg-body';
      if (m.type === 'text') {
        body.innerHTML = formatMessageText(m.text);
      } else if (m.type === 'image') {
        const img = document.createElement('img');
        img.className = 'msg-img';
        img.src = m.image;
        img.alt = 'Slika';
        img.addEventListener('click', () => {
          const lb = $('modalLightbox');
          const lbImg = $('lightboxImg');
          if (lb && lbImg) {
            lbImg.src = m.image;
            lb.style.display = 'flex';
          }
        });
        body.appendChild(img);
      } else if (m.type === 'voice') {
        const aud = document.createElement('audio');
        aud.controls = true;
        aud.preload = 'metadata';
        aud.src = m.audio;
        body.appendChild(aud);
      }
      div.appendChild(body);
      box.appendChild(div);
    });

    box.scrollTop = box.scrollHeight;
  }

  // Popis online korisnika
  function renderUsers() {
    const listEl = $('usersList');
    const countEl = $('onlineCount');
    if (countEl) countEl.textContent = String(onlineUsers.length);
    if (!listEl) return;
    listEl.innerHTML = '';

    onlineUsers.forEach((u) => {
      const item = document.createElement('div');
      item.className = 'u-item';

      const top = document.createElement('div');
      top.className = 'u-top';

      const nameEl = document.createElement('span');
      nameEl.className = 'u-name';
      nameEl.style.color = u.color || '#38bdf8';
      const icon = u.isAdmin ? '👑 ' : u.isMod ? '🛡️ ' : '';
      nameEl.textContent = icon + u.name + (u.isMuted ? ' 🔇' : '');
      nameEl.addEventListener('click', () => openPvt(u.name));
      top.appendChild(nameEl);

      item.appendChild(top);

      if (u.status) {
        const st = document.createElement('div');
        st.className = 'u-status';
        st.textContent = u.status;
        item.appendChild(st);
      }

      // Gumbi za radnje nad drugim korisnicima
      if (currentUser && u.name.toLowerCase() !== currentUser.name.toLowerCase()) {
        const actions = document.createElement('div');
        actions.className = 'u-actions';

        // PVT gumb
        const bPvt = document.createElement('button');
        bPvt.type = 'button';
        bPvt.className = 'ubtn';
        bPvt.textContent = 'PVT';
        bPvt.addEventListener('click', () => openPvt(u.name));
        actions.appendChild(bPvt);

        // Blokiraj / Odblokiraj lokalno (🚫 / ✅)
        const lower = u.name.toLowerCase();
        const isBlocked = blockedUsers.has(lower);
        const bBlock = document.createElement('button');
        bBlock.type = 'button';
        bBlock.className = 'ubtn';
        bBlock.textContent = isBlocked ? '✅ Odblokiraj' : '🚫 Blokiraj';
        bBlock.addEventListener('click', () => {
          if (blockedUsers.has(lower)) blockedUsers.delete(lower);
          else blockedUsers.add(lower);
          localStorage.setItem('bc_blocked', JSON.stringify(Array.from(blockedUsers)));
          renderUsers();
          renderMessages();
        });
        actions.appendChild(bBlock);

        // Moderatorske i Admin kontrole (nikad nad Adminom!)
        const canModerate = !u.isAdmin && (currentUser.isAdmin || (currentUser.isMod && !u.isMod));
        if (canModerate) {
          const bMute = document.createElement('button');
          bMute.type = 'button';
          bMute.className = 'ubtn';
          bMute.textContent = u.isMuted ? 'Unmute' : 'Mute';
          bMute.addEventListener('click', () => socket.emit('modAction', { action: 'mute', targetName: u.name }));
          actions.appendChild(bMute);

          const bKick = document.createElement('button');
          bKick.type = 'button';
          bKick.className = 'ubtn';
          bKick.textContent = 'Kick';
          bKick.addEventListener('click', () => socket.emit('modAction', { action: 'kick', targetName: u.name }));
          actions.appendChild(bKick);
        }

        // Isključivo Admin gumbi (Ban i +Mod/-Mod)
        if (currentUser.isAdmin && !u.isAdmin) {
          const bBan = document.createElement('button');
          bBan.type = 'button';
          bBan.className = 'ubtn';
          bBan.style.color = '#f87171';
          bBan.textContent = 'Ban';
          bBan.addEventListener('click', () => {
            if (confirm(`Trajno blokirati (Ban) korisnika ${u.name}?`)) {
              socket.emit('modAction', { action: 'ban', targetName: u.name });
            }
          });
          actions.appendChild(bBan);

          const bMod = document.createElement('button');
          bMod.type = 'button';
          bMod.className = 'ubtn';
          bMod.style.color = '#38bdf8';
          bMod.textContent = u.isMod ? '-Mod' : '+Mod';
          bMod.addEventListener('click', () => socket.emit('modAction', { action: 'toggleMod', targetName: u.name }));
          actions.appendChild(bMod);
        }

        item.appendChild(actions);
      }

      listEl.appendChild(item);
    });
  }

  // Slanje tekstualne poruke
  function sendTextMessage() {
    const inp = $('msgInput');
    if (!inp) return;
    const text = inp.value.trim();
    if (!text) return;

    if (activeRoom === 'main') {
      socket.emit('pubMsg', { text, replyTo: replyContext });
    } else {
      socket.emit('pvtMsg', { to: activeRoom, text, replyTo: replyContext });
    }
    inp.value = '';
    cancelReply();
    const eBar = $('emojiBar');
    if (eBar) eBar.style.display = 'none';
  }

  // Slanje slike (sažimanje prije slanja)
  function handleImageUpload(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1024;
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
          socket.emit('pubImg', { image: dataUrl, replyTo: replyContext });
        } else {
          socket.emit('pvtImg', { to: activeRoom, image: dataUrl, replyTo: replyContext });
        }
        cancelReply();
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  // Univerzalni WAV koder (16-bit PCM mono) za mobitel i PC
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
    return new Blob([view], { type: 'audio/wav' });
  }

  function downsampleBuffer(buffer, inRate, outRate) {
    if (outRate === inRate) return buffer;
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

  async function toggleVoiceRecord() {
    const btn = $('btnVoice');
    if (!isRecording) {
      try {
        recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        recAudioCtx = new AudioCtx();
        if (recAudioCtx.state === 'suspended') await recAudioCtx.resume();

        const source = recAudioCtx.createMediaStreamSource(recStream);
        recProcessor = recAudioCtx.createScriptProcessor(4096, 1, 1);
        recChunks = [];
        recStartTime = Date.now();

        recProcessor.onaudioprocess = (e) => {
          if (!isRecording) return;
          recChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
        };

        source.connect(recProcessor);
        recProcessor.connect(recAudioCtx.destination);
        isRecording = true;
        if (btn) {
          btn.classList.add('rec-active');
          btn.textContent = '⏹️';
        }
      } catch (err) {
        alert('Nije moguć pristup mikrofonu. Provjerite dozvole preglednika.');
      }
    } else {
      isRecording = false;
      if (btn) {
        btn.classList.remove('rec-active');
        btn.textContent = '🎤';
      }
      const duration = Math.max(1, Math.round((Date.now() - recStartTime) / 1000));
      const inRate = recAudioCtx ? recAudioCtx.sampleRate : 44100;

      if (recProcessor) recProcessor.disconnect();
      if (recStream) recStream.getTracks().forEach((t) => t.stop());
      if (recAudioCtx) recAudioCtx.close();

      let totalLen = 0;
      recChunks.forEach((c) => (totalLen += c.length));
      if (totalLen === 0) return;

      const merged = new Float32Array(totalLen);
      let pos = 0;
      recChunks.forEach((c) => {
        merged.set(c, pos);
        pos += c.length;
      });

      const down = downsampleBuffer(merged, inRate, 16000);
      const wavBlob = encodeWav(down, 16000);
      const reader = new FileReader();
      reader.onloadend = () => {
        const audioData = reader.result;
        if (activeRoom === 'main') {
          socket.emit('pubVoice', { audio: audioData, duration, replyTo: replyContext });
        } else {
          socket.emit('pvtVoice', { to: activeRoom, audio: audioData, duration, replyTo: replyContext });
        }
        cancelReply();
      };
      reader.readAsDataURL(wavBlob);
    }
  }

  // Modali i gumbi zaglavlja
  function initModalsAndActions() {
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = $(btn.dataset.close);
        if (m) m.style.display = 'none';
      });
    });

    const lb = $('modalLightbox');
    if (lb) lb.addEventListener('click', () => (lb.style.display = 'none'));

    const btnToggleUsers = $('btnToggleUsers');
    if (btnToggleUsers) {
      btnToggleUsers.addEventListener('click', () => {
        const p = $('usersPanel');
        if (p) p.classList.toggle('open');
      });
    }

    // Status
    const btnStatus = $('btnStatus');
    if (btnStatus) {
      btnStatus.addEventListener('click', () => {
        const inp = $('inpStatus');
        if (inp && currentUser) inp.value = currentUser.status || '';
        const m = $('modalStatus');
        if (m) m.style.display = 'flex';
      });
    }
    const btnSaveStatus = $('btnSaveStatus');
    if (btnSaveStatus) {
      btnSaveStatus.addEventListener('click', () => {
        const inp = $('inpStatus');
        if (!inp || !currentUser) return;
        currentUser.status = inp.value.trim().slice(0, 40);
        socket.emit('updateProfile', { status: currentUser.status });
        const m = $('modalStatus');
        if (m) m.style.display = 'none';
      });
    }

    // Promjena boje
    const btnColor = $('btnColor');
    if (btnColor) {
      btnColor.addEventListener('click', () => {
        if (!currentUser) return;
        renderColorGrid('modalColors', currentUser.color, (col) => {
          currentUser.color = col;
          updateRoleUI();
          socket.emit('updateProfile', { color: col });
          const m = $('modalColor');
          if (m) m.style.display = 'none';
        });
        const m = $('modalColor');
        if (m) m.style.display = 'flex';
      });
    }

    // Prikvačena obavijest
    const btnPin = $('btnPinNotice') || $('btnPin');
    if (btnPin) {
      btnPin.addEventListener('click', () => {
        const inp = $('inpPinNotice') || $('inpPin');
        if (inp) inp.value = currentPinnedNotice || '';
        const m = $('pinModal') || $('modalPin');
        if (m) m.style.display = 'flex';
      });
    }
    const btnSavePin = $('btnSavePin');
    if (btnSavePin) {
      btnSavePin.addEventListener('click', () => {
        const inp = $('inpPinNotice') || $('inpPin');
        const txt = inp ? inp.value.trim() : '';
        socket.emit('setPinnedNotice', txt);
        const m = $('pinModal') || $('modalPin');
        if (m) m.style.display = 'none';
      });
    }
    const btnDeletePin = $('btnDeletePin');
    if (btnDeletePin) {
      btnDeletePin.addEventListener('click', () => {
        socket.emit('setPinnedNotice', '');
        const m = $('pinModal') || $('modalPin');
        if (m) m.style.display = 'none';
      });
    }
    const btnUnpin = $('btnUnpin');
    if (btnUnpin) {
      btnUnpin.addEventListener('click', () => {
        socket.emit('setPinnedNotice', '');
      });
    }

    // Očisti sobu (Admin)
    const btnClear = $('btnClear');
    if (btnClear) {
      btnClear.addEventListener('click', () => {
        if (confirm('Obrisati sve poruke u glavnoj sobi?')) {
          socket.emit('clearRoom');
        }
      });
    }

    // Admin Panel
    const btnAdmin = $('btnAdmin');
    if (btnAdmin) {
      btnAdmin.addEventListener('click', () => {
        const m = $('modalAdmin');
        if (m) m.style.display = 'flex';
      });
    }
    const btnChangeAdminPass = $('btnChangeAdminPass');
    if (btnChangeAdminPass) {
      btnChangeAdminPass.addEventListener('click', () => {
        const inp = $('inpNewAdminPass');
        if (!inp || inp.value.trim().length < 4) {
          alert('Nova lozinka mora imati najmanje 4 znaka.');
          return;
        }
        socket.emit('adminAction', { type: 'changeAdminPass', value: inp.value.trim() });
        inp.value = '';
      });
    }

    // Odjava
    const btnLogout = $('btnLogout');
    if (btnLogout) {
      btnLogout.addEventListener('click', () => {
        location.reload();
      });
    }

    // Slanje poruka, slika i glasovnih
    const btnSend = $('btnSend');
    const msgInput = $('msgInput');
    if (btnSend) btnSend.addEventListener('click', sendTextMessage);
    if (msgInput) {
      msgInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') sendTextMessage();
      });
    }

    const btnCancelReply = $('btnCancelReply');
    if (btnCancelReply) btnCancelReply.addEventListener('click', cancelReply);

    const btnImg = $('btnImg');
    const fileImg = $('fileImg');
    if (btnImg && fileImg) {
      btnImg.addEventListener('click', () => fileImg.click());
      fileImg.addEventListener('change', (e) => {
        if (e.target.files && e.target.files[0]) {
          handleImageUpload(e.target.files[0]);
          e.target.value = '';
        }
      });
    }

    const btnVoice = $('btnVoice');
    if (btnVoice) btnVoice.addEventListener('click', toggleVoiceRecord);
  }

  // Socket događaji
  socket.on('connect', () => {
    const st = $('connStatus');
    if (st) {
      st.textContent = '● Povezano sa serverom';
      st.style.color = '#4ade80';
    }
    if (currentUser && lastJoinPayload) {
      socket.emit('resume', { ...lastJoinPayload, color: currentUser.color, status: currentUser.status });
    }
  });

  socket.on('disconnect', () => {
    const st = $('connStatus');
    if (st) {
      st.textContent = '● Ponovno povezivanje...';
      st.style.color = '#facc15';
    }
  });

  socket.on('authError', (msg) => {
    const err = $('loginError');
    if (err) err.textContent = msg || 'Greška pri prijavi.';
  });

  socket.on('joinSuccess', ({ user, pinnedNotice, history }) => {
    currentUser = user;
    mainMessages = Array.isArray(history) ? history : [];

    const loginSc = $('loginScreen');
    const chatSc = $('chatScreen');
    if (loginSc) loginSc.style.display = 'none';
    if (chatSc) chatSc.style.display = 'flex';

    updateRoleUI();
    applyPinnedNotice(pinnedNotice);
    renderRoomTabs();
    renderMessages();
  });

  socket.on('pinnedNotice', (notice) => {
    applyPinnedNotice(notice);
  });

  socket.on('userList', (list) => {
    onlineUsers = Array.isArray(list) ? list : [];
    renderUsers();
  });

  socket.on('mainMsg', (msg) => {
    mainMessages.push(msg);
    if (mainMessages.length > 100) mainMessages.shift();
    if (activeRoom === 'main') renderMessages();
  });

  socket.on('pvtHistory', ({ peer, messages }) => {
    if (!pvtRooms[peer]) pvtRooms[peer] = { messages: [], unread: false };
    pvtRooms[peer].messages = Array.isArray(messages) ? messages : [];
    if (activeRoom === peer) renderMessages();
  });

  socket.on('pvtMsg', ({ peer, msg }) => {
    if (!pvtRooms[peer]) {
      pvtRooms[peer] = { messages: [], unread: activeRoom !== peer };
    }
    pvtRooms[peer].messages.push(msg);
    if (activeRoom === peer) {
      renderMessages();
    } else {
      pvtRooms[peer].unread = true;
      renderRoomTabs();
    }
  });

  socket.on('msgEdited', ({ target, id, text }) => {
    if (target === 'main') {
      const m = mainMessages.find((x) => x.id === id);
      if (m) {
        m.text = text;
        m.edited = true;
      }
      if (activeRoom === 'main') renderMessages();
    } else if (pvtRooms[target]) {
      const m = pvtRooms[target].messages.find((x) => x.id === id);
      if (m) {
        m.text = text;
        m.edited = true;
      }
      if (activeRoom === target) renderMessages();
    }
  });

  socket.on('msgDeleted', ({ target, id }) => {
    if (target === 'main') {
      mainMessages = mainMessages.filter((x) => x.id !== id);
      if (activeRoom === 'main') renderMessages();
    }
  });

  socket.on('roomCleared', () => {
    mainMessages = [];
    if (activeRoom === 'main') renderMessages();
  });

  socket.on('roleUpdated', ({ isAdmin, isMod }) => {
    if (!currentUser) return;
    currentUser.isAdmin = !!isAdmin;
    currentUser.isMod = !!isMod;
    updateRoleUI();
    renderUsers();
    renderMessages();
  });

  socket.on('adminData', ({ registeredUsers, bannedNames, bannedIps }) => {
    const regBox = $('adminRegList');
    if (regBox) {
      regBox.innerHTML = '';
      if (!registeredUsers || registeredUsers.length === 0) {
        regBox.textContent = 'Nema registriranih korisnika.';
      } else {
        registeredUsers.forEach((r) => {
          const row = document.createElement('div');
          row.style.display = 'flex';
          row.style.justifyContent = 'space-between';
          row.style.alignItems = 'center';
          row.style.background = 'var(--panel-dark)';
          row.style.padding = '6px 8px';
          row.style.borderRadius = '8px';

          const lbl = document.createElement('span');
          lbl.textContent = (r.isMod ? '🛡️ ' : '') + r.name;
          row.appendChild(lbl);

          const btns = document.createElement('div');
          btns.style.display = 'flex';
          btns.style.gap = '4px';

          const bMod = document.createElement('button');
          bMod.type = 'button';
          bMod.className = 'ubtn';
          bMod.textContent = r.isMod ? '-Mod' : '+Mod';
          bMod.addEventListener('click', () => socket.emit('modAction', { action: 'toggleMod', targetName: r.name }));
          btns.appendChild(bMod);

          const bDel = document.createElement('button');
          bDel.type = 'button';
          bDel.className = 'ubtn';
          bDel.style.color = '#f87171';
          bDel.textContent = 'Obriši';
          bDel.addEventListener('click', () => socket.emit('adminAction', { type: 'deleteReg', value: r.name }));
          btns.appendChild(bDel);

          row.appendChild(btns);
          regBox.appendChild(row);
        });
      }
    }

    const banBox = $('adminBanList');
    if (banBox) {
      banBox.innerHTML = '';
      const allBans = [
        ...(bannedNames || []).map((n) => ({ type: 'unbanName', val: n, label: 'Nadimak: ' + n })),
        ...(bannedIps || []).map((i) => ({ type: 'unbanIp', val: i, label: 'IP: ' + i }))
      ];
      if (allBans.length === 0) {
        banBox.textContent = 'Nema blokiranih korisnika.';
      } else {
        allBans.forEach((b) => {
          const row = document.createElement('div');
          row.style.display = 'flex';
          row.style.justifyContent = 'space-between';
          row.style.alignItems = 'center';
          row.style.background = 'var(--panel-dark)';
          row.style.padding = '6px 8px';
          row.style.borderRadius = '8px';

          const lbl = document.createElement('span');
          lbl.textContent = b.label;
          row.appendChild(lbl);

          const bUnban = document.createElement('button');
          bUnban.type = 'button';
          bUnban.className = 'ubtn';
          bUnban.textContent = 'Unban';
          bUnban.addEventListener('click', () => socket.emit('adminAction', { type: b.type, value: b.val }));
          row.appendChild(bUnban);

          banBox.appendChild(row);
        });
      }
    }
  });

  socket.on('sysNotice', (text) => {
    alert(text);
  });

  socket.on('forceDisconnect', (reason) => {
    alert(reason || 'Veza je prekinuta.');
    location.reload();
  });

  // Pokretanje aplikacije
  window.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initLoginScreen();
    initEmojis();
    initModalsAndActions();
  });
})();
