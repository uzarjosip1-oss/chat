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
let currentReply = null;
let currentPinnedNotice = '';
let autoLoginAttempted = false;

const AUTH_STORAGE_KEY = 'balkanciAuth';
const loadedPvtHistory = new Set();
const pvtUnread = new Set();
const sessionToken = sessionStorage.getItem('chatToken') || (Math.random().toString(36).slice(2) + Date.now());
sessionStorage.setItem('chatToken', sessionToken);

function clearAutoLoggingState() {
  document.documentElement.classList.remove('auto-logging');
  const overlay = document.getElementById('autoLoginSplash');
  if (overlay) overlay.style.display = 'none';
}

function savePersistentAuth(mode, name, pass, color) {
  if (mode === 'login' || mode === 'register' || mode === 'admin') {
    const storeMode = mode === 'register' ? 'login' : mode;
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
        mode: storeMode,
        name: String(name || '').trim(),
        pass: String(pass || '').trim(),
        color: color || selectedColor
      }));
    } catch (_) {}
  } else {
    clearPersistentAuth();
  }
}

function clearPersistentAuth() {
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch (_) {}
}

function getPersistentAuth() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || !data.name || !data.pass) return null;
    if (data.mode !== 'login' && data.mode !== 'admin') return null;
    return data;
  } catch (_) {
    return null;
  }
}

// TWEMOJI ZASTAVE ZA DESKTOP (WINDOWS PC)
function isDesktopDevice() {
  const ua = navigator.userAgent || '';
  const isMobileUA = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  return !isMobileUA;
}

function renderFlagsIfNeeded(el) {
  if (!el || typeof twemoji === 'undefined' || !isDesktopDevice()) return;
  twemoji.parse(el, {
    folder: 'svg',
    ext: '.svg',
    callback: function (icon, options) {
      if (/^1f1e[6-9a-f]-1f1e[6-9a-f]$/i.test(icon) || /^1f3f4/i.test(icon)) {
        return ''.concat(options.base, options.size, '/', icon, options.ext);
      }
      return false;
    }
  });
}

window.addEventListener('load', () => {
  renderFlagsIfNeeded(document.getElementById('quickEmojis'));
  renderFlagsIfNeeded(document.getElementById('emojiPopBody'));
  renderFlagsIfNeeded(document.getElementById('room-main'));
});

// RADIO PLAYER (7 PROVJERENIH TOP POSTAJA)
const RADIO_STATIONS = {
  otvoreni: {
    name: 'Otvoreni Radio',
    urls: ['https://stream.otvoreni.hr/otvoreni']
  },
  bravo: {
    name: 'Bravo! (ex Narodni)',
    urls: ['https://c5.hostingcentar.com/streams/bravo/', 'https://live.bravo.hr/bravo']
  },
  antena: {
    name: 'Antena Zagreb',
    urls: ['https://c5.hostingcentar.com/proxy/antena_acc/stream', 'https://live.antenazagreb.hr/antenazagreb']
  },
  extrafm: {
    name: 'Extra FM',
    urls: ['https://audio.social3.hr/listen/extra_aac/stream', 'https://audio.social3.hr/listen/extra_mp3/stream']
  },
  topradio: {
    name: 'Top Radio',
    urls: ['https://c5.hostingcentar.com/streams/topradio/']
  },
  enter: {
    name: 'Enter Zagreb',
    urls: ['https://audio.social3.hr/listen/enter_mp3_256/stream']
  },
  hrt1: {
    name: 'HRT Radio 1',
    urls: ['https://playerservices.streamtheworld.com/api/livestream-redirect/PROGRAM1.mp3']
  }
};

let radioPlaying = false;
let radioStreamIdx = 0;
let radioSessionId = 0;

function getRadioAudio() {
  return document.getElementById('radioAudio');
}

function updateRadioBtnUI(playing) {
  const btn = document.getElementById('btnRadioPlay');
  if (!btn) return;
  if (playing) {
    btn.textContent = '⏹ Stop';
    btn.classList.add('danger');
  } else {
    btn.textContent = '▶️ Slušaj';
    btn.classList.remove('danger');
  }
}

