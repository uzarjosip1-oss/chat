const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 10 * 1024 * 1024,
  pingTimeout: 60000,
  pingInterval: 25000
});

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GIST_ID = process.env.GIST_ID || '';

// PWA Manifest & Icon
app.get('/manifest.json', (req, res) => {
  res.json({
    name: 'Balkanci Chat',
    short_name: 'Balkanci',
    start_url: '/',
    display: 'standalone',
    background_color: '#0f1117',
    theme_color: '#181b24',
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml'
      }
    ]
  });
});

app.get('/icon.svg', (req, res) => {
  res.type('image/svg+xml');
  res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
    <rect width="128" height="128" rx="28" fill="#181b24"/>
    <circle cx="64" cy="64" r="44" fill="#2563eb"/>
    <path d="M40 52h48v24a8 8 0 0 1-8 8H54l-14 12V52z" fill="#ffffff"/>
  </svg>`);
});

app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Persistent state
let persistentState = {
  adminPass: process.env.ADMIN_PASS || 'Carter15',
  users: {},      // nickLower -> { nick, pass, color, status }
  bans: {},       // ip -> { nick, reason, time }
  pinnedNotice: ''
};

function normalizeNotice(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '[object Object]' || trimmed === 'null' || trimmed === 'undefined') return '';
    return trimmed.slice(0, 240);
  }
  if (typeof val === 'object' && typeof val.text === 'string') {
    const trimmed = val.text.trim();
    if (trimmed === '[object Object]') return '';
    return trimmed.slice(0, 240);
  }
  return '';
}

function loadLocalData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed.adminPass) persistentState.adminPass = parsed.adminPass;
      if (parsed.users && typeof parsed.users === 'object') persistentState.users = parsed.users;
      if (parsed.bans && typeof parsed.bans === 'object') persistentState.bans = parsed.bans;
      persistentState.pinnedNotice = normalizeNotice(parsed.pinnedNotice);
    }
  } catch (err) {
    console.error('Error loading local data:', err.message);
  }
}

async function loadGistData() {
  if (!GITHUB_TOKEN || !GIST_ID) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: {
        Authorization: `token ${GITHUB_TOKEN}`,
        Accept: 'application/vnd.github.v3+json'
      }
    });
    if (!res.ok) return;
    const gist = await res.json();
    const file = gist.files && gist.files['balkanci-chat-data.json'];
    if (file && file.content) {
      const parsed = JSON.parse(file.content);
      if (parsed.adminPass) persistentState.adminPass = parsed.adminPass;
      if (parsed.users) persistentState.users = parsed.users;
      if (parsed.bans) persistentState.bans = parsed.bans;
      persistentState.pinnedNotice = normalizeNotice(parsed.pinnedNotice);
      saveLocalData();
    }
  } catch (err) {
    console.error('Error loading Gist data:', err.message);
  }
}

function saveLocalData() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(persistentState, null, 2), 'utf8');
  } catch (err) {
    console.error('Error saving local data:', err.message);
  }
}

let gistSaveTimer = null;
function scheduleSave() {
  saveLocalData();
  if (!GITHUB_TOKEN || !GIST_ID) return;
  clearTimeout(gistSaveTimer);
  gistSaveTimer = setTimeout(async () => {
    try {
      await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          Authorization: `token ${GITHUB_TOKEN}`,
          Accept: 'application/vnd.github.v3+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          files: {
            'balkanci-chat-data.json': {
              content: JSON.stringify(persistentState, null, 2)
            }
          }
        })
      });
    } catch (err) {
      console.error('Error saving Gist data:', err.message);
    }
  }, 1500);
}

loadLocalData();
loadGistData();

// Runtime state
const activeUsers = new Map();     // nickLower -> userObj
const socketToNick = new Map();    // socketId -> nickLower
const disconnectTimers = new Map(); // nickLower -> timeoutId
const mutedNicks = new Set();      // nickLower
const mainHistory = [];            // max 100 messages
const pvtHistories = new Map();    // pairKey -> array of messages (max 100)
const floodTracker = new Map();    // nickLower -> { lastText, lastMedia }

const MAX_HISTORY = 100;
const GRACE_PERIOD_MS = 5 * 60 * 1000; // 5 minutes for mobile tab switching

function getClientIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  if (fwd) return fwd.split(',')[0].trim();
  return socket.handshake.address || 'unknown';
}

function getPairKey(a, b) {
  return [a.toLowerCase(), b.toLowerCase()].sort().join('::');
}

function addMainHistory(msg) {
  mainHistory.push(msg);
  if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
}

function addPvtHistory(a, b, msg) {
  const key = getPairKey(a, b);
  if (!pvtHistories.has(key)) pvtHistories.set(key, []);
  const arr = pvtHistories.get(key);
  arr.push(msg);
  if (arr.length > MAX_HISTORY) arr.shift();
}

function clearGuestPvtHistory(nick) {
  const lower = nick.toLowerCase();
  for (const key of Array.from(pvtHistories.keys())) {
    const parts = key.split('::');
    if (parts.includes(lower)) {
      pvtHistories.delete(key);
    }
  }
}

function broadcastUsers() {
  const list = Array.from(activeUsers.values()).map(u => ({
    nick: u.nick,
    color: u.color,
    status: u.status || '',
    isAdmin: u.isAdmin,
    isRegistered: u.isRegistered,
    isMuted: mutedNicks.has(u.nick.toLowerCase())
  }));
  list.sort((a, b) => {
    if (a.isAdmin && !b.isAdmin) return -1;
    if (!a.isAdmin && b.isAdmin) return 1;
    return a.nick.localeCompare(b.nick, 'hr');
  });
  io.emit('userList', list);
}

function sanitizeReply(replyTo) {
  if (!replyTo || typeof replyTo !== 'object') return null;
  const from = typeof replyTo.from === 'string' ? replyTo.from.trim().slice(0, 30) : '';
  const text = typeof replyTo.text === 'string' ? replyTo.text.trim().slice(0, 140) : '';
  if (!from) return null;
  return { from, text };
}

function checkFlood(nickLower, isAdmin, isMedia) {
  if (isAdmin) return true;
  const now = Date.now();
  const entry = floodTracker.get(nickLower) || { lastText: 0, lastMedia: 0 };
  if (isMedia) {
    if (now - entry.lastMedia < 4000) return false;
    entry.lastMedia = now;
  } else {
    if (now - entry.lastText < 800) return false;
    entry.lastText = now;
  }
  floodTracker.set(nickLower, entry);
  return true;
}

function genMsgId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

io.on('connection', (socket) => {
  const clientIp = getClientIp(socket);

  // Send current pinned notice immediately on connect
  socket.emit('pinnedNotice', persistentState.pinnedNotice || '');

  function completeLogin(nick, color, isAdmin, isRegistered, isResume = false) {
    const lower = nick.toLowerCase();

    if (!isAdmin && persistentState.bans[clientIp]) {
      socket.emit('loginError', 'Pristup vam je zabranjen (Ban).');
      return;
    }

    // Cancel pending grace disconnect if reconnecting
    if (disconnectTimers.has(lower)) {
      clearTimeout(disconnectTimers.get(lower));
      disconnectTimers.delete(lower);
    }

    // If already online on another socket, replace socket cleanly
    const existing = activeUsers.get(lower);
    if (existing && existing.socketId && existing.socketId !== socket.id) {
      const oldSock = io.sockets.sockets.get(existing.socketId);
      if (oldSock) {
        socketToNick.delete(existing.socketId);
        oldSock.emit('forceLogout', 'Prijavljeni ste s drugog uređaja ili kartice.');
        oldSock.disconnect(true);
      }
    }

    const savedProfile = persistentState.users[lower];
    const finalColor = color || (savedProfile && savedProfile.color) || '#60a5fa';
    const finalStatus = (existing && existing.status) || (savedProfile && savedProfile.status) || '';

    const userObj = {
      nick,
      color: finalColor,
      status: finalStatus,
      isAdmin: Boolean(isAdmin),
      isRegistered: Boolean(isRegistered),
      ip: clientIp,
      socketId: socket.id
    };

    activeUsers.set(lower, userObj);
    socketToNick.set(socket.id, lower);

    socket.emit('loginSuccess', {
      nick: userObj.nick,
      color: userObj.color,
      status: userObj.status,
      isAdmin: userObj.isAdmin,
      isRegistered: userObj.isRegistered,
      pinnedNotice: persistentState.pinnedNotice || ''
    });

    socket.emit('mainHistory', mainHistory);
    broadcastUsers();

    if (!existing && !isResume) {
      const sysMsg = {
        id: genMsgId(),
        type: 'system',
        text: `${userObj.isAdmin ? '👑 ' : ''}${userObj.nick} je ušao/la u sobu.`,
        time: Date.now()
      };
      addMainHistory(sysMsg);
      io.emit('pubMsg', sysMsg);
    }
  }

  socket.on('join', (data) => {
    if (!data || typeof data !== 'object') return;
    const mode = data.mode || 'guest'; // guest | login | register
    const rawNick = (data.nick || '').trim();
    const pass = (data.pass || '').trim();
    const color = (data.color || '#60a5fa').trim();

    if (!rawNick || rawNick.length < 2 || rawNick.length > 20) {
      socket.emit('loginError', 'Nadimak mora imati između 2 i 20 znakova.');
      return;
    }

    if (!/^[a-zA-Z0-9čćžšđČĆŽŠĐ._-]+$/.test(rawNick)) {
      socket.emit('loginError', 'Nadimak sadrži nedopuštene znakove.');
      return;
    }

    const lower = rawNick.toLowerCase();

    if (!persistentState.bans[clientIp]) {
      // ok
    } else if (lower !== 'admin') {
      socket.emit('loginError', 'Vaša IP adresa je blokirana.');
      return;
    }

    // Admin login check
    if (lower === 'admin') {
      if (pass !== persistentState.adminPass) {
        socket.emit('loginError', 'Pogrešna Admin lozinka!');
        return;
      }
      completeLogin('Admin', color, true, true, false);
      return;
    }

    const regUser = persistentState.users[lower];

    if (mode === 'register') {
      if (regUser) {
        socket.emit('loginError', 'Taj nadimak je već registriran. Odaberite Prijava.');
        return;
      }
      if (activeUsers.has(lower)) {
        socket.emit('loginError', 'Taj nadimak trenutno koristi gost u sobi.');
        return;
      }
      if (!pass || pass.length < 3) {
        socket.emit('loginError', 'Lozinka za registraciju mora imati najmanje 3 znaka.');
        return;
      }
      persistentState.users[lower] = {
        nick: rawNick,
        pass,
        color,
        status: ''
      };
      scheduleSave();
      completeLogin(rawNick, color, false, true, false);
      return;
    }

    if (mode === 'login') {
      if (!regUser) {
        socket.emit('loginError', 'Nadimak nije registriran. Odaberite Registracija ili Gost.');
        return;
      }
      if (regUser.pass !== pass) {
        socket.emit('loginError', 'Pogrešna lozinka za ovaj nadimak.');
        return;
      }
      if (color) {
        regUser.color = color;
        scheduleSave();
      }
      completeLogin(regUser.nick, regUser.color, false, true, false);
      return;
    }

    // Guest mode
    if (regUser) {
      socket.emit('loginError', 'Ovaj nadimak je registriran! Unesite lozinku pod Prijava.');
      return;
    }
    if (activeUsers.has(lower)) {
      socket.emit('loginError', 'Taj nadimak je trenutno zauzet u sobi.');
      return;
    }
    completeLogin(rawNick, color, false, false, false);
  });

  socket.on('resume', (data) => {
    if (!data || !data.nick) return;
    const rawNick = String(data.nick).trim();
    const lower = rawNick.toLowerCase();
    const pass = (data.pass || '').trim();
    const color = (data.color || '#60a5fa').trim();

    if (lower === 'admin') {
      if (pass === persistentState.adminPass) {
        completeLogin('Admin', color, true, true, true);
      }
      return;
    }

    const regUser = persistentState.users[lower];
    if (regUser) {
      if (regUser.pass === pass) {
        completeLogin(regUser.nick, color || regUser.color, false, true, true);
      }
      return;
    }

    if (!activeUsers.has(lower) || disconnectTimers.has(lower)) {
      completeLogin(rawNick, color, false, false, true);
    }
  });

  function getCurrentUser() {
    const lower = socketToNick.get(socket.id);
    if (!lower) return null;
    return activeUsers.get(lower) || null;
  }

  // Public message
  socket.on('pubMsg', (data) => {
    const user = getCurrentUser();
    if (!user || !data) return;
    const lower = user.nick.toLowerCase();

    if (mutedNicks.has(lower) && !user.isAdmin) {
      socket.emit('systemNotice', 'Utišani ste od strane Admina.');
      return;
    }

    const text = typeof data.text === 'string' ? data.text.trim().slice(0, 800) : '';
    if (!text) return;

    if (!checkFlood(lower, user.isAdmin, false)) {
      socket.emit('systemNotice', 'Polako! Prebrzo šaljete poruke.');
      return;
    }

    const msg = {
      id: genMsgId(),
      type: 'chat',
      from: user.nick,
      color: user.color,
      isAdmin: user.isAdmin,
      text,
      replyTo: sanitizeReply(data.replyTo),
      time: Date.now()
    };

    addMainHistory(msg);
    io.emit('pubMsg', msg);
  });

  // Public image
  socket.on('pubImage', (data) => {
    const user = getCurrentUser();
    if (!user || !data || typeof data.image !== 'string') return;
    const lower = user.nick.toLowerCase();

    if (mutedNicks.has(lower) && !user.isAdmin) {
      socket.emit('systemNotice', 'Utišani ste od strane Admina.');
      return;
    }

    if (!data.image.startsWith('data:image/')) return;
    if (!checkFlood(lower, user.isAdmin, true)) {
      socket.emit('systemNotice', 'Pričekajte par sekundi prije slanja nove slike.');
      return;
    }

    const msg = {
      id: genMsgId(),
      type: 'image',
      from: user.nick,
      color: user.color,
      isAdmin: user.isAdmin,
      image: data.image,
      replyTo: sanitizeReply(data.replyTo),
      time: Date.now()
    };

    addMainHistory(msg);
    io.emit('pubMsg', msg);
  });

  // Public voice
  socket.on('pubVoice', (data) => {
    const user = getCurrentUser();
    if (!user || !data || typeof data.audio !== 'string') return;
    const lower = user.nick.toLowerCase();

    if (mutedNicks.has(lower) && !user.isAdmin) {
      socket.emit('systemNotice', 'Utišani ste od strane Admina.');
      return;
    }

    if (!data.audio.startsWith('data:audio/')) return;
    if (!checkFlood(lower, user.isAdmin, true)) {
      socket.emit('systemNotice', 'Pričekajte par sekundi prije nove glasovne poruke.');
      return;
    }

    const msg = {
      id: genMsgId(),
      type: 'voice',
      from: user.nick,
      color: user.color,
      isAdmin: user.isAdmin,
      audio: data.audio,
      duration: Number(data.duration) || 0,
      replyTo: sanitizeReply(data.replyTo),
      time: Date.now()
    };

    addMainHistory(msg);
    io.emit('pubMsg', msg);
  });

  // Edit own message within 60 seconds
  socket.on('editMsg', (data) => {
    const user = getCurrentUser();
    if (!user || !data || !data.id) return;
    const newText = typeof data.text === 'string' ? data.text.trim().slice(0, 800) : '';
    if (!newText) return;

    const target = mainHistory.find(m => m.id === data.id && m.type === 'chat');
    if (!target) return;
    if (target.from.toLowerCase() !== user.nick.toLowerCase() && !user.isAdmin) return;
    if (!user.isAdmin && Date.now() - target.time > 65000) {
      socket.emit('systemNotice', 'Vrijeme za uređivanje poruke (60s) je isteklo.');
      return;
    }

    target.text = newText;
    target.edited = true;
    io.emit('msgEdited', { id: target.id, text: newText });
  });

  // Delete single message (Admin)
  socket.on('deleteMsg', (msgId) => {
    const user = getCurrentUser();
    if (!user || !user.isAdmin || !msgId) return;
    const idx = mainHistory.findIndex(m => m.id === msgId);
    if (idx !== -1) mainHistory.splice(idx, 1);
    io.emit('msgDeleted', msgId);
  });

  // Private messages
  socket.on('getPvtHistory', (targetNick) => {
    const user = getCurrentUser();
    if (!user || !targetNick) return;
    const key = getPairKey(user.nick, String(targetNick));
    socket.emit('pvtHistory', {
      withNick: String(targetNick),
      messages: pvtHistories.get(key) || []
    });
  });

  socket.on('pvtMsg', (data) => {
    const user = getCurrentUser();
    if (!user || !data || !data.to) return;
    const targetLower = String(data.to).trim().toLowerCase();
    const targetUser = activeUsers.get(targetLower);
    if (!targetUser) {
      socket.emit('systemNotice', 'Korisnik više nije online.');
      return;
    }

    const text = typeof data.text === 'string' ? data.text.trim().slice(0, 800) : '';
    if (!text) return;

    const msg = {
      id: genMsgId(),
      type: 'chat',
      from: user.nick,
      to: targetUser.nick,
      color: user.color,
      isAdmin: user.isAdmin,
      text,
      replyTo: sanitizeReply(data.replyTo),
      time: Date.now()
    };

    addPvtHistory(user.nick, targetUser.nick, msg);
    socket.emit('pvtMsg', msg);
    if (targetUser.socketId && targetUser.socketId !== socket.id) {
      io.to(targetUser.socketId).emit('pvtMsg', msg);
    }
  });

  socket.on('pvtImage', (data) => {
    const user = getCurrentUser();
    if (!user || !data || !data.to || typeof data.image !== 'string') return;
    if (!data.image.startsWith('data:image/')) return;
    const targetLower = String(data.to).trim().toLowerCase();
    const targetUser = activeUsers.get(targetLower);
    if (!targetUser) return;

    const msg = {
      id: genMsgId(),
      type: 'image',
      from: user.nick,
      to: targetUser.nick,
      color: user.color,
      isAdmin: user.isAdmin,
      image: data.image,
      replyTo: sanitizeReply(data.replyTo),
      time: Date.now()
    };

    addPvtHistory(user.nick, targetUser.nick, msg);
    socket.emit('pvtMsg', msg);
    if (targetUser.socketId && targetUser.socketId !== socket.id) {
      io.to(targetUser.socketId).emit('pvtMsg', msg);
    }
  });

  socket.on('pvtVoice', (data) => {
    const user = getCurrentUser();
    if (!user || !data || !data.to || typeof data.audio !== 'string') return;
    if (!data.audio.startsWith('data:audio/')) return;
    const targetLower = String(data.to).trim().toLowerCase();
    const targetUser = activeUsers.get(targetLower);
    if (!targetUser) return;

    const msg = {
      id: genMsgId(),
      type: 'voice',
      from: user.nick,
      to: targetUser.nick,
      color: user.color,
      isAdmin: user.isAdmin,
      audio: data.audio,
      duration: Number(data.duration) || 0,
      replyTo: sanitizeReply(data.replyTo),
      time: Date.now()
    };

    addPvtHistory(user.nick, targetUser.nick, msg);
    socket.emit('pvtMsg', msg);
    if (targetUser.socketId && targetUser.socketId !== socket.id) {
      io.to(targetUser.socketId).emit('pvtMsg', msg);
    }
  });

  // Update color & status
  socket.on('changeColor', (newColor) => {
    const user = getCurrentUser();
    if (!user || typeof newColor !== 'string') return;
    user.color = newColor.trim().slice(0, 20);
    const lower = user.nick.toLowerCase();
    if (persistentState.users[lower]) {
      persistentState.users[lower].color = user.color;
      scheduleSave();
    }
    broadcastUsers();
  });

  socket.on('setStatus', (newStatus) => {
    const user = getCurrentUser();
    if (!user) return;
    user.status = typeof newStatus === 'string' ? newStatus.trim().slice(0, 45) : '';
    const lower = user.nick.toLowerCase();
    if (persistentState.users[lower]) {
      persistentState.users[lower].status = user.status;
      scheduleSave();
    }
    broadcastUsers();
  });

  // Pinned Notice (Admin)
  function handleSetPinnedNotice(payload) {
    const user = getCurrentUser();
    if (!user || !user.isAdmin) return;
    const clean = normalizeNotice(payload);
    persistentState.pinnedNotice = clean;
    scheduleSave();
    io.emit('pinnedNotice', clean);
  }

  socket.on('setPinnedNotice', handleSetPinnedNotice);
  socket.on('setPin', handleSetPinnedNotice);
  socket.on('pinNotice', handleSetPinnedNotice);

  // Admin actions
  socket.on('clearMainRoom', () => {
    const user = getCurrentUser();
    if (!user || !user.isAdmin) return;
    mainHistory.length = 0;
    io.emit('mainCleared');
  });

  socket.on('adminMute', (targetNick) => {
    const user = getCurrentUser();
    if (!user || !user.isAdmin || !targetNick) return;
    const lower = String(targetNick).toLowerCase();
    if (lower === 'admin') return;
    if (mutedNicks.has(lower)) {
      mutedNicks.delete(lower);
    } else {
      mutedNicks.add(lower);
    }
    broadcastUsers();
  });

  socket.on('adminKick', (targetNick) => {
    const user = getCurrentUser();
    if (!user || !user.isAdmin || !targetNick) return;
    const lower = String(targetNick).toLowerCase();
    if (lower === 'admin') return;
    const target = activeUsers.get(lower);
    if (!target) return;

    if (!target.isRegistered) {
      clearGuestPvtHistory(target.nick);
    }
    activeUsers.delete(lower);
    if (target.socketId) {
      socketToNick.delete(target.socketId);
      const tSock = io.sockets.sockets.get(target.socketId);
      if (tSock) {
        tSock.emit('kicked', 'Izbacili ste se ili vas je Admin izbacio iz sobe.');
        tSock.disconnect(true);
      }
    }
    const sysMsg = {
      id: genMsgId(),
      type: 'system',
      text: `⚠️ ${target.nick} je izbačen/a iz sobe.`,
      time: Date.now()
    };
    addMainHistory(sysMsg);
    io.emit('pubMsg', sysMsg);
    broadcastUsers();
  });

  socket.on('adminBan', (targetNick) => {
    const user = getCurrentUser();
    if (!user || !user.isAdmin || !targetNick) return;
    const lower = String(targetNick).toLowerCase();
    if (lower === 'admin') return;
    const target = activeUsers.get(lower);
    if (!target) return;

    if (target.ip && target.ip !== 'unknown') {
      persistentState.bans[target.ip] = {
        nick: target.nick,
        time: Date.now()
      };
      scheduleSave();
    }

    if (!target.isRegistered) {
      clearGuestPvtHistory(target.nick);
    }
    activeUsers.delete(lower);
    if (target.socketId) {
      socketToNick.delete(target.socketId);
      const tSock = io.sockets.sockets.get(target.socketId);
      if (tSock) {
        tSock.emit('kicked', 'Dobili ste trajni Ban od Admina.');
        tSock.disconnect(true);
      }
    }
    const sysMsg = {
      id: genMsgId(),
      type: 'system',
      text: `⛔ ${target.nick} je trajno blokiran/a (Ban).`,
      time: Date.now()
    };
    addMainHistory(sysMsg);
    io.emit('pubMsg', sysMsg);
    broadcastUsers();
  });

  socket.on('getAdminData', () => {
    const user = getCurrentUser();
    if (!user || !user.isAdmin) return;
    socket.emit('adminData', {
      users: Object.values(persistentState.users).map(u => ({
        nick: u.nick,
        color: u.color,
        status: u.status || ''
      })),
      bans: persistentState.bans
    });
  });

  socket.on('adminUnban', (ip) => {
    const user = getCurrentUser();
    if (!user || !user.isAdmin || !ip) return;
    delete persistentState.bans[ip];
    scheduleSave();
    socket.emit('adminData', {
      users: Object.values(persistentState.users).map(u => ({
        nick: u.nick,
        color: u.color,
        status: u.status || ''
      })),
      bans: persistentState.bans
    });
  });

  socket.on('adminDeleteReg', (nick) => {
    const user = getCurrentUser();
    if (!user || !user.isAdmin || !nick) return;
    delete persistentState.users[String(nick).toLowerCase()];
    scheduleSave();
    socket.emit('adminData', {
      users: Object.values(persistentState.users).map(u => ({
        nick: u.nick,
        color: u.color,
        status: u.status || ''
      })),
      bans: persistentState.bans
    });
  });

  socket.on('adminChangePass', (newPass) => {
    const user = getCurrentUser();
    if (!user || !user.isAdmin || typeof newPass !== 'string') return;
    const clean = newPass.trim();
    if (clean.length < 4) return;
    persistentState.adminPass = clean;
    scheduleSave();
    socket.emit('systemNotice', 'Admin lozinka je uspješno promijenjena!');
  });

  // Explicit logout
  socket.on('logoutUser', () => {
    const lower = socketToNick.get(socket.id);
    if (!lower) return;
    socketToNick.delete(socket.id);
    if (disconnectTimers.has(lower)) {
      clearTimeout(disconnectTimers.get(lower));
      disconnectTimers.delete(lower);
    }
    const user = activeUsers.get(lower);
    if (user) {
      if (!user.isRegistered) {
        clearGuestPvtHistory(user.nick);
      }
      activeUsers.delete(lower);
      const sysMsg = {
        id: genMsgId(),
        type: 'system',
        text: `${user.nick} je napustio/la sobu.`,
        time: Date.now()
      };
      addMainHistory(sysMsg);
      io.emit('pubMsg', sysMsg);
      broadcastUsers();
    }
  });

  // Disconnect with 5-minute grace period for mobile tab switch
  socket.on('disconnect', () => {
    const lower = socketToNick.get(socket.id);
    if (!lower) return;
    socketToNick.delete(socket.id);

    const user = activeUsers.get(lower);
    if (!user) return;

    if (disconnectTimers.has(lower)) {
      clearTimeout(disconnectTimers.get(lower));
    }

    const timer = setTimeout(() => {
      disconnectTimers.delete(lower);
      const current = activeUsers.get(lower);
      if (current && !socketToNick.has(current.socketId)) {
        if (!current.isRegistered) {
          clearGuestPvtHistory(current.nick);
        }
        activeUsers.delete(lower);
        const sysMsg = {
          id: genMsgId(),
          type: 'system',
          text: `${current.nick} je napustio/la sobu.`,
          time: Date.now()
        };
        addMainHistory(sysMsg);
        io.emit('pubMsg', sysMsg);
        broadcastUsers();
      }
    }, GRACE_PERIOD_MS);

    disconnectTimers.set(lower, timer);
  });
});

server.listen(PORT, () => {
  console.log(`Balkanci Chat v7.1 running on port ${PORT}`);
});
