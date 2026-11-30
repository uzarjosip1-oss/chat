(() => {
  const socket = io({
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000
  });

  const COLORS = [
    '#38bdf8', '#4ade80', '#facc15', '#fb923c', '#f87171', '#f472b6',
    '#c084fc', '#818cf8', '#2dd4bf', '#a3e635', '#fbbf24', '#f97316',
    '#ef4444', '#ec4899', '#a855f7', '#6366f1', '#14b8a6', '#e2e8f0'
  ];

  const EMOJIS = [
    '😀','😁','😂','🤣','😊','😍','😘','😎','🤩','🥳','😜','🤔','🙄','😴','😢','😭','😡','🤯',
    '👍','👎','👏','🙌','🤝','✌️','🤞','💪','🙏','❤️','🧡','💛','💚','💙','💜','🖤','💔','🔥',
    '✨','🎉','🎊','🎵','🎶','🍺','🍻','🍷','☕','🍕','🍔','⚽','🏀','🚗','💯','✅','❌','⚠️'
  ];

  let authMode = 'guest';
  let selectedColor = COLORS[0];
  let me = null;
  let onlineUsers = [];
  let blockedUsers = new Set(JSON.parse(localStorage.getItem('balkanci_blocked') || '[]'));
  let activeRoom = 'main'; // 'main' ili nadimak sugovornika u PVT-u
  let openPvts = new Map(); // lowerPeer -> { name, unread: 0, messages: [] }
  let mainMessages = [];
  let replyState = null; // { from, text }
  let currentPinned = '';
  let lastSession = null;

  // Pomoćne funkcije za dohvat elemenata bez obzira na sitne razlike u ID-u
  const $ = (id) => document.getElementById(id);
  const q = (sel) => document.querySelector(sel);

  function getLoginEl() {
    return $('loginScreen') || $('login-screen') || q('.login-screen');
  }

  function getChatEl() {
    return $('chatScreen') || $('chatApp') || $('chat-screen') || $('app') || q('.chat-screen');
  }

  function showScreen(screen) {
    const loginEl = getLoginEl();
    const chatEl = getChatEl();
    if (screen === 'chat') {
      if (loginEl) {
        loginEl.style.setProperty('display', 'none', 'important');
        loginEl.classList.add('hidden');
      }
      if (chatEl) {
        chatEl.style.setProperty('display', 'flex', 'important');
        chatEl.classList.remove('hidden');
      }
    } else {
      if (chatEl) {
        chatEl.style.setProperty('display', 'none', 'important');
        chatEl.classList.add('hidden');
      }
      if (loginEl) {
        loginEl.style.setProperty('display', 'flex', 'important');
        loginEl.classList.remove('hidden');
      }
    }
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTime(ts) {
    const d = new Date(ts || Date.now());
    return d.toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });
  }

  function extractNotice(val) {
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
    currentPinned = extractNotice(raw);
    const bar = $('pinnedBar') || $('pinnedNoticeBar');
    const txt = $('pinnedText') || $('pinnedNoticeText');
    if (!bar || !txt) return;
    if (currentPinned) {
      txt.textContent = currentPinned;
      bar.style.setProperty('display', 'flex', 'important');
    } else {
      txt.textContent = '';
      bar.style.setProperty('display', 'none', 'important');
    }
  }

  function renderColorSwatches(containerId, onSelect) {
    const box = $(containerId);
    if (!box) return;
    box.innerHTML = '';
    COLORS.forEach((col) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch' + (col === selectedColor ? ' active' : '');
      btn.style.backgroundColor = col;
      btn.style.width = '28px';
      btn.style.height = '28px';
      btn.style.borderRadius = '50%';
      btn.style.padding = '0';
      btn.style.cursor = 'pointer';
      if (col === selectedColor) {
        btn.style.border = '3px solid #ffffff';
        btn.style.boxShadow = '0 0 0 2px #0f172a, 0 0 10px rgba(255,255,255,0.9)';
        btn.style.transform = 'scale(1.18)';
      } else {
        btn.style.border = '2px solid transparent';
        btn.style.boxShadow = 'none';
        btn.style.transform = 'scale(1)';
      }
      btn.addEventListener('click', () => {
        selectedColor = col;
        renderColorSwatches(containerId, onSelect);
        if (onSelect) onSelect(col);
      });
      box.appendChild(btn);
    });
  }

  function updatePasswordVisibility() {
    const inpNick = $('inpNick');
    const passWrap = $('passWrap') || ($('inpPass') ? $('inpPass').parentElement : null);
    const passLabel = $('passLabel');
    if (!passWrap) return;
    const nick = (inpNick ? inpNick.value.trim().toLowerCase() : '');
    if (nick === 'admin') {
      passWrap.style.display = 'block';
      if (passLabel) passLabel.textContent = 'Admin lozinka';
    } else if (authMode === 'login' || authMode === 'register') {
      passWrap.style.display = 'block';
      if (passLabel) passLabel.textContent = authMode === 'register' ? 'Nova lozinka (min. 4 znaka)' : 'Lozinka';
    } else {
      passWrap.style.display = 'none';
    }
  }

  function initLoginScreen() {
    renderColorSwatches('loginColors');

    document.querySelectorAll('.tab-btn, .auth-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn, .auth-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        authMode = btn.dataset.mode || 'guest';
        updatePasswordVisibility();
      });
    });

    const inpNick = $('inpNick');
    const inpPass = $('inpPass');
    const btnEnter = $('btnEnter');

    if (inpNick) {
      inpNick.addEventListener('input', updatePasswordVisibility);
      inpNick.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') triggerJoin();
      });
    }
    if (inpPass) {
      inpPass.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') triggerJoin();
      });
    }
    if (btnEnter) {
      btnEnter.addEventListener('click', triggerJoin);
    }

    updatePasswordVisibility();
  }

  function triggerJoin() {
    const errEl = $('loginError');
    if (errEl) errEl.textContent = '';
    const nick = ($('inpNick')?.value || '').trim();
    const password = $('inpPass')?.value || '';
    if (!nick) {
      if (errEl) errEl.textContent = 'Upišite nadimak!';
      return;
    }
    const payload = {
      mode: nick.toLowerCase() === 'admin' ? 'login' : authMode,
      name: nick,
      password,
      color: selectedColor,
      status: localStorage.getItem('balkanci_status') || ''
    };
    lastSession = payload;
    socket.emit('join', payload);
  }

  // Tema (tamna / svijetla)
  if (localStorage.getItem('balkanci_theme') === 'light') {
    document.body.classList.add('light');
  }

  function updateRoleUI() {
    if (!me) return;
    const isAdmin = !!me.isAdmin;
    const isMod = !!me.isMod;

    document.querySelectorAll('.admin-only').forEach((el) => {
      el.style.display = isAdmin ? 'inline-flex' : 'none';
    });
    document.querySelectorAll('.mod-only').forEach((el) => {
      el.style.display = (isAdmin || isMod) ? 'inline-flex' : 'none';
    });

    const badge = $('meBadge');
    if (badge) {
      const icon = isAdmin ? '👑 ' : isMod ? '🛡️ ' : '';
      badge.textContent = `(${icon}${me.name})`;
      badge.style.color = me.color || '#38bdf8';
    }
    applyPinnedNotice(currentPinned);
  }

  function ensureRoomTabsContainer() {
    let tabs = $('roomTabs');
    if (!tabs) {
      const topbar = q('.topbar');
      if (topbar) {
        tabs = document.createElement('div');
        tabs.id = 'roomTabs';
        tabs.className = 'room-tabs';
        topbar.insertAdjacentElement('afterend', tabs);
      }
    }
    return tabs;
  }

  function renderRoomTabs() {
    const tabs = ensureRoomTabsContainer();
    if (!tabs) return;
    tabs.innerHTML = '';

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'rtab' + (activeRoom === 'main' ? ' active' : '');
    mainBtn.textContent = '🏠 Glavna soba';
    mainBtn.addEventListener('click', () => switchRoom('main'));
    tabs.appendChild(mainBtn);

    openPvts.forEach((pvt, lowerKey) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isAct = activeRoom.toLowerCase() === lowerKey;
      btn.className = 'rtab' + (isAct ? ' active' : '') + (!isAct && pvt.unread > 0 ? ' unread' : '');
      const titleSpan = document.createElement('span');
      titleSpan.textContent = `💬 ${pvt.name}` + (pvt.unread > 0 && !isAct ? ` (${pvt.unread})` : '');
      btn.appendChild(titleSpan);

      const closeSpan = document.createElement('span');
      closeSpan.className = 'rtab-close';
      closeSpan.textContent = '✕';
      closeSpan.addEventListener('click', (e) => {
        e.stopPropagation();
        openPvts.delete(lowerKey);
        if (activeRoom.toLowerCase() === lowerKey) switchRoom('main');
        else renderRoomTabs();
      });
      btn.appendChild(closeSpan);

      btn.addEventListener('click', () => switchRoom(pvt.name));
      tabs.appendChild(btn);
    });
  }

  function switchRoom(target) {
    activeRoom = target;
    cancelReply();
    const inp = $('msgInput');
    if (target === 'main') {
      if (inp) inp.placeholder = 'Napiši poruku u glavnu sobu...';
      renderRoomTabs();
      renderMessages(mainMessages);
    } else {
      const key = target.toLowerCase();
      if (!openPvts.has(key)) {
        openPvts.set(key, { name: target, unread: 0, messages: [] });
        socket.emit('getPvtHistory', target);
      }
      const pvt = openPvts.get(key);
      pvt.unread = 0;
      if (inp) inp.placeholder = `Privatna poruka za ${pvt.name}...`;
      renderRoomTabs();
      renderMessages(pvt.messages);
    }
  }

  function setReply(from, text) {
    replyState = { from, text: String(text || '').slice(0, 120) };
    const bar = $('replyBar');
    const prev = $('replyPreview');
    const inp = $('msgInput');
    if (bar && prev) {
      prev.textContent = `↩️ Odgovor za ${replyState.from}: "${replyState.text}"`;
      bar.style.setProperty('display', 'flex', 'important');
    }
    if (inp) {
      inp.placeholder = `Odgovaraš korisniku ${replyState.from}...`;
      inp.focus();
    }
  }

  function cancelReply() {
    replyState = null;
    const bar = $('replyBar');
    const inp = $('msgInput');
    if (bar) bar.style.setProperty('display', 'none', 'important');
    if (inp) {
      inp.placeholder = activeRoom === 'main'
        ? 'Napiši poruku u glavnu sobu...'
        : `Privatna poruka za ${activeRoom}...`;
    }
  }

  function formatRichText(text) {
    let safe = esc(text);
    // Linkovi
    safe = safe.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer" style="color:#38bdf8;text-decoration:underline;">$1</a>');
    return safe;
  }

  function extractYoutubeId(text) {
    const m = String(text || '').match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/);
    return m ? m[1] : null;
  }

  function createMessageElement(m) {
    if (m.type === 'system') {
      const div = document.createElement('div');
      div.className = 'msg sys';
      div.textContent = `${m.text} (${fmtTime(m.time)})`;
      return div;
    }

    if (m.from && blockedUsers.has(m.from.toLowerCase()) && (!me || m.from.toLowerCase() !== me.name.toLowerCase())) {
      return null;
    }

    const isMine = me && m.from && m.from.toLowerCase() === me.name.toLowerCase();
    const div = document.createElement('div');
    div.className = 'msg' + (isMine ? ' mine' : '');
    div.dataset.id = m.id;

    // Zaglavlje poruke
    const head = document.createElement('div');
    head.className = 'msg-head';

    const author = document.createElement('span');
    author.className = 'msg-author';
    author.style.color = m.color || '#38bdf8';
    const roleIcon = m.isAdmin ? '👑 ' : m.isMod ? '🛡️ ' : '';
    author.textContent = `${roleIcon}${m.from}`;
    if (!isMine) {
      author.title = 'Klikni za privatni razgovor (PVT)';
      author.addEventListener('click', () => switchRoom(m.from));
    }
    head.appendChild(author);

    const tm = document.createElement('span');
    tm.className = 'msg-time';
    tm.textContent = fmtTime(m.time) + (m.edited ? ' (uređeno)' : '');
    head.appendChild(tm);

    // Alati na poruci (Odgovori, Uredi, Obriši)
    const tools = document.createElement('div');
    tools.className = 'msg-tools';

    const btnRep = document.createElement('button');
    btnRep.type = 'button';
    btnRep.className = 'mtool';
    btnRep.title = 'Odgovori';
    btnRep.textContent = '↩️';
    btnRep.addEventListener('click', () => {
      const previewTxt = m.type === 'text' ? m.text : m.type === 'image' ? '[Slika]' : '[Glasovna poruka]';
      setReply(m.from, previewTxt);
    });
    tools.appendChild(btnRep);

    if (isMine && m.type === 'text' && Date.now() - m.time < 60000) {
      const btnEd = document.createElement('button');
      btnEd.type = 'button';
      btnEd.className = 'mtool';
      btnEd.title = 'Uredi poruku (unutar 60s)';
      btnEd.textContent = '✏️';
      btnEd.addEventListener('click', () => {
        const next = prompt('Uredi svoju poruku:', m.text);
        if (next && next.trim() && next.trim() !== m.text) {
          socket.emit('editMsg', { id: m.id, newText: next.trim(), target: activeRoom });
        }
      });
      tools.appendChild(btnEd);
    }

    const canDelete = me && activeRoom === 'main' && (
      me.isAdmin || (me.isMod && !m.isAdmin && !m.isMod)
    );
    if (canDelete) {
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
      const qBox = document.createElement('div');
      qBox.className = 'reply-quote';
      qBox.textContent = `↩️ ${m.replyTo.from}: ${m.replyTo.text}`;
      div.appendChild(qBox);
    }

    // Sadržaj poruke
    const body = document.createElement('div');
    body.className = 'msg-body';

    if (m.type === 'text') {
      body.innerHTML = formatRichText(m.text);
      const ytId = extractYoutubeId(m.text);
      if (ytId) {
        const yt = document.createElement('div');
        yt.className = 'yt-box';
        yt.innerHTML = `<iframe src="https://www.youtube.com/embed/${ytId}" allowfullscreen></iframe>`;
        body.appendChild(yt);
      }
    } else if (m.type === 'image') {
      const img = document.createElement('img');
      img.className = 'msg-img';
      img.src = m.image;
      img.alt = 'Poslana slika';
      img.addEventListener('click', () => {
        const lb = $('modalLightbox');
        const lbImg = $('lightboxImg');
        if (lb && lbImg) {
          lbImg.src = m.image;
          lb.style.setProperty('display', 'flex', 'important');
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
    return div;
  }

  function renderMessages(list) {
    const box = $('messages');
    if (!box) return;
    box.innerHTML = '';
    (list || []).forEach((m) => {
      const el = createMessageElement(m);
      if (el) box.appendChild(el);
    });
    box.scrollTop = box.scrollHeight;
  }

  function appendMessage(m) {
    const box = $('messages');
    if (!box) return;
    const el = createMessageElement(m);
    if (!el) return;
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
  }

  function renderUsersList() {
    const listEl = $('usersList');
    const countEl = $('onlineCount');
    if (countEl) countEl.textContent = String(onlineUsers.length);
    if (!listEl) return;

    listEl.innerHTML = '';
    onlineUsers.forEach((u) => {
      const isMe = me && u.name.toLowerCase() === me.name.toLowerCase();
      const lower = u.name.toLowerCase();
      const isBlocked = blockedUsers.has(lower);

      const card = document.createElement('div');
      card.className = 'u-item';

      const top = document.createElement('div');
      top.className = 'u-top';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'u-name';
      nameSpan.style.color = u.color || '#38bdf8';
      const icon = u.isAdmin ? '👑 ' : u.isMod ? '🛡️ ' : '';
      nameSpan.textContent = `${icon}${u.name}${u.isMuted ? ' 🔇' : ''}`;
      if (!isMe) {
        nameSpan.title = 'Klikni za PVT';
        nameSpan.addEventListener('click', () => {
          switchRoom(u.name);
          const panel = $('usersPanel');
          if (panel) panel.classList.remove('open');
        });
      }
      top.appendChild(nameSpan);
      card.appendChild(top);

      if (u.status) {
        const st = document.createElement('div');
        st.className = 'u-status';
        st.textContent = u.status;
        card.appendChild(st);
      }

      if (!isMe && me) {
        const acts = document.createElement('div');
        acts.className = 'u-actions';

        // PVT gumb
        const bPvt = document.createElement('button');
        bPvt.type = 'button';
        bPvt.className = 'ubtn';
        bPvt.textContent = '💬 PVT';
        bPvt.addEventListener('click', () => {
          switchRoom(u.name);
          const panel = $('usersPanel');
          if (panel) panel.classList.remove('open');
        });
        acts.appendChild(bPvt);

        // Blokiraj / Odblokiraj lokalno
        const bBlk = document.createElement('button');
        bBlk.type = 'button';
        bBlk.className = 'ubtn';
        bBlk.textContent = isBlocked ? '✅ Odblokiraj' : '🚫 Blokiraj';
        bBlk.addEventListener('click', () => {
          if (blockedUsers.has(lower)) blockedUsers.delete(lower);
          else blockedUsers.add(lower);
          localStorage.setItem('balkanci_blocked', JSON.stringify(Array.from(blockedUsers)));
          renderUsersList();
          renderMessages(activeRoom === 'main' ? mainMessages : (openPvts.get(activeRoom.toLowerCase())?.messages || []));
        });
        acts.appendChild(bBlk);

        // Moderatorske i Admin kontrole (Moderator ne može dirati Admina ni druge Moderatore)
        const canModerate = !u.isAdmin && (me.isAdmin || (me.isMod && !u.isMod));
        if (canModerate) {
          const bMute = document.createElement('button');
          bMute.type = 'button';
          bMute.className = 'ubtn';
          bMute.textContent = u.isMuted ? '🔊 Unmute' : '🔇 Mute';
          bMute.addEventListener('click', () => socket.emit('modAction', { action: 'mute', targetName: u.name }));
          acts.appendChild(bMute);

          const bKick = document.createElement('button');
          bKick.type = 'button';
          bKick.className = 'ubtn';
          bKick.textContent = '👢 Kick';
          bKick.addEventListener('click', () => socket.emit('modAction', { action: 'kick', targetName: u.name }));
          acts.appendChild(bKick);
        }

        // Isključivo Admin kontrole (Ban i imenovanje Moderatora)
        if (me.isAdmin && !u.isAdmin) {
          const bBan = document.createElement('button');
          bBan.type = 'button';
          bBan.className = 'ubtn';
          bBan.textContent = '⛔ Ban';
          bBan.addEventListener('click', () => {
            if (confirm(`Trajno blokirati (Ban) korisnika ${u.name}?`)) {
              socket.emit('modAction', { action: 'ban', targetName: u.name });
            }
          });
          acts.appendChild(bBan);

          const bMod = document.createElement('button');
          bMod.type = 'button';
          bMod.className = 'ubtn';
          bMod.textContent = u.isMod ? '🛡️ -Mod' : '🛡️ +Mod';
          bMod.addEventListener('click', () => socket.emit('modAction', { action: 'toggleMod', targetName: u.name }));
          acts.appendChild(bMod);
        }

        card.appendChild(acts);
      }

      listEl.appendChild(card);
    });
  }

  // Slanje tekstualne poruke
  function sendTextMessage() {
    const inp = $('msgInput');
    if (!inp) return;
    const text = inp.value.trim();
    if (!text) return;

    if (activeRoom === 'main') {
      socket.emit('pubMsg', { text, replyTo: replyState });
    } else {
      socket.emit('pvtMsg', { to: activeRoom, text, replyTo: replyState });
    }
    inp.value = '';
    cancelReply();
  }

  // Slanje slike (uz automatsko smanjivanje radi brzine na mobitelu)
  function handleImageSelect(file) {
    if (!file) return;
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
        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        if (activeRoom === 'main') {
          socket.emit('pubImg', { image: dataUrl, replyTo: replyState });
        } else {
          socket.emit('pvtImg', { to: activeRoom, image: dataUrl, replyTo: replyState });
        }
        cancelReply();
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  // Univerzalno snimanje WAV glasovne poruke (16kHz mono - radi na svakom mobitelu i PC-u)
  let isRecording = false;
  let recStream = null;
  let recCtx = null;
  let recProcessor = null;
  let recSamples = [];
  let recStartTime = 0;

  function encodeWav(samples, sampleRate) {
    // Downsample na 16000 Hz radi male veličine i univerzalne kompatibilnosti
    const targetRate = 16000;
    const ratio = sampleRate / targetRate;
    const newLen = Math.round(samples.length / ratio);
    const result = new Float32Array(newLen);
    for (let i = 0; i < newLen; i++) {
      result[i] = samples[Math.min(samples.length - 1, Math.round(i * ratio))];
    }

    const buffer = new ArrayBuffer(44 + result.length * 2);
    const view = new DataView(buffer);
    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + result.length * 2, true);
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
    view.setUint32(40, result.length * 2, true);

    let offset = 44;
    for (let i = 0; i < result.length; i++, offset += 2) {
      const s = Math.max(-1, Math.min(1, result[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  async function toggleVoice() {
    const btn = $('btnVoice');
    if (!isRecording) {
      try {
        recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        recCtx = new AudioCtx();
        if (recCtx.state === 'suspended') await recCtx.resume();

        const source = recCtx.createMediaStreamSource(recStream);
        recProcessor = recCtx.createScriptProcessor(4096, 1, 1);
        recSamples = [];
        recProcessor.onaudioprocess = (e) => {
          if (!isRecording) return;
          const ch = e.inputBuffer.getChannelData(0);
          recSamples.push(new Float32Array(ch));
        };
        source.connect(recProcessor);
        recProcessor.connect(recCtx.destination);

        isRecording = true;
        recStartTime = Date.now();
        if (btn) {
          btn.classList.add('rec-active');
          btn.textContent = '⏹️';
        }
      } catch (err) {
        alert('Pristup mikrofonu nije dopušten ili nije dostupan.');
      }
    } else {
      isRecording = false;
      if (btn) {
        btn.classList.remove('rec-active');
        btn.textContent = '🎤';
      }
      const duration = Math.max(1, Math.round((Date.now() - recStartTime) / 1000));
      const rate = recCtx ? recCtx.sampleRate : 44100;

      if (recProcessor) recProcessor.disconnect();
      if (recStream) recStream.getTracks().forEach((t) => t.stop());
      if (recCtx) recCtx.close().catch(() => {});

      const totalLen = recSamples.reduce((acc, arr) => acc + arr.length, 0);
      if (totalLen > 1000) {
        const merged = new Float32Array(totalLen);
        let pos = 0;
        recSamples.forEach((arr) => {
          merged.set(arr, pos);
          pos += arr.length;
        });
        const wavBlob = encodeWav(merged, rate);
        const reader = new FileReader();
        reader.onload = () => {
          if (activeRoom === 'main') {
            socket.emit('pubVoice', { audio: reader.result, duration, replyTo: replyState });
          } else {
            socket.emit('pvtVoice', { to: activeRoom, audio: reader.result, duration, replyTo: replyState });
          }
          cancelReply();
        };
        reader.readAsDataURL(wavBlob);
      }
    }
  }

  function initChatControls() {
    // Emotikoni
    const emojiBar = $('emojiBar') || (() => {
      const inpBar = q('.input-bar');
      if (!inpBar) return null;
      const div = document.createElement('div');
      div.id = 'emojiBar';
      inpBar.insertAdjacentElement('beforebegin', div);
      return div;
    })();

    if (emojiBar) {
      emojiBar.innerHTML = '';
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

    $('btnEmoji')?.addEventListener('click', () => {
      if (!emojiBar) return;
      const open = emojiBar.style.display === 'flex';
      emojiBar.style.setProperty('display', open ? 'none' : 'flex', 'important');
    });

    $('btnSend')?.addEventListener('click', sendTextMessage);
    $('msgInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendTextMessage();
    });

    $('btnImg')?.addEventListener('click', () => $('fileImg')?.click());
    $('fileImg')?.addEventListener('change', (e) => {
      handleImageSelect(e.target.files[0]);
      e.target.value = '';
    });

    $('btnVoice')?.addEventListener('click', toggleVoice);
    $('btnCancelReply')?.addEventListener('click', cancelReply);

    $('btnToggleUsers')?.addEventListener('click', () => {
      $('usersPanel')?.classList.toggle('open');
    });

    $('btnTheme')?.addEventListener('click', () => {
      document.body.classList.toggle('light');
      localStorage.setItem('balkanci_theme', document.body.classList.contains('light') ? 'light' : 'dark');
    });

    // Status modal
    $('btnStatus')?.addEventListener('click', () => {
      const m = $('modalStatus');
      const inp = $('inpStatus');
      if (inp && me) inp.value = me.status || '';
      if (m) m.style.setProperty('display', 'flex', 'important');
    });
    $('btnSaveStatus')?.addEventListener('click', () => {
      const val = ($('inpStatus')?.value || '').trim().slice(0, 40);
      if (me) me.status = val;
      localStorage.setItem('balkanci_status', val);
      socket.emit('updateProfile', { status: val });
      const m = $('modalStatus');
      if (m) m.style.setProperty('display', 'none', 'important');
    });

    // Boja modal
    $('btnColor')?.addEventListener('click', () => {
      renderColorSwatches('modalColors', (col) => {
        if (me) me.color = col;
        updateRoleUI();
        socket.emit('updateProfile', { color: col });
        const m = $('modalColor');
        if (m) m.style.setProperty('display', 'none', 'important');
      });
      const m = $('modalColor');
      if (m) m.style.setProperty('display', 'flex', 'important');
    });

    // Prikvačena obavijest modal
    $('btnPin')?.addEventListener('click', () => {
      const m = $('modalPin');
      const inp = $('inpPin');
      if (inp) inp.value = currentPinned || '';
      if (m) m.style.setProperty('display', 'flex', 'important');
    });
    $('btnSavePin')?.addEventListener('click', () => {
      const val = ($('inpPin')?.value || '').trim();
      socket.emit('setPinnedNotice', val);
      const m = $('modalPin');
      if (m) m.style.setProperty('display', 'none', 'important');
    });
    $('btnDeletePin')?.addEventListener('click', () => {
      socket.emit('setPinnedNotice', '');
      const m = $('modalPin');
      if (m) m.style.setProperty('display', 'none', 'important');
    });
    $('btnUnpin')?.addEventListener('click', () => {
      socket.emit('setPinnedNotice', '');
    });

    // Čišćenje sobe
    $('btnClear')?.addEventListener('click', () => {
      if (confirm('Očistiti sve poruke u glavnoj sobi?')) {
        socket.emit('clearRoom');
      }
    });

    // Admin Panel
    $('btnAdmin')?.addEventListener('click', () => {
      const m = $('modalAdmin');
      if (m) m.style.setProperty('display', 'flex', 'important');
    });
    $('btnChangeAdminPass')?.addEventListener('click', () => {
      const p = ($('inpNewAdminPass')?.value || '').trim();
      if (p.length < 4) return alert('Nova lozinka mora imati najmanje 4 znaka.');
      socket.emit('adminAction', { type: 'changeAdminPass', value: p });
      $('inpNewAdminPass').value = '';
    });

    // Zatvaranje modala
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = $(btn.dataset.close);
        if (target) target.style.setProperty('display', 'none', 'important');
      });
    });
    $('modalLightbox')?.addEventListener('click', () => {
      $('modalLightbox').style.setProperty('display', 'none', 'important');
    });

    // Odjava
    $('btnLogout')?.addEventListener('click', () => {
      lastSession = null;
      me = null;
      openPvts.clear();
      activeRoom = 'main';
      socket.disconnect();
      socket.connect();
      showScreen('login');
    });
  }

  // Socket događaji
  socket.on('connect', () => {
    const cs = $('connStatus');
    if (cs) cs.textContent = '● Povezano sa serverom';
    if (lastSession && me) {
      socket.emit('resume', lastSession);
    }
  });

  socket.on('disconnect', () => {
    const cs = $('connStatus');
    if (cs) cs.textContent = '● Ponovno spajanje...';
  });

  socket.on('authError', (msg) => {
    const errEl = $('loginError');
    if (errEl) errEl.textContent = msg || 'Greška pri prijavi.';
  });

  socket.on('joinSuccess', ({ user, pinnedNotice, history }) => {
    me = user;
    selectedColor = user.color || selectedColor;
    mainMessages = Array.isArray(history) ? history : [];
    activeRoom = 'main';
    showScreen('chat');
    updateRoleUI();
    applyPinnedNotice(pinnedNotice);
    renderRoomTabs();
    renderMessages(mainMessages);
  });

  socket.on('pinnedNotice', (notice) => {
    applyPinnedNotice(notice);
  });

  socket.on('userList', (list) => {
    onlineUsers = Array.isArray(list) ? list : [];
    renderUsersList();
  });

  socket.on('roleUpdated', ({ isAdmin, isMod }) => {
    if (!me) return;
    me.isAdmin = !!isAdmin;
    me.isMod = !!isMod;
    updateRoleUI();
    renderMessages(activeRoom === 'main' ? mainMessages : (openPvts.get(activeRoom.toLowerCase())?.messages || []));
  });

  socket.on('mainMsg', (msg) => {
    mainMessages.push(msg);
    if (mainMessages.length > 100) mainMessages.shift();
    if (activeRoom === 'main') {
      appendMessage(msg);
    }
  });

  socket.on('pvtHistory', ({ peer, messages }) => {
    const key = String(peer).toLowerCase();
    const existing = openPvts.get(key) || { name: peer, unread: 0, messages: [] };
    existing.messages = Array.isArray(messages) ? messages : [];
    openPvts.set(key, existing);
    if (activeRoom.toLowerCase() === key) {
      renderMessages(existing.messages);
    }
  });

  socket.on('pvtMsg', ({ peer, msg }) => {
    const key = String(peer).toLowerCase();
    if (!openPvts.has(key)) {
      openPvts.set(key, { name: peer, unread: 0, messages: [] });
    }
    const pvt = openPvts.get(key);
    pvt.messages.push(msg);
    if (pvt.messages.length > 100) pvt.messages.shift();

    if (activeRoom.toLowerCase() === key) {
      appendMessage(msg);
    } else {
      pvt.unread += 1;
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
      if (activeRoom === 'main') renderMessages(mainMessages);
    } else {
      const pvt = openPvts.get(String(target).toLowerCase());
      if (pvt) {
        const m = pvt.messages.find((x) => x.id === id);
        if (m) {
          m.text = text;
          m.edited = true;
        }
        if (activeRoom.toLowerCase() === String(target).toLowerCase()) {
          renderMessages(pvt.messages);
        }
      }
    }
  });

  socket.on('msgDeleted', ({ target, id }) => {
    if (target === 'main') {
      mainMessages = mainMessages.filter((x) => x.id !== id);
      if (activeRoom === 'main') renderMessages(mainMessages);
    }
  });

  socket.on('roomCleared', () => {
    mainMessages = [];
    if (activeRoom === 'main') renderMessages(mainMessages);
  });

  socket.on('sysNotice', (text) => {
    if (activeRoom === 'main') {
      appendMessage({ type: 'system', text, time: Date.now() });
    }
  });

  socket.on('forceDisconnect', (reason) => {
    lastSession = null;
    me = null;
    alert(reason || 'Veza je prekinuta.');
    showScreen('login');
  });

  socket.on('adminData', ({ registeredUsers, bannedNames, bannedIps }) => {
    const regEl = $('adminRegList');
    const banEl = $('adminBanList');
    if (regEl) {
      regEl.innerHTML = '';
      (registeredUsers || []).forEach((r) => {
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.justifyContent = 'space-between';
        row.style.alignItems = 'center';
        row.style.padding = '4px 6px';
        row.style.background = 'var(--panel-dark)';
        row.style.borderRadius = '6px';

        const lbl = document.createElement('span');
        lbl.style.color = r.color || '#38bdf8';
        lbl.textContent = `${r.isMod ? '🛡️ ' : ''}${r.name}`;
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
        bDel.textContent = 'Obriši';
        bDel.addEventListener('click', () => {
          if (confirm(`Obrisati registraciju za ${r.name}?`)) {
            socket.emit('adminAction', { type: 'deleteReg', value: r.name });
          }
        });
        btns.appendChild(bDel);

        row.appendChild(btns);
        regEl.appendChild(row);
      });
      if (!registeredUsers || registeredUsers.length === 0) {
        regEl.textContent = 'Nema registriranih članova.';
      }
    }

    if (banEl) {
      banEl.innerHTML = '';
      (bannedNames || []).forEach((name) => {
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.justifyContent = 'space-between';
        row.style.padding = '4px 6px';
        row.style.background = 'var(--panel-dark)';
        row.style.borderRadius = '6px';
        row.innerHTML = `<span>⛔ ${esc(name)}</span>`;
        const bUn = document.createElement('button');
        bUn.type = 'button';
        bUn.className = 'ubtn';
        bUn.textContent = 'Unban';
        bUn.addEventListener('click', () => socket.emit('adminAction', { type: 'unbanName', value: name }));
        row.appendChild(bUn);
        banEl.appendChild(row);
      });
      (bannedIps || []).forEach((ip) => {
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.justifyContent = 'space-between';
        row.style.padding = '4px 6px';
        row.style.background = 'var(--panel-dark)';
        row.style.borderRadius = '6px';
        row.innerHTML = `<span>🌐 IP: ${esc(ip)}</span>`;
        const bUn = document.createElement('button');
        bUn.type = 'button';
        bUn.className = 'ubtn';
        bUn.textContent = 'Unban IP';
        bUn.addEventListener('click', () => socket.emit('adminAction', { type: 'unbanIp', value: ip }));
        row.appendChild(bUn);
        banEl.appendChild(row);
      });
      if ((!bannedNames || !bannedNames.length) && (!bannedIps || !bannedIps.length)) {
        banEl.textContent = 'Nema blokiranih korisnika.';
      }
    }
  });

  // Pokretanje
  initLoginScreen();
  initChatControls();
})();