function setRadioStatusText(txt) {
  const el = document.getElementById('radioStatus');
  if (el) el.textContent = txt;
}

function toggleRadioBar() {
  const bar = document.getElementById('radioBar');
  if (!bar) return;
  const isOpen = bar.style.display === 'flex';
  bar.style.display = isOpen ? 'none' : 'flex';
}

function stopRadioClean(silent = false) {
  radioSessionId++;
  radioPlaying = false;
  const aud = getRadioAudio();
  if (aud) {
    aud.onplaying = null;
    aud.onerror = null;
    aud.pause();
    aud.removeAttribute('src');
    aud.load();
  }
  updateRadioBtnUI(false);
  if (!silent) setRadioStatusText('Zaustavljeno');
}

function playSelectedStation(resetFallback = true) {
  const sel = document.getElementById('selRadioStation');
  const key = sel ? sel.value : 'otvoreni';
  const st = RADIO_STATIONS[key] || RADIO_STATIONS.otvoreni;
  if (resetFallback) radioStreamIdx = 0;

  const aud = getRadioAudio();
  if (!aud) return;

  const url = st.urls[radioStreamIdx];
  if (!url) {
    stopRadioClean(true);
    setRadioStatusText('Stream trenutno nedostupan');
    return;
  }

  const currentSession = ++radioSessionId;
  radioPlaying = true;
  updateRadioBtnUI(true);
  setRadioStatusText('Spajanje: ' + st.name + '...');

  const savedVol = localStorage.getItem('radioVol');
  const volSlider = document.getElementById('radioVol');
  const volVal = savedVol !== null ? Number(savedVol) : (volSlider ? Number(volSlider.value) : 65);
  aud.volume = Math.max(0, Math.min(1, volVal / 100));

  aud.onplaying = () => {
    if (currentSession !== radioSessionId) return;
    radioPlaying = true;
    updateRadioBtnUI(true);
    setRadioStatusText('🎵 Svira: ' + st.name);
  };

  aud.onerror = () => {
    if (currentSession !== radioSessionId || !radioPlaying) return;
    radioStreamIdx++;
    if (radioStreamIdx < st.urls.length) {
      playSelectedStation(false);
    } else {
      stopRadioClean(true);
      setRadioStatusText('Stream nedostupan');
    }
  };

  aud.pause();
  aud.src = url;
  aud.load();
  const playPromise = aud.play();
  if (playPromise && typeof playPromise.catch === 'function') {
    playPromise.catch(() => {
      if (currentSession !== radioSessionId) return;
      radioStreamIdx++;
      if (radioStreamIdx < st.urls.length) {
        playSelectedStation(false);
      } else {
        stopRadioClean(true);
        setRadioStatusText('Klikni ▶️ Slušaj');
      }
    });
  }
}

function toggleRadioPlay() {
  if (radioPlaying) {
    stopRadioClean(false);
  } else {
    playSelectedStation(true);
  }
}

function changeRadioStation() {
  playSelectedStation(true);
}

function setRadioVolume(val) {
  const num = Math.max(0, Math.min(100, Number(val)));
  try { localStorage.setItem('radioVol', String(num)); } catch (_) {}
  const aud = getRadioAudio();
  if (aud) aud.volume = num / 100;
}

(function initSavedRadioVol() {
  const savedVol = localStorage.getItem('radioVol');
  if (savedVol !== null) {
    const sl = document.getElementById('radioVol');
    if (sl) sl.value = savedVol;
  }
})();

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
    const savedAuth = getPersistentAuth();
    if (savedAuth) {
      savePersistentAuth(savedAuth.mode, savedAuth.name, savedAuth.pass, c);
    }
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
  const listToShow = isMobile ? QUICK_EMOJIS.slice(0, 8) : QUICK_EMOJIS;

  listToShow.forEach(e => {
    const b = document.createElement('button');
    b.className = 'em-btn'; b.textContent = e;
    b.onclick = () => addEmoji(e);
    qBox.appendChild(b);
  });
  const more = document.createElement('button');
  more.className = 'em-more'; more.textContent = '😊 Više (300+)';
  more.onclick = e => { e.stopPropagation(); document.getElementById('emojiPopup')?.classList.toggle('open'); };
  qBox.appendChild(more);
  renderFlagsIfNeeded(qBox);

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
  renderFlagsIfNeeded(pBody);
}
initEmojis();

