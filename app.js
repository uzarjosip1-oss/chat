(() => {
  'use strict';

  const COLORS = [
    '#38bdf8', '#4ade80', '#facc15', '#fb923c', '#f87171', '#f472b6',
    '#c084fc', '#818cf8', '#2dd4bf', '#a3e635', '#fbbf24', '#f97316',
    '#ef4444', '#ec4899', '#a855f7', '#6366f1', '#14b8a6', '#e2e8f0'
  ];

  const EMOJIS = [
    '😀','😂','🤣','😊','😍','😘','😎','🤔','🙄','😢',
    '😭','😡','🤯','🥳','😴','🤒','😇','😈','👻','💀',
    '👍','👎','👏','🙌','🤝','🙏','💪','✌️','🤞','🤟',
    '❤️','🧡','💛','💚','💙','💜','🖤','💔','🔥','✨',
    '🎉','🎶','🎵','🎤','🎧','📷','⚽','🏀','🍺','☕',
    '🍕','🍔','🚗','✈️','🇭🇷','🇧🇦','🇷🇸','🇸🇮','🇲🇪','🇲🇰'
  ];

  const socket = io({
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000
  });

  const state = {
    mode: 'guest',
    selectedColor: localStorage.getItem('bc_color') || COLORS[0],
    me: null,
    activeRoom: 'main',
    rooms: { main: [] },
    unread: {},
    users: [],
    blocked: new Set(JSON.parse(localStorage.getItem('bc_blocked') || '[]')),
    replyTo: null,
    editingMsg: null,
    pinnedNotice: '',
    lastAuth: null,
    isRecording: false,
    recStream: null,
    recAudioCtx: null,
    recProcessor: null,
    recChunks: [],
    recStartTime: 0,
    recTimer: null
  };

  const $ = (id) => document.getElementById(id);

  function saveBlocked() {
    try {
      localStorage.setItem('bc_blocked', JSON.stringify(Array.from(state.blocked)));
    } catch (_) {}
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

  function applyPinnedNotice(raw) {
    const clean = extractNoticeText(raw);
    state.pinnedNotice = clean;
    const bar = $('pinnedBar');
    const txt = $('pinnedText');
    if (!bar || !txt) return;
    if (clean) {
      txt.textContent = clean;
      bar.style.display = 'flex';
    } else {
      txt.textContent = '';
      bar.style.display = 'none';
    }
  }

  function renderColorGrid(containerId, currentColor, onSelect) {
    const box = $(containerId);
    if (!box) return;
    box.innerHTML = '';
    COLORS.forEach((hex) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch' + (hex.toLowerCase() === String(currentColor).toLowerCase() ? ' active' : '');
      btn.style.backgroundColor = hex;
      btn.title = hex;
      btn.addEventListener('click', () => {
        onSelect(hex);
        renderColorGrid(containerId, hex, onSelect);
      });
      box.appendChild(btn);
    });
  }

  function updatePassVisibility() {
    const inpNick = $('inpNick');
    const passField = $('passField');
    const passLabel = $('passLabel');
    if (!inpNick || !passField) return;
    const isAdminName = inpNick.value.trim().toLowerCase() === 'admin';
    if (isAdminName || state.mode === 'login' || state.mode === 'register') {
      passField.style.display = 'block';
      if (passLabel) {
        passLabel.textContent = isAdminName ? 'Admin lozinka' : 'Lozinka';
      }
    } else {
      passField.style.display = 'none';
    }
  }

  function showScreen(screen) {
    const login = $('loginScreen');
    const chat = $('chatScreen');
    if (screen === 'chat') {
      if (login) login.style.display = 'none';
      if (chat) chat.style.display = 'flex';
    } else {
      if (chat) chat.style.display = 'none';
      if (login) login.style.display = 'flex';
    }
  }

  function openModal(id) {
    const el = $(id);
    if (el) el.style.display = 'flex';
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.style.display = 'none';
  }

  function updateRoleUI() {
    if (!state.me) return;
    const badge = $('meBadge');
    if (badge) {
      const icon = state.me.isAdmin ? '👑 ' : state.me.isMod ? '🛡️ ' : '';
      badge.textContent = icon + state.me.name;
      badge.style.color = state.me.color || '#38bdf8';
    }
    document.querySelectorAll('.admin-only').forEach((el) => {
      el.style.display = state.me.isAdmin ? 'inline-flex' : 'none';
    });
    document.querySelectorAll('.mod-only').forEach((el) => {
      el.style.display = (state.me.isAdmin || state.me.isMod) ? 'inline-flex' : 'none';
    });
  }

  function ensureRoom(roomId) {
    if (!state.rooms[roomId]) state.rooms[roomId] = [];
  }

  function renderRoomTabs() {
    const bar = $('roomTabs');
    if (!bar) return;
    bar.innerHTML = '';

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'rtab' + (state.activeRoom === 'main' ? ' active' : '') + (state.unread.main ? ' unread' : '');
    mainBtn.textContent = '🏠 Glavna soba';
    mainBtn.addEventListener('click', () => switchRoom('main'));
    bar.appendChild(mainBtn);

    Object.keys(state.rooms).forEach((roomId) => {
      if (roomId === 'main') return;
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'rtab' + (state.activeRoom === roomId ? ' active' : '') + (state.unread[roomId] ? ' unread' : '');

      const label = document.createElement('span');
      label.textContent = '💬 ' + roomId;
      tab.appendChild(label);

      const closeBtn = document.createElement('span');
      closeBtn.className = 'rtab-close';
      closeBtn.textContent = '✕';
      closeBtn.title = 'Zatvori PVT';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        delete state.rooms[roomId];
        delete state.unread[roomId];
        if (state.activeRoom === roomId) switchRoom('main');
        else renderRoomTabs();
      });
      tab.appendChild(closeBtn);

      tab.addEventListener('click', () => switchRoom(roomId));
      bar.appendChild(tab);
    });
  }

  function switchRoom(roomId) {
    ensureRoom(roomId);
    state.activeRoom = roomId;
    delete state.unread[roomId];
    cancelReplyOrEdit();
    renderRoomTabs();
    renderMessages();
    if (roomId !== 'main' && state.rooms[roomId].length === 0) {
      socket.emit('getPvtHistory', roomId);
    }
  }

  function openPvt(peerName) {
    if (!peerName || !state.me || peerName.toLowerCase() === state.me.name.toLowerCase()) return;
    ensureRoom(peerName);
    switchRoom(peerName);
    const up = $('usersPanel');
    if (up) up.classList.remove('open');
  }

  function formatRichText(text) {
    let html = escapeHtml(text);
    const ytMatch = text.match(/(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    html = html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer" style="color:var(--accent);text-decoration:underline;">$1</a>');
    if (ytMatch && ytMatch[1]) {
      const vid = ytMatch[1];
      html += `<div class="yt-box"><iframe src="https://www.youtube.com/embed/${vid}" allowfullscreen loading="lazy"></iframe></div>`;
    }
    return html;
  }

  function setReply(msg) {
    state.editingMsg = null;
    const previewText = msg.type === 'image' ? '📷 Slika' : msg.type === 'voice' ? '🎤 Glasovna poruka' : (msg.text || '');
    state.replyTo = { from: msg.from, text: previewText.slice(0, 120) };
    const bar = $('replyBar');
    const prev = $('replyPreview');
    const inp = $('msgInput');
    if (prev) prev.textContent = `↩️ Odgovor za ${msg.from}: "${state.replyTo.text}"`;
    if (bar) bar.style.display = 'flex';
    if (inp) inp.focus();
  }

  function startEdit(msg) {
    if (!msg || msg.type !== 'text') return;
    state.replyTo = null;
    state.editingMsg = { id: msg.id, target: state.activeRoom };
    const bar = $('replyBar');
    const prev = $('replyPreview');
    const inp = $('msgInput');
    if (prev) prev.textContent = `✏️ Uređivanje poruke...`;
    if (bar) bar.style.display = 'flex';
    if (inp) {
      inp.value = msg.text;
      inp.focus();
    }
  }

  function cancelReplyOrEdit() {
    state.replyTo = null;
    state.editingMsg = null;
    const bar = $('replyBar');
    const prev = $('replyPreview');
    if (prev) prev.textContent = '';
    if (bar) bar.style.display = 'none';
  }

  function buildMsgElement(msg) {
    if (msg.type === 'system') {
      const div = document.createElement('div');
      div.className = 'msg sys';
      div.textContent = msg.text;
      return div;
    }

    if (msg.from && state.blocked.has(msg.from.toLowerCase())) {
      return null;
    }

    const isMine = state.me && msg.from && msg.from.toLowerCase() === state.me.name.toLowerCase();
    const div = document.createElement('div');
    div.className = 'msg' + (isMine ? ' mine' : '');
    div.dataset.id = msg.id || '';

    const head = document.createElement('div');
    head.className = 'msg-head';

    const author = document.createElement('span');
    author.className = 'msg-author';
    author.style.color = msg.color || '#38bdf8';
    const roleIcon = msg.isAdmin ? '👑 ' : msg.isMod ? '🛡️ ' : '';
    author.textContent = roleIcon + (msg.from || 'Nepoznato');
    if (!isMine && msg.from) {
      author.title = 'Klikni za privatni razgovor (PVT)';
      author.addEventListener('click', () => openPvt(msg.from));
    }
    head.appendChild(author);

    const timeEl = document.createElement('span');
    timeEl.className = 'msg-time';
    timeEl.textContent = formatTime(msg.time) + (msg.edited ? ' (uređeno)' : '');
    head.appendChild(timeEl);

    const tools = document.createElement('div');
    tools.className = 'msg-tools';

    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'mtool';
    replyBtn.textContent = '↩️';
    replyBtn.title = 'Odgovori';
    replyBtn.addEventListener('click', () => setReply(msg));
    tools.appendChild(replyBtn);

    if (isMine && msg.type === 'text' && (Date.now() - (msg.time || 0) < 60000)) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mtool';
      editBtn.textContent = '✏️';
      editBtn.title = 'Uredi poruku (unutar 60s)';
      editBtn.addEventListener('click', () => startEdit(msg));
      tools.appendChild(editBtn);
    }

    const canDelete = state.me && state.activeRoom === 'main' && (
      state.me.isAdmin ||
      (state.me.isMod && !msg.isAdmin && !msg.isMod)
    );
    if (canDelete && msg.id) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mtool';
      delBtn.textContent = '🗑️';
      delBtn.title = 'Obriši poruku';
      delBtn.addEventListener('click', () => {
        socket.emit('deleteMsg', { id: msg.id, target: 'main' });
      });
      tools.appendChild(delBtn);
    }

    head.appendChild(tools);
    div.appendChild(head);

    if (msg.replyTo && msg.replyTo.from) {
      const q = document.createElement('div');
      q.className = 'reply-quote';
      q.textContent = `↩️ ${msg.replyTo.from}: ${msg.replyTo.text || ''}`;
      div.appendChild(q);
    }

    const body = document.createElement('div');
    body.className = 'msg-body';

    if (msg.type === 'image' && msg.image) {
      const img = document.createElement('img');
      img.className = 'msg-img';
      img.src = msg.image;
      img.alt = 'Slika';
      img.addEventListener('click', () => {
        const lbImg = $('lightboxImg');
        if (lbImg) lbImg.src = msg.image;
        openModal('modalLightbox');
      });
      body.appendChild(img);
    } else if (msg.type === 'voice' && msg.audio) {
      const label = document.createElement('div');
      label.style.fontSize = '12px';
      label.style.color = 'var(--muted)';
      label.textContent = `🎤 Glasovna poruka (${msg.duration || 1}s)`;
      body.appendChild(label);

      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = msg.audio;
      body.appendChild(audio);
    } else {
      body.innerHTML = formatRichText(msg.text || '');
    }

    div.appendChild(body);
    return div;
  }

  function renderMessages() {
    const box = $('messages');
    if (!box) return;
    box.innerHTML = '';
    const list = state.rooms[state.activeRoom] || [];
    list.forEach((m) => {
      const el = buildMsgElement(m);
      if (el) box.appendChild(el);
    });
    box.scrollTop = box.scrollHeight;
  }

  function appendMessage(roomId, msg) {
    ensureRoom(roomId);
    state.rooms[roomId].push(msg);
    if (state.rooms[roomId].length > 150) state.rooms[roomId].shift();

    if (state.activeRoom === roomId) {
      const box = $('messages');
      if (box) {
        const el = buildMsgElement(msg);
        if (el) {
          box.appendChild(el);
          box.scrollTop = box.scrollHeight;
        }
      }
    } else {
      state.unread[roomId] = true;
      renderRoomTabs();
    }
  }

  function renderUsers() {
    const listEl = $('usersList');
    const countEl = $('onlineCount');
    if (countEl) countEl.textContent = String(state.users.length);
    if (!listEl) return;
    listEl.innerHTML = '';

    state.users.forEach((u) => {
      const isMe = state.me && u.name.toLowerCase() === state.me.name.toLowerCase();
      const lower = u.name.toLowerCase();
      const isBlocked = state.blocked.has(lower);

      const item = document.createElement('div');
      item.className = 'u-item';

      const top = document.createElement('div');
      top.className = 'u-top';

      const nameEl = document.createElement('span');
      nameEl.className = 'u-name';
      nameEl.style.color = u.color || '#38bdf8';
      const icon = u.isAdmin ? '👑 ' : u.isMod ? '🛡️ ' : '';
      nameEl.textContent = icon + u.name + (u.isMuted ? ' 🔇' : '');
      if (!isMe) {
        nameEl.title = 'Otvori privatni razgovor (PVT)';
        nameEl.addEventListener('click', () => openPvt(u.name));
      }
      top.appendChild(nameEl);
      item.appendChild(top);

      if (u.status) {
        const st = document.createElement('div');
        st.className = 'u-status';
        st.textContent = u.status;
        item.appendChild(st);
      }

      if (!isMe && state.me) {
        const acts = document.createElement('div');
        acts.className = 'u-actions';

        const pvtBtn = document.createElement('button');
        pvtBtn.type = 'button';
        pvtBtn.className = 'ubtn';
        pvtBtn.textContent = 'PVT';
        pvtBtn.addEventListener('click', () => openPvt(u.name));
        acts.appendChild(pvtBtn);

        const blkBtn = document.createElement('button');
        blkBtn.type = 'button';
        blkBtn.className = 'ubtn';
        blkBtn.textContent = isBlocked ? '✅ Odblokiraj' : '🚫 Blokiraj';
        blkBtn.addEventListener('click', () => {
          if (state.blocked.has(lower)) state.blocked.delete(lower);
          else state.blocked.add(lower);
          saveBlocked();
          renderUsers();
          renderMessages();
        });
        acts.appendChild(blkBtn);

        const canModTarget = !u.isAdmin && (state.me.isAdmin || (state.me.isMod && !u.isMod));
        if (canModTarget) {
          const muteBtn = document.createElement('button');
          muteBtn.type = 'button';
          muteBtn.className = 'ubtn';
          muteBtn.textContent = u.isMuted ? 'Unmute' : 'Mute';
          muteBtn.addEventListener('click', () => socket.emit('modAction', { action: 'mute', targetName: u.name }));
          acts.appendChild(muteBtn);

          const kickBtn = document.createElement('button');
          kickBtn.type = 'button';
          kickBtn.className = 'ubtn';
          kickBtn.textContent = 'Kick';
          kickBtn.addEventListener('click', () => socket.emit('modAction', { action: 'kick', targetName: u.name }));
          acts.appendChild(kickBtn);
        }

        if (state.me.isAdmin && !u.isAdmin) {
          const banBtn = document.createElement('button');
          banBtn.type = 'button';
          banBtn.className = 'ubtn';
          banBtn.textContent = 'Ban';
          banBtn.addEventListener('click', () => socket.emit('modAction', { action: 'ban', targetName: u.name }));
          acts.appendChild(banBtn);

          const modBtn = document.createElement('button');
          modBtn.type = 'button';
          modBtn.className = 'ubtn';
          modBtn.textContent = u.isMod ? '-Mod' : '+Mod';
          modBtn.addEventListener('click', () => socket.emit('modAction', { action: 'toggleMod', targetName: u.name }));
          acts.appendChild(modBtn);
        }

        item.appendChild(acts);
      }

      listEl.appendChild(item);
    });
  }

  function triggerJoin() {
    const inpNick = $('inpNick');
    const inpPass = $('inpPass');
    const errEl = $('loginError');
    if (errEl) errEl.textContent = '';

    const name = inpNick ? inpNick.value.trim() : '';
    const password = inpPass ? inpPass.value : '';
    if (!name) {
      if (errEl) errEl.textContent = 'Upišite nadimak.';
      return;
    }

    const payload = {
      mode: state.mode,
      name,
      password,
      color: state.selectedColor,
      status: localStorage.getItem('bc_status') || ''
    };
    state.lastAuth = payload;
    socket.emit('join', payload);
  }

  function sendCurrentMessage() {
    const inp = $('msgInput');
    if (!inp) return;
    const text = inp.value.trim();
    if (!text) return;

    if (state.editingMsg) {
      socket.emit('editMsg', {
        id: state.editingMsg.id,
        newText: text,
        target: state.editingMsg.target
      });
      inp.value = '';
      cancelReplyOrEdit();
      return;
    }

    if (state.activeRoom === 'main') {
      socket.emit('pubMsg', { text, replyTo: state.replyTo });
    } else {
      socket.emit('pvtMsg', { to: state.activeRoom, text, replyTo: state.replyTo });
    }

    inp.value = '';
    cancelReplyOrEdit();
  }

  // Univerzalni 16 kHz mono WAV snimač (radi na mobitelu i PC-u)
  function encodeWav16k(samples, sampleRate) {
    const targetRate = 16000;
    const ratio = sampleRate / targetRate;
    const newLen = Math.max(1, Math.round(samples.length / ratio));
    const downsampled = new Float32Array(newLen);
    for (let i = 0; i < newLen; i++) {
      const idx = Math.min(samples.length - 1, Math.floor(i * ratio));
      downsampled[i] = samples[idx];
    }

    const buffer = new ArrayBuffer(44 + downsampled.length * 2);
    const view = new DataView(buffer);
    const writeStr = (offset, s) => {
      for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + downsampled.length * 2, true);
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
    view.setUint32(40, downsampled.length * 2, true);

    let offset = 44;
    for (let i = 0; i < downsampled.length; i++, offset += 2) {
      const s = Math.max(-1, Math.min(1, downsampled[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }

    const bytes = new Uint8Array(buffer);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return 'data:audio/wav;base64,' + btoa(bin);
  }

  async function toggleVoiceRecording() {
    const btn = $('btnVoice');
    if (!state.isRecording) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const audioCtx = new AudioCtx();
        if (audioCtx.state === 'suspended') await audioCtx.resume();

        const source = audioCtx.createMediaStreamSource(stream);
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        state.recChunks = [];

        processor.onaudioprocess = (e) => {
          if (!state.isRecording) return;
          const input = e.inputBuffer.getChannelData(0);
          state.recChunks.push(new Float32Array(input));
        };

        source.connect(processor);
        processor.connect(audioCtx.destination);

        state.recStream = stream;
        state.recAudioCtx = audioCtx;
        state.recProcessor = processor;
        state.recStartTime = Date.now();
        state.isRecording = true;

        if (btn) {
          btn.classList.add('rec-active');
          btn.textContent = '⏹️';
        }

        state.recTimer = setTimeout(() => {
          if (state.isRecording) toggleVoiceRecording();
        }, 45000);
      } catch (err) {
        alert('Mikrofon nije dostupan ili nije dopušten u pregledniku.');
      }
    } else {
      state.isRecording = false;
      clearTimeout(state.recTimer);
      if (btn) {
        btn.classList.remove('rec-active');
        btn.textContent = '🎤';
      }

      const duration = Math.max(1, Math.round((Date.now() - state.recStartTime) / 1000));
      const sampleRate = state.recAudioCtx ? state.recAudioCtx.sampleRate : 44100;

      try {
        if (state.recProcessor) state.recProcessor.disconnect();
        if (state.recStream) state.recStream.getTracks().forEach((t) => t.stop());
        if (state.recAudioCtx) await state.recAudioCtx.close();
      } catch (_) {}

      let totalLen = 0;
      state.recChunks.forEach((c) => { totalLen += c.length; });
      if (totalLen > 1000) {
        const merged = new Float32Array(totalLen);
        let pos = 0;
        state.recChunks.forEach((c) => {
          merged.set(c, pos);
          pos += c.length;
        });
        const wavDataUrl = encodeWav16k(merged, sampleRate);
        if (state.activeRoom === 'main') {
          socket.emit('pubVoice', { audio: wavDataUrl, duration, replyTo: state.replyTo });
        } else {
          socket.emit('pvtVoice', { to: state.activeRoom, audio: wavDataUrl, duration, replyTo: state.replyTo });
        }
        cancelReplyOrEdit();
      }
      state.recChunks = [];
    }
  }

  function handleImageUpload(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 960;
        let w = img.width;
        let h = img.height;
        if (w > maxSide || h > maxSide) {
          if (w > h) {
            h = Math.round((h * maxSide) / w);
            w = maxSide;
          } else {
            w = Math.round((w * maxSide) / h);
            h = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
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
        cancelReplyOrEdit();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function initUI() {
    // Tema
    if (localStorage.getItem('bc_theme') === 'light') {
      document.body.classList.add('light');
    }

    // Boje na ulazu
    renderColorGrid('loginColors', state.selectedColor, (hex) => {
      state.selectedColor = hex;
      localStorage.setItem('bc_color', hex);
    });

    // Tabovi prijave
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.mode = btn.dataset.mode || 'guest';
        updatePassVisibility();
      });
    });

    const inpNick = $('inpNick');
    const inpPass = $('inpPass');
    if (inpNick) {
      inpNick.addEventListener('input', updatePassVisibility);
      inpNick.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') triggerJoin();
      });
    }
    if (inpPass) {
      inpPass.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') triggerJoin();
      });
    }
    const btnEnter = $('btnEnter');
    if (btnEnter) btnEnter.addEventListener('click', triggerJoin);

    updatePassVisibility();

    // Emotikoni
    const emojiBar = $('emojiBar');
    if (emojiBar) {
      EMOJIS.forEach((emo) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'emo-btn';
        b.textContent = emo;
        b.addEventListener('click', () => {
          const inp = $('msgInput');
          if (inp) {
            inp.value += emo;
            inp.focus();
          }
        });
        emojiBar.appendChild(b);
      });
    }

    // Kontrole chata
    $('btnEmoji')?.addEventListener('click', () => {
      const bar = $('emojiBar');
      if (bar) bar.style.display = bar.style.display === 'flex' ? 'none' : 'flex';
    });

    $('btnImg')?.addEventListener('click', () => $('fileImg')?.click());
    $('fileImg')?.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        handleImageUpload(e.target.files[0]);
        e.target.value = '';
      }
    });

    $('btnVoice')?.addEventListener('click', toggleVoiceRecording);
    $('btnSend')?.addEventListener('click', sendCurrentMessage);
    $('msgInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendCurrentMessage();
    });
    $('btnCancelReply')?.addEventListener('click', cancelReplyOrEdit);

    $('btnToggleUsers')?.addEventListener('click', () => {
      $('usersPanel')?.classList.toggle('open');
    });

    $('btnTheme')?.addEventListener('click', () => {
      document.body.classList.toggle('light');
      localStorage.setItem('bc_theme', document.body.classList.contains('light') ? 'light' : 'dark');
    });

    $('btnStatus')?.addEventListener('click', () => {
      const inp = $('inpStatus');
      if (inp && state.me) inp.value = state.me.status || '';
      openModal('modalStatus');
    });

    $('btnSaveStatus')?.addEventListener('click', () => {
      const val = $('inpStatus')?.value.trim() || '';
      localStorage.setItem('bc_status', val);
      if (state.me) state.me.status = val;
      socket.emit('updateProfile', { status: val });
      closeModal('modalStatus');
    });

    $('btnColor')?.addEventListener('click', () => {
      renderColorGrid('modalColors', state.me ? state.me.color : state.selectedColor, (hex) => {
        state.selectedColor = hex;
        localStorage.setItem('bc_color', hex);
        if (state.me) {
          state.me.color = hex;
          updateRoleUI();
        }
        socket.emit('updateProfile', { color: hex });
        closeModal('modalColor');
      });
      openModal('modalColor');
    });

    $('btnPin')?.addEventListener('click', () => {
      const inp = $('inpPin');
      if (inp) inp.value = state.pinnedNotice || '';
      openModal('modalPin');
    });

    $('btnSavePin')?.addEventListener('click', () => {
      const val = $('inpPin')?.value.trim() || '';
      socket.emit('setPinnedNotice', val);
      closeModal('modalPin');
    });

    $('btnDeletePin')?.addEventListener('click', () => {
      socket.emit('setPinnedNotice', '');
      closeModal('modalPin');
    });

    $('btnUnpin')?.addEventListener('click', () => {
      socket.emit('setPinnedNotice', '');
    });

    $('btnClear')?.addEventListener('click', () => {
      if (confirm('Očistiti sve poruke u glavnoj sobi?')) {
        socket.emit('clearRoom');
      }
    });

    $('btnAdmin')?.addEventListener('click', () => openModal('modalAdmin'));

    $('btnChangeAdminPass')?.addEventListener('click', () => {
      const val = $('inpNewAdminPass')?.value.trim() || '';
      if (val.length < 4) {
        alert('Nova lozinka mora imati najmanje 4 znaka.');
        return;
      }
      socket.emit('adminAction', { type: 'changeAdminPass', value: val });
      $('inpNewAdminPass').value = '';
    });

    $('btnLogout')?.addEventListener('click', () => {
      state.me = null;
      state.lastAuth = null;
      location.reload();
    });

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });

    $('modalLightbox')?.addEventListener('click', () => closeModal('modalLightbox'));
  }

  // Socket događaji
  socket.on('connect', () => {
    const pill = $('connStatus');
    if (pill) {
      pill.textContent = '● Povezano sa serverom';
      pill.style.color = '#4ade80';
    }
    if (state.me && state.lastAuth) {
      socket.emit('resume', state.lastAuth);
    }
  });

  socket.on('disconnect', () => {
    const pill = $('connStatus');
    if (pill) {
      pill.textContent = '● Ponovno povezivanje...';
      pill.style.color = '#facc15';
    }
  });

  socket.on('authError', (msg) => {
    const errEl = $('loginError');
    if (errEl) errEl.textContent = msg || 'Greška pri prijavi.';
  });

  socket.on('joinSuccess', ({ user, pinnedNotice, history }) => {
    state.me = user;
    state.rooms = { main: Array.isArray(history) ? history : [] };
    state.activeRoom = 'main';
    state.unread = {};
    applyPinnedNotice(pinnedNotice);
    updateRoleUI();
    renderRoomTabs();
    renderMessages();
    showScreen('chat');
  });

  socket.on('pinnedNotice', (notice) => {
    applyPinnedNotice(notice);
  });

  socket.on('userList', (list) => {
    state.users = Array.isArray(list) ? list : [];
    renderUsers();
  });

  socket.on('roleUpdated', ({ isAdmin, isMod }) => {
    if (!state.me) return;
    state.me.isAdmin = !!isAdmin;
    state.me.isMod = !!isMod;
    updateRoleUI();
    renderMessages();
    renderUsers();
  });

  socket.on('mainMsg', (msg) => {
    appendMessage('main', msg);
  });

  socket.on('pvtHistory', ({ peer, messages }) => {
    if (!peer) return;
    state.rooms[peer] = Array.isArray(messages) ? messages : [];
    if (state.activeRoom === peer) renderMessages();
  });

  socket.on('pvtMsg', ({ peer, msg }) => {
    if (!peer || !msg) return;
    appendMessage(peer, msg);
  });

  socket.on('msgEdited', ({ target, id, text }) => {
    const roomId = !target || target === 'main' ? 'main' : target;
    const arr = state.rooms[roomId] || [];
    const m = arr.find((x) => x.id === id);
    if (m) {
      m.text = text;
      m.edited = true;
      if (state.activeRoom === roomId) renderMessages();
    }
  });

  socket.on('msgDeleted', ({ target, id }) => {
    const roomId = !target || target === 'main' ? 'main' : target;
    if (!state.rooms[roomId]) return;
    state.rooms[roomId] = state.rooms[roomId].filter((x) => x.id !== id);
    if (state.activeRoom === roomId) renderMessages();
  });

  socket.on('roomCleared', () => {
    state.rooms.main = [];
    if (state.activeRoom === 'main') renderMessages();
  });

  socket.on('sysNotice', (txt) => {
    appendMessage(state.activeRoom, {
      id: 'sys-' + Date.now(),
      type: 'system',
      text: txt,
      time: Date.now()
    });
  });

  socket.on('forceDisconnect', (reason) => {
    alert(reason || 'Veza je prekinuta.');
    state.me = null;
    state.lastAuth = null;
    location.reload();
  });

  socket.on('adminData', ({ registeredUsers, bannedNames, bannedIps }) => {
    const regBox = $('adminRegList');
    if (regBox) {
      regBox.innerHTML = '';
      const regs = Array.isArray(registeredUsers) ? registeredUsers : [];
      if (regs.length === 0) {
        regBox.textContent = 'Nema registriranih članova.';
      } else {
        regs.forEach((r) => {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;background:var(--panel-dark);padding:6px 8px;border-radius:8px;';
          const lbl = document.createElement('span');
          lbl.style.color = r.color || '#38bdf8';
          lbl.textContent = (r.isMod ? '🛡️ ' : '') + r.name;
          row.appendChild(lbl);

          const btns = document.createElement('div');
          btns.style.display = 'flex';
          btns.style.gap = '4px';

          const modBtn = document.createElement('button');
          modBtn.type = 'button';
          modBtn.className = 'ubtn';
          modBtn.textContent = r.isMod ? '-Mod' : '+Mod';
          modBtn.addEventListener('click', () => socket.emit('modAction', { action: 'toggleMod', targetName: r.name }));
          btns.appendChild(modBtn);

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'ubtn';
          delBtn.textContent = 'Obriši';
          delBtn.addEventListener('click', () => socket.emit('adminAction', { type: 'deleteReg', value: r.name }));
          btns.appendChild(delBtn);

          row.appendChild(btns);
          regBox.appendChild(row);
        });
      }
    }

    const banBox = $('adminBanList');
    if (banBox) {
      banBox.innerHTML = '';
      const names = Array.isArray(bannedNames) ? bannedNames : [];
      const ips = Array.isArray(bannedIps) ? bannedIps : [];
      if (names.length === 0 && ips.length === 0) {
        banBox.textContent = 'Nema blokiranih korisnika.';
      } else {
        names.forEach((n) => {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;background:var(--panel-dark);padding:6px 8px;border-radius:8px;';
          row.innerHTML = `<span>Nadimak: <b>${escapeHtml(n)}</b></span>`;
          const unban = document.createElement('button');
          unban.type = 'button';
          unban.className = 'ubtn';
          unban.textContent = 'Unban';
          unban.addEventListener('click', () => socket.emit('adminAction', { type: 'unbanName', value: n }));
          row.appendChild(unban);
          banBox.appendChild(row);
        });
        ips.forEach((ip) => {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;background:var(--panel-dark);padding:6px 8px;border-radius:8px;';
          row.innerHTML = `<span>IP: <b>${escapeHtml(ip)}</b></span>`;
          const unban = document.createElement('button');
          unban.type = 'button';
          unban.className = 'ubtn';
          unban.textContent = 'Unban IP';
          unban.addEventListener('click', () => socket.emit('adminAction', { type: 'unbanIp', value: ip }));
          row.appendChild(unban);
          banBox.appendChild(row);
        });
      }
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initUI);
  } else {
    initUI();
  }
})();