function closeEmojiPopup() { document.getElementById('emojiPopup')?.classList.remove('open'); }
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

function scrollActiveRoomToBottom() {
  const box = document.getElementById('room-' + activeRoom);
  if (box) box.scrollTop = box.scrollHeight;
}

function syncMobileViewport() {
  const cs = document.getElementById('chatScreen');
  if (!cs || cs.style.display === 'none') return;
  if (window.visualViewport) {
    cs.style.height = window.visualViewport.height + 'px';
    window.scrollTo(0, 0);
  }
  scrollActiveRoomToBottom();
}

if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncMobileViewport);
  window.visualViewport.addEventListener('scroll', syncMobileViewport);
}

document.getElementById('msgInput')?.addEventListener('focus', () => {
  setTimeout(syncMobileViewport, 120);
  setTimeout(scrollActiveRoomToBottom, 320);
});

function extractNoticeText(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') {
    const s = raw.trim();
    return s === '[object Object]' ? '' : s;
  }
  if (typeof raw === 'object' && typeof raw.text === 'string') {
    return raw.text.trim();
  }
  return '';
}

function applyPinnedNotice(raw) {
  currentPinnedNotice = extractNoticeText(raw);
  const bar = document.getElementById('pinnedNoticeBar');
  const txt = document.getElementById('pinnedNoticeText');
  if (!bar || !txt) return;
  if (currentPinnedNotice && activeRoom === 'main') {
    txt.textContent = currentPinnedNotice;
    renderFlagsIfNeeded(txt);
    bar.style.display = 'flex';
  } else {
    txt.textContent = currentPinnedNotice;
    bar.style.display = 'none';
  }
}

function openPinModal() {
  if (!me || (!me.isAdmin && !me.isMod)) return;
  const inp = document.getElementById('inpPinNotice');
  if (inp) inp.value = currentPinnedNotice || '';
  const pm = document.getElementById('pinModal');
  if (pm) pm.style.display = 'flex';
}

function savePinnedNotice() {
  if (!me || (!me.isAdmin && !me.isMod)) return;
  const inp = document.getElementById('inpPinNotice');
  const text = inp ? inp.value.trim().slice(0, 220) : '';
  applyPinnedNotice(text);
  socket.emit('setPinnedNotice', text);
  const pm = document.getElementById('pinModal');
  if (pm) pm.style.display = 'none';
}

function clearPinnedNotice() {
  if (!me || (!me.isAdmin && !me.isMod)) return;
  applyPinnedNotice('');
  socket.emit('setPinnedNotice', '');
  const inp = document.getElementById('inpPinNotice');
  if (inp) inp.value = '';
  const pm = document.getElementById('pinModal');
  if (pm) pm.style.display = 'none';
}

socket.on('pinnedNotice', data => applyPinnedNotice(data));

function updateRoleUI() {
  const isAdmin = !!me?.isAdmin;
  const isMod = !!me?.isMod;
  const canModerate = isAdmin || isMod;

  const btnAdmin = document.getElementById('btnAdminPanel');
  const btnClear = document.getElementById('btnClearMain');
  const btnPin = document.getElementById('btnPinNotice');
  const btnUnpin = document.getElementById('btnUnpinBar');

  if (btnAdmin) btnAdmin.style.display = isAdmin ? 'inline-block' : 'none';
  if (btnClear) btnClear.style.display = isAdmin ? 'inline-block' : 'none';
  if (btnPin) btnPin.style.display = canModerate ? 'inline-block' : 'none';
  if (btnUnpin) btnUnpin.style.display = canModerate ? 'inline-block' : 'none';
}

function renderMainHistory(history) {
  const box = document.getElementById('room-main');
  if (!box || !Array.isArray(history)) return;
  box.innerHTML = '';
  history.forEach(m => renderPubMessage(m, true));
  box.scrollTop = box.scrollHeight;
}

function completeJoinSuccess(res, modeUsed, nameUsed, passUsed, colorUsed) {
  me = res.user;
  selectedColor = me.color || colorUsed || selectedColor;
  sessionStorage.setItem('chatUser', JSON.stringify(me));
  savePersistentAuth(modeUsed, nameUsed, passUsed, selectedColor);

  clearAutoLoggingState();
  document.getElementById('loginScreen').style.display = 'none';
  document.getElementById('chatScreen').style.display = 'flex';
  updateRoleUI();
  applyPinnedNotice(res.pinnedNotice);
  renderMainHistory(res.history || res.mainHistory);
  syncMobileViewport();
}

function enterChat() {
  const name = document.getElementById('inpName').value.trim();
  const pass = document.getElementById('inpPass').value.trim();
  const err = document.getElementById('loginErr');
  err.textContent = '';

  socket.emit('join', { mode: loginMode, name, pass, color: selectedColor, token: sessionToken }, res => {
    if (!res?.ok) {
      clearAutoLoggingState();
      err.textContent = res?.err || 'Greška pri prijavi.';
      return;
    }
    completeJoinSuccess(res, loginMode, name, pass, selectedColor);
  });
}

function tryAutoLogin() {
  if (me || autoLoginAttempted) return;
  const savedAuth = getPersistentAuth();
  if (!savedAuth) {
    clearAutoLoggingState();
    return;
  }

  autoLoginAttempted = true;
  socket.emit('join', {
    mode: savedAuth.mode,
    name: savedAuth.name,
    pass: savedAuth.pass,
    color: savedAuth.color || selectedColor,
    token: sessionToken
  }, res => {
    if (res?.ok) {
      completeJoinSuccess(res, savedAuth.mode, savedAuth.name, savedAuth.pass, savedAuth.color || selectedColor);
    } else {
      clearPersistentAuth();
      clearAutoLoggingState();
      const err = document.getElementById('loginErr');
      if (err && res?.err) err.textContent = res.err;
    }
  });
}

document.getElementById('inpName')?.addEventListener('input', e => {
  const val = e.target.value.trim().toLowerCase();
  const pass = document.getElementById('inpPass');
  if (val === 'admin' && loginMode === 'guest') {
    const adminBtn = document.querySelector('.modes button[data-mode="admin"]') || document.querySelectorAll('.modes button')[3];
    setMode('admin', adminBtn);
  } else if (pass && loginMode === 'guest') {
    pass.style.display = 'none';
  }
});

document.getElementById('inpName')?.addEventListener('keydown', e => { if (e.key === 'Enter') enterChat(); });
document.getElementById('inpPass')?.addEventListener('keydown', e => { if (e.key === 'Enter') enterChat(); });
document.getElementById('msgInput')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') sendMsg();
  else if (activeRoom !== 'main') {
    socket.emit('typing', { toName: activeRoom.replace('pvt-', '') });
  }
});

socket.on('connect', () => {
  const st = document.getElementById('connStatus');
  if (st) {
    st.textContent = '● Povezano sa serverom';
    st.style.color = '#2ecc71';
  }
  const saved = sessionStorage.getItem('chatUser');
  if (saved && me) {
    const u = JSON.parse(saved);
    socket.emit('resume', { token: sessionToken, name: u.name }, res => {
      if (res?.ok) {
        me = res.user;
        updateRoleUI();
        applyPinnedNotice(res.pinnedNotice);
        const box = document.getElementById('room-main');
        if (box && box.children.length === 0) {
          renderMainHistory(res.history || res.mainHistory);
        }
      }
    });
  } else {
    tryAutoLogin();
  }
});

socket.on('disconnect', () => {
  const st = document.getElementById('connStatus');
  if (st) {
    st.textContent = '● Ponovno spajanje...';
    st.style.color = '#ff8c00';
  }
});

socket.on('roleUpdated', data => {
  if (!me) return;
  me.isAdmin = !!data?.isAdmin;
  me.isMod = !!data?.isMod;
  sessionStorage.setItem('chatUser', JSON.stringify(me));
  updateRoleUI();
  renderUsers();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && me) {
    if (!socket.connected) {
      socket.connect();
    } else {
      socket.emit('resume', { token: sessionToken, name: me.name }, res => {
        if (res?.ok) {
          applyPinnedNotice(res.pinnedNotice);
        }
      });
    }
  }
});

function logout() {
  stopRadioClean(true);
  clearPersistentAuth();
  sessionStorage.removeItem('chatUser');
  socket.emit('explicitLogout');
  setTimeout(() => location.reload(), 120);
}

socket.on('forceLogout', msg => {
  stopRadioClean(true);
  clearPersistentAuth();
  sessionStorage.removeItem('chatUser');
  alert(msg);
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

function toggleSidebarWidth() { document.getElementById('userSidebar')?.classList.toggle('narrow'); }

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
  applyPinnedNotice(currentPinnedNotice);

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
  setTimeout(scrollActiveRoomToBottom, 50);
}

function closePvt(e, roomId) {
  e.stopPropagation();
  document.getElementById('tab-' + roomId)?.remove();
  document.getElementById('room-' + roomId)?.remove();
  if (activeRoom === roomId) openRoom('main');
}

function extractYouTubeIdFromTextOrUrl(str) {
  const m = String(str || '').match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i);
  return m ? m[1] : '';
}

function extractMessageQuoteData(html) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html || '';
  const imgEl = tmp.querySelector('img.chat-img');
  if (imgEl && imgEl.src) {
    return { text: '📷 Slika', image: imgEl.src, ytId: '' };
  }
  const ytBox = tmp.querySelector('.yt-box[data-ytid]');
  const iframeEl = tmp.querySelector('iframe');
  const ytId = (ytBox && ytBox.getAttribute('data-ytid')) || extractYouTubeIdFromTextOrUrl(iframeEl?.src || tmp.innerHTML);
  if (ytId) {
    return {
      text: '🎬 YouTube video',
      image: `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`,
      ytId
    };
  }
  if (tmp.querySelector('audio')) return { text: '🎤 Glasovna poruka', image: '', ytId: '' };
  const txt = (tmp.textContent || tmp.innerText || '').replace(/\s+/g, ' ').trim();
  return { text: txt ? txt.slice(0, 80) : 'Poruka', image: '', ytId: '' };
}

function setReply(author, quoteData) {
  const q = typeof quoteData === 'string'
    ? { text: quoteData, image: '', ytId: '' }
    : (quoteData || { text: 'Poruka', image: '', ytId: '' });
  const cleanPreview = String(q.text || '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Poruka';
  currentReply = {
    author: String(author || 'Korisnik'),
    text: cleanPreview,
    snippet: cleanPreview,
    image: q.image || '',
    ytId: q.ytId || ''
  };
  const bar = document.getElementById('replyBar');
  if (bar) {
    const thumbHtml = currentReply.image
      ? `<img class="reply-bar-thumb" src="${currentReply.image}" alt="" />`
      : '';
    bar.innerHTML = `<span style="display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden;">${thumbHtml}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">↩️ Odgovor za <b>${escHtml(currentReply.author)}</b>: "${escHtml(currentReply.text)}"</span></span><button type="button" onclick="cancelReply()" title="Odustani">✕</button>`;
    renderFlagsIfNeeded(bar);
    bar.style.display = 'flex';
  }
  document.getElementById('msgInput')?.focus();
}

function cancelReply() {
  currentReply = null;
  const bar = document.getElementById('replyBar');
  if (bar) bar.style.display = 'none';
}

function buildReplyQuoteHtml(replyTo) {
  if (!replyTo || !replyTo.author) return '';
  const quotedText = String(replyTo.text || replyTo.snippet || '').trim();
  const imgSrc = String(replyTo.image || '').trim();
  const ytId = String(replyTo.ytId || '').trim() || extractYouTubeIdFromTextOrUrl(imgSrc);
  let thumbHtml = '';
  if (imgSrc) {
    if (ytId) {
      thumbHtml = `<img class="reply-thumb" src="${escHtml(imgSrc)}" onclick="pinVideo('${escAttr(ytId)}')" title="Pokreni video" />`;
    } else if (imgSrc.startsWith('data:image/')) {
      thumbHtml = `<img class="reply-thumb" src="${imgSrc}" onclick="openLightbox(this.src)" title="Otvori sliku" />`;
    }
  }
  const label = quotedText ? `<b>${escHtml(replyTo.author)}</b>: ${escHtml(quotedText)}` : `<b>${escHtml(replyTo.author)}</b>`;
  return `<div class="reply-quote" style="display:flex;align-items:center;gap:8px;">${thumbHtml}<span>↩️ ${label}</span></div>`;
}

function sendMsg() {
  const inp = document.getElementById('msgInput');
  const text = inp.value.trim();
  if (!text || !me) return;
  closeEmojiPopup();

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

function canDeleteMessage(msgAuthor, msgIsAdmin) {
  if (!me) return false;
  const isMine = String(msgAuthor || '').toLowerCase() === me.name.toLowerCase();
  if (me.isAdmin) return true;
  if (isMine) return true;
  if (me.isMod && !msgIsAdmin) return true;
  return false;
}

function renderPubMessage(data, silent = false) {
  const box = document.getElementById('room-main');
  const isMine = me && data.from.toLowerCase() === me.name.toLowerCase();
  const isMentioned = me && !isMine && data.html.toLowerCase().includes('@' + me.name.toLowerCase());
  const canDel = canDeleteMessage(data.from, !!data.isAdmin);

  const div = document.createElement('div');
  div.className = 'msg' + (isMentioned ? ' mentioned' : '') + (canDel ? ' can-del-img' : '');
  if (data.msgId) div.setAttribute('data-row-msgid', data.msgId);

  const badge = data.isAdmin ? '👑 ' : (data.isMod ? '🛡️ ' : '');
  const color = data.color || (data.isAdmin ? '#f9e2af' : '#89b4fa');
  const quoteData = extractMessageQuoteData(data.html);
  const quoteHtml = buildReplyQuoteHtml(data.replyTo);

  const meta = document.createElement('div');
  meta.className = 'meta';

  const leftSpan = document.createElement('span');
  leftSpan.innerHTML = `<span class="author" style="color:${color}" onclick="mentionUser('${escAttr(data.from)}')">${badge}${escHtml(data.from)}</span> • ${data.time}`;

  const actionsSpan = document.createElement('span');
  actionsSpan.style.display = 'inline-flex';
  actionsSpan.style.alignItems = 'center';
  actionsSpan.style.gap = '6px';

  const repBtn = document.createElement('button');
  repBtn.type = 'button';
  repBtn.className = 'reply-msg-btn';
  repBtn.title = 'Odgovori';
  repBtn.textContent = '↩️';
  repBtn.onclick = () => setReply(data.from, quoteData);
  actionsSpan.appendChild(repBtn);

  if (canDel && data.msgId) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-msg-btn';
    delBtn.title = 'Obriši poruku';
    delBtn.textContent = '🗑️';
    delBtn.onclick = () => deleteMainMsg(data.msgId);
    actionsSpan.appendChild(delBtn);
  }

  meta.appendChild(leftSpan);
  meta.appendChild(actionsSpan);

  const body = document.createElement('div');
  body.innerHTML = quoteHtml + data.html;
  renderFlagsIfNeeded(body);

  div.appendChild(meta);
  div.appendChild(body);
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
  div.className = 'msg' + ((isMine || me?.isAdmin) ? ' can-del-img' : '');
  const badge = data.fromAdmin ? '👑 ' : (data.fromMod ? '🛡️ ' : '');
  const color = data.fromColor || (data.fromAdmin ? '#f9e2af' : '#89b4fa');
  const quoteData = extractMessageQuoteData(data.html);
  const quoteHtml = buildReplyQuoteHtml(data.replyTo);

  const meta = document.createElement('div');
  meta.className = 'meta';

  const leftSpan = document.createElement('span');
  leftSpan.innerHTML = `<span class="author" style="color:${color}">${badge}${escHtml(data.fromName)}</span> • ${data.time}`;

  const repBtn = document.createElement('button');
  repBtn.type = 'button';
  repBtn.className = 'reply-msg-btn';
  repBtn.title = 'Odgovori';
  repBtn.textContent = '↩️';
  repBtn.onclick = () => setReply(data.fromName, quoteData);

  meta.appendChild(leftSpan);
  meta.appendChild(repBtn);

  const body = document.createElement('div');
  body.innerHTML = quoteHtml + data.html;
  renderFlagsIfNeeded(body);

  div.appendChild(meta);
  div.appendChild(body);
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
      const replyPayload = currentReply;
      cancelReply();

      if (activeRoom === 'main') {
        socket.emit('pubImg', { img: dataUrl, replyTo: replyPayload });
      } else {
        const toName = activeRoom.replace('pvt-', '');
        const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
        socket.emit('pvtImg', { toId: target?.id, toName, img: dataUrl, replyTo: replyPayload });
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

function openLightbox(src) {
  document.getElementById('lightboxImg').src = src;
  document.getElementById('lightbox').style.display = 'flex';
}

let audioCtx = null;
let micStream = null;
let scriptNode = null;
let wavChunks = [];
let isRecording = false;
let recTimer = null;
let recSec = 0;

function encodeWavBase64(chunks, sampleRate) {
  let totalLen = 0;
  for (let i = 0; i < chunks.length; i++) totalLen += chunks[i].length;
  const targetRate = 16000;
  const ratio = sampleRate / targetRate;
  const newLen = Math.floor(totalLen / ratio);
  const samples = new Int16Array(newLen);

  let flat = new Float32Array(totalLen);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    flat.set(chunks[i], offset);
    offset += chunks[i].length;
  }
  for (let i = 0; i < newLen; i++) {
    const s = Math.max(-1, Math.min(1, flat[Math.floor(i * ratio)] || 0));
    samples[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }

  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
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
  view.setUint32(40, samples.length * 2, true);

  let pos = 44;
  for (let i = 0; i < samples.length; i++, pos += 2) {
    view.setInt16(pos, samples[i], true);
  }

  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return 'data:audio/wav;base64,' + btoa(bin);
}

async function toggleVoiceRecord() {
  const btn = document.getElementById('voiceBtn');
  if (isRecording) {
    stopAndSendWav();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    alert('Preglednik ne podržava snimanje zvuka.');
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioContextClass();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    const source = audioCtx.createMediaStreamSource(micStream);
    scriptNode = audioCtx.createScriptProcessor(4096, 1, 1);
    wavChunks = [];
    isRecording = true;

    scriptNode.onaudioprocess = e => {
      if (!isRecording) return;
      wavChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };

    source.connect(scriptNode);
    scriptNode.connect(audioCtx.destination);

    recSec = 0;
    btn.classList.add('recording');
    btn.textContent = '⏹ 0s';
    recTimer = setInterval(() => {
      recSec++;
      btn.textContent = `⏹ ${recSec}s`;
      if (recSec >= 12) stopAndSendWav();
    }, 1000);
  } catch (_) {
    alert('Nije dopušten pristup mikrofonu.');
  }
}

function stopAndSendWav() {
  if (!isRecording) return;
  isRecording = false;
  clearInterval(recTimer);

  const btn = document.getElementById('voiceBtn');
  btn.classList.remove('recording');
  btn.textContent = '🎤';

  const rate = audioCtx ? audioCtx.sampleRate : 44100;
  try { scriptNode?.disconnect(); } catch (_) {}
  try { micStream?.getTracks().forEach(t => t.stop()); } catch (_) {}
  try { audioCtx?.close(); } catch (_) {}

  if (!wavChunks.length) return;
  const dataUrl = encodeWavBase64(wavChunks, rate);
  wavChunks = [];
  const replyPayload = currentReply;
  cancelReply();

  if (activeRoom === 'main') {
    socket.emit('pubVoice', { audio: dataUrl, replyTo: replyPayload });
  } else {
    const toName = activeRoom.replace('pvt-', '');
    const target = onlineUsers.find(u => u.name.toLowerCase() === toName.toLowerCase());
    socket.emit('pvtVoice', { toId: target?.id, toName, audio: dataUrl, replyTo: replyPayload });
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

socket.on('userList', list => {
  onlineUsers = Array.isArray(list) ? list : [];
  renderUsers();
  refreshOnlineModSelect();
});

function renderUsers() {
  const cntEl = document.getElementById('userCount');
  if (cntEl) cntEl.textContent = `Online (${onlineUsers.length})`;
  const ul = document.getElementById('userList');
  if (!ul) return;
  ul.innerHTML = '';

  const sorted = [...onlineUsers].sort((a, b) => {
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
    if (a.isMod !== b.isMod) return a.isMod ? -1 : 1;
    return a.name.localeCompare(b.name, 'hr');
  });

  sorted.forEach(u => {
    const isUnread = pvtUnread.has(u.name.toLowerCase());
    const item = document.createElement('div');
    item.className = 'u-item' + (isUnread ? ' pvt-unread' : '');

    const row = document.createElement('div');
    row.className = 'u-row';
    const badge = u.isAdmin ? '👑 ' : (u.isMod ? '🛡️ ' : '');
    const muteIcon = u.isMuted ? '🔇 ' : '';
    const color = u.color || (u.isAdmin ? '#f9e2af' : '#89b4fa');
    row.innerHTML = `<span class="u-name" style="color:${color}">${badge}${muteIcon}${escHtml(u.name)}</span>` + (isUnread ? `<span class="pvt-badge">✉ PVT</span>` : '');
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

    const isSelf = me && u.name.toLowerCase() === me.name.toLowerCase();
    const canAdminControl = me?.isAdmin && !isSelf && !u.isAdmin;
    const canModControl = me?.isMod && !me?.isAdmin && !isSelf && !u.isAdmin && !u.isMod;

    if (canAdminControl || canModControl) {
      const adm = document.createElement('div');
      adm.className = 'adm-mini';
      const mAct = u.isMuted ? 'unmute' : 'mute';
      const mLbl = u.isMuted ? 'Unmute' : 'Mute';
      let btnsHtml = `<button class="mute" onclick="admAct('${mAct}','${escAttr(u.name)}')">${mLbl}</button><button onclick="admAct('kick','${escAttr(u.name)}')">Kick</button>`;
      if (canAdminControl) {
        btnsHtml += `<button class="ban" onclick="admAct('ban','${escAttr(u.name)}')">Ban</button>`;
      }
      adm.innerHTML = btnsHtml;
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
  if (confirm('Obrisati sve poruke u glavnoj sobi za sve korisnike?')) {
    socket.emit('clearMain');
  }
}

function openAdminModal() {
  refreshOnlineModSelect();
  socket.emit('getAdminData');
  document.getElementById('adminModal').style.display = 'flex';
}

function refreshOnlineModSelect() {
  const sel = document.getElementById('selOnlineMod');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="">-- Odaberi online korisnika --</option>';
  onlineUsers.forEach(u => {
    if (!u.isAdmin) {
      const opt = document.createElement('option');
      opt.value = u.name;
      opt.textContent = (u.isMod ? '🛡️ ' : '') + u.name;
      sel.appendChild(opt);
    }
  });
  if (cur) sel.value = cur;
}

function assignModFromPanel() {
  const sel = document.getElementById('selOnlineMod');
  const inp = document.getElementById('inpModName');
  const name = (inp?.value || sel?.value || '').trim();
  if (!name) return;
  socket.emit('adminAction', { type: 'toggleMod', name });
  if (inp) inp.value = '';
  if (sel) sel.value = '';
}

function admAct(type, name) { socket.emit('adminAction', { type, name }); }

socket.on('adminData', data => {
  const fill = (elId, arr, actType, label) => {
    const el = document.getElementById(elId);
    if (!el) return;
    el.innerHTML = arr.length ? '' : '<div style="font-size:12px;color:var(--muted);">Nema zapisa</div>';
    arr.forEach(n => {
      const r = document.createElement('div');
      r.className = 'adm-row';
      r.innerHTML = `<span>${escHtml(n)}</span><button onclick="admAct('${actType}','${escAttr(n)}')">${label}</button>`;
      el.appendChild(r);
    });
  };
  fill('admMods', data.moderators || [], 'toggleMod', 'Ukloni Mod');
  fill('admMuted', data.muted || [], 'unmute', 'Unmute');
  fill('admBanned', data.banned || [], 'unban', 'Unban');
  fill('admKicked', data.kicked || [], 'unkick', 'Unkick');
  fill('admReg', data.registered || [], 'delReg', 'Obriši');
});

function escHtml(s) { return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
function escAttr(s) { return String(s || '').replace(/'/g, "\\'"); }
