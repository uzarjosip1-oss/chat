const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 12 * 1024 * 1024,
  pingTimeout: 60000,
  pingInterval: 25000
});

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GIST_ID = process.env.GIST_ID || '';
const GIST_TOKEN = process.env.GIST_TOKEN || '';

let store = {
  adminPassword: process.env.ADMIN_PASSWORD || 'Carter15',
  pinnedNotice: '',
  registeredUsers: {}, // { lowerName: { name, passHash, color, isMod } }
  moderators: [],      // [ lowerName ]
  bannedNames: [],     // [ lowerName ]
  bannedIps: []        // [ ip ]
};

function hashPass(pass) {
  return crypto.createHash('sha256').update(String(pass || '')).digest('hex');
}

function normalizeNotice(val) {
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

function loadLocalData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        store.adminPassword = parsed.adminPassword || store.adminPassword;
        store.pinnedNotice = normalizeNotice(parsed.pinnedNotice);
        store.registeredUsers = parsed.registeredUsers || {};
        store.moderators = Array.isArray(parsed.moderators) ? parsed.moderators : [];
        store.bannedNames = Array.isArray(parsed.bannedNames) ? parsed.bannedNames : [];
        store.bannedIps = Array.isArray(parsed.bannedIps) ? parsed.bannedIps : [];
      }
    }
  } catch (e) {
    console.error('Greška pri učitavanju lokalnih podataka:', e.message);
  }
}

async function loadGistData() {
  if (!GIST_ID || !GIST_TOKEN) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: {
        Authorization: `Bearer ${GIST_TOKEN}`,
        Accept: 'application/vnd.github+json'
      }
    });
    if (!res.ok) return;
    const data = await res.json();
    const file = data.files && data.files['balkanci-chat-data.json'];
    if (file && file.content) {
      const parsed = JSON.parse(file.content);
      store.adminPassword = parsed.adminPassword || store.adminPassword;
      store.pinnedNotice = normalizeNotice(parsed.pinnedNotice);
      store.registeredUsers = parsed.registeredUsers || {};
      store.moderators = Array.isArray(parsed.moderators) ? parsed.moderators : [];
      store.bannedNames = Array.isArray(parsed.bannedNames) ? parsed.bannedNames : [];
      store.bannedIps = Array.isArray(parsed.bannedIps) ? parsed.bannedIps : [];
      fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
    }
  } catch (e) {
    console.error('Greška pri učitavanju Gista:', e.message);
  }
}

let saveTimeout = null;
function saveData() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
  } catch (e) {
    console.error('Greška pri spremanju lokalno:', e.message);
  }
  if (!GIST_ID || !GIST_TOKEN) return;
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(async () => {
    try {
      await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${GIST_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          files: {
            'balkanci-chat-data.json': {
              content: JSON.stringify(store, null, 2)
            }
          }
        })
      });
    } catch (e) {
      console.error('Greška pri spremanju na Gist:', e.message);
    }
  }, 1500);
}

loadLocalData();
loadGistData();

// PWA Manifest i ikona
app.get('/manifest.json', (req, res) => {
  res.json({
    name: 'Balkanci Chat',
    short_name: 'Balkanci',
    start_url: '/',
    display: 'standalone',
    background_color: '#0f172a',
    theme_color: '#0f172a',
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }
    ]
  });
});

app.get('/icon.svg', (req, res) => {
  res.type('image/svg+xml');
  res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
    <rect width="128" height="128" rx="28" fill="#1e293b"/>
    <path d="M28 40c0-8.8 7.2-16 16-16h40c8.8 0 16 7.2 16 16v32c0 8.8-7.2 16-16 16H54l-18 16V88h-2c-3.3 0-6-2.7-6-6V40z" fill="#38bdf8"/>
    <circle cx="50" cy="56" r="5" fill="#0f172a"/>
    <circle cx="64" cy="56" r="5" fill="#0f172a"/>
    <circle cx="78" cy="56" r="5" fill="#0f172a"/>
  </svg>`);
});

app.use(express.static(__dirname));

const onlineUsers = new Map();       // socketId -> userObj
const pendingDisconnects = new Map(); // lowerName -> timeout
const mainHistory = [];              // max 100 poruka
const pvtHistory = new Map();        // "userA::userB" -> [poruke]
const mutedUsers = new Set();        // lowerName
const floodTracker = new Map();      // socketId -> [timestamps]

const ALLOWED_COLORS = [
  '#38bdf8', '#4ade80', '#facc15', '#fb923c', '#f87171', '#f472b6',
  '#c084fc', '#818cf8', '#2dd4bf', '#a3e635', '#fbbf24', '#f97316',
  '#ef4444', '#ec4899', '#a855f7', '#6366f1', '#14b8a6', '#e2e8f0'
];

function sanitizeColor(c) {
  return ALLOWED_COLORS.includes(c) ? c : '#38bdf8';
}

function getClientIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return socket.handshake.address || 'unknown';
}

function pvtKey(a, b) {
  return [String(a).toLowerCase(), String(b).toLowerCase()].sort().join('::');
}

function checkFlood(socketId) {
  const now = Date.now();
  const list = (floodTracker.get(socketId) || []).filter(t => now - t < 5000);
  list.push(now);
  floodTracker.set(socketId, list);
  return list.length > 6;
}

function sanitizeReply(replyTo) {
  if (!replyTo || typeof replyTo !== 'object') return null;
  const from = String(replyTo.from || '').trim().slice(0, 24);
  const text = String(replyTo.text || '').trim().slice(0, 140);
  if (!from) return null;
  return { from, text };
}

function broadcastUsers() {
  const list = Array.from(onlineUsers.values()).map(u => ({
    name: u.name,
    color: u.color,
    status: u.status || '',
    isAdmin: !!u.isAdmin,
    isMod: !!u.isMod,
    isRegistered: !!u.isRegistered,
    isMuted: mutedUsers.has(u.name.toLowerCase())
  }));

  list.sort((a, b) => {
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
    if (a.isMod !== b.isMod) return a.isMod ? -1 : 1;
    return a.name.localeCompare(b.name, 'hr');
  });

  io.emit('userList', list);
}

function pushMainHistory(item) {
  mainHistory.push(item);
  if (mainHistory.length > 100) mainHistory.shift();
}

function pushPvtHistory(a, b, item) {
  const key = pvtKey(a, b);
  const arr = pvtHistory.get(key) || [];
  arr.push(item);
  if (arr.length > 100) arr.shift();
  pvtHistory.set(key, arr);
}

function cleanupGuestPvts(guestName) {
  const lower = guestName.toLowerCase();
  for (const key of Array.from(pvtHistory.keys())) {
    const parts = key.split('::');
    if (parts.includes(lower)) {
      pvtHistory.delete(key);
    }
  }
}

function sendAdminState(socket) {
  const u = onlineUsers.get(socket.id);
  if (!u || !u.isAdmin) return;
  socket.emit('adminData', {
    registeredUsers: Object.values(store.registeredUsers).map(r => ({
      name: r.name,
      color: r.color,
      isMod: store.moderators.includes(r.name.toLowerCase())
    })),
    moderators: store.moderators,
    bannedNames: store.bannedNames,
    bannedIps: store.bannedIps
  });
}

io.on('connection', (socket) => {
  const ip = getClientIp(socket);

  socket.emit('pinnedNotice', store.pinnedNotice);

  function completeJoin({ mode, name, password, color, status, isResume }) {
    if (store.bannedIps.includes(ip)) {
      socket.emit('authError', 'Vaša IP adresa je blokirana na ovom chatu.');
      return;
    }

    const cleanName = String(name || '').trim().replace(/\s+/g, ' ');
    if (!cleanName || cleanName.length < 2 || cleanName.length > 20) {
      socket.emit('authError', 'Nadimak mora imati između 2 i 20 znakova.');
      return;
    }
    if (!/^[a-zA-Z0-9čćžšđČĆŽŠĐ _.-]+$/.test(cleanName)) {
      socket.emit('authError', 'Nadimak sadrži nedozvoljene znakove.');
      return;
    }

    const lower = cleanName.toLowerCase();
    if (store.bannedNames.includes(lower)) {
      socket.emit('authError', 'Ovaj nadimak je trajno blokiran (Ban).');
      return;
    }

    let isAdmin = false;
    let isRegistered = false;
    let finalColor = sanitizeColor(color);

    if (lower === 'admin') {
      if (password !== store.adminPassword) {
        socket.emit('authError', 'Pogrešna Admin lozinka!');
        return;
      }
      isAdmin = true;
      isRegistered = true;
    } else if (mode === 'register') {
      if (store.registeredUsers[lower]) {
        socket.emit('authError', 'Taj nadimak je već registriran. Odaberite Prijava.');
        return;
      }
      if (!password || String(password).length < 4) {
        socket.emit('authError', 'Lozinka za registraciju mora imati najmanje 4 znaka.');
        return;
      }
      store.registeredUsers[lower] = {
        name: cleanName,
        passHash: hashPass(password),
        color: finalColor,
        isMod: false
      };
      isRegistered = true;
      saveData();
    } else if (mode === 'login') {
      const reg = store.registeredUsers[lower];
      if (!reg) {
        socket.emit('authError', 'Korisnik nije registriran. Odaberite Registracija ili Gost.');
        return;
      }
      if (reg.passHash !== hashPass(password)) {
        socket.emit('authError', 'Pogrešna lozinka!');
        return;
      }
      isRegistered = true;
      if (!color) finalColor = reg.color;
      else {
        reg.color = finalColor;
        saveData();
      }
    } else {
      if (store.registeredUsers[lower]) {
        socket.emit('authError', 'Taj nadimak je zaštićen lozinkom. Prijavite se pod tabom Prijava.');
        return;
      }
    }

    if (pendingDisconnects.has(lower)) {
      clearTimeout(pendingDisconnects.get(lower));
      pendingDisconnects.delete(lower);
    }

    let existingJoinAnnounced = false;
    for (const [oldId, oldUser] of onlineUsers.entries()) {
      if (oldUser.name.toLowerCase() === lower) {
        existingJoinAnnounced = true;
        onlineUsers.delete(oldId);
        const oldSock = io.sockets.sockets.get(oldId);
        if (oldSock && oldId !== socket.id) {
          oldSock.emit('forceDisconnect', 'Prijavili ste se s drugog uređaja ili kartice.');
          oldSock.disconnect(true);
        }
      }
    }

    const isMod = !isAdmin && store.moderators.includes(lower);

    const userObj = {
      id: socket.id,
      name: isAdmin ? 'Admin' : cleanName,
      color: finalColor,
      status: String(status || '').trim().slice(0, 40),
      isAdmin,
      isMod,
      isRegistered,
      ip
    };

    onlineUsers.set(socket.id, userObj);

    socket.emit('joinSuccess', {
      user: {
        name: userObj.name,
        color: userObj.color,
        status: userObj.status,
        isAdmin: userObj.isAdmin,
        isMod: userObj.isMod,
        isRegistered: userObj.isRegistered
      },
      pinnedNotice: store.pinnedNotice,
      history: mainHistory
    });

    broadcastUsers();
    if (isAdmin) sendAdminState(socket);

    if (!existingJoinAnnounced && !isResume) {
      const sysMsg = {
        id: 'sys-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        type: 'system',
        text: `${userObj.isAdmin ? '👑 ' : userObj.isMod ? '🛡️ ' : ''}${userObj.name} je ušao/la u sobu.`,
        time: Date.now()
      };
      pushMainHistory(sysMsg);
      io.emit('mainMsg', sysMsg);
    }
  }

  socket.on('join', (payload) => completeJoin({ ...payload, isResume: false }));
  socket.on('resume', (payload) => completeJoin({ ...payload, isResume: true }));

  socket.on('updateProfile', ({ color, status }) => {
    const u = onlineUsers.get(socket.id);
    if (!u) return;
    if (color) {
      u.color = sanitizeColor(color);
      const reg = store.registeredUsers[u.name.toLowerCase()];
      if (reg) {
        reg.color = u.color;
        saveData();
      }
    }
    if (typeof status === 'string') {
      u.status = status.trim().slice(0, 40);
    }
    broadcastUsers();
  });

  socket.on('pubMsg', ({ text, replyTo }) => {
    const u = onlineUsers.get(socket.id);
    if (!u) return;
    const lower = u.name.toLowerCase();
    if (mutedUsers.has(lower)) {
      socket.emit('sysNotice', 'Utišani ste (Mute) i ne možete slati poruke.');
      return;
    }
    if (!u.isAdmin && !u.isMod && checkFlood(socket.id)) {
      socket.emit('sysNotice', 'Polako! Šaljete poruke prebrzo.');
      return;
    }
    const clean = String(text || '').trim().slice(0, 1000);
    if (!clean) return;

    const msg = {
      id: 'm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      type: 'text',
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      text: clean,
      replyTo: sanitizeReply(replyTo),
      edited: false,
      time: Date.now()
    };
    pushMainHistory(msg);
    io.emit('mainMsg', msg);
  });

  socket.on('pubImg', ({ image, replyTo }) => {
    const u = onlineUsers.get(socket.id);
    if (!u) return;
    if (mutedUsers.has(u.name.toLowerCase())) {
      socket.emit('sysNotice', 'Utišani ste (Mute).');
      return;
    }
    if (!image || typeof image !== 'string' || !image.startsWith('data:image/')) return;
    if (image.length > 6 * 1024 * 1024) {
      socket.emit('sysNotice', 'Slika je prevelika (maksimalno 4 MB).');
      return;
    }
    const msg = {
      id: 'img-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      type: 'image',
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      image,
      replyTo: sanitizeReply(replyTo),
      time: Date.now()
    };
    pushMainHistory(msg);
    io.emit('mainMsg', msg);
  });

  socket.on('pubVoice', ({ audio, duration, replyTo }) => {
    const u = onlineUsers.get(socket.id);
    if (!u) return;
    if (mutedUsers.has(u.name.toLowerCase())) {
      socket.emit('sysNotice', 'Utišani ste (Mute).');
      return;
    }
    if (!audio || typeof audio !== 'string' || !audio.startsWith('data:audio/')) return;
    const msg = {
      id: 'voc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      type: 'voice',
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      audio,
      duration: Math.min(60, Math.max(1, Number(duration) || 1)),
      replyTo: sanitizeReply(replyTo),
      time: Date.now()
    };
    pushMainHistory(msg);
    io.emit('mainMsg', msg);
  });

  socket.on('editMsg', ({ id, newText, target }) => {
    const u = onlineUsers.get(socket.id);
    if (!u) return;
    const clean = String(newText || '').trim().slice(0, 1000);
    if (!clean) return;

    if (!target || target === 'main') {
      const msg = mainHistory.find(m => m.id === id && m.type === 'text');
      if (!msg || msg.from !== u.name) return;
      if (Date.now() - msg.time > 60000) return;
      msg.text = clean;
      msg.edited = true;
      io.emit('msgEdited', { target: 'main', id, text: clean });
    } else {
      const key = pvtKey(u.name, target);
      const arr = pvtHistory.get(key) || [];
      const msg = arr.find(m => m.id === id && m.type === 'text');
      if (!msg || msg.from !== u.name) return;
      if (Date.now() - msg.time > 60000) return;
      msg.text = clean;
      msg.edited = true;
      socket.emit('msgEdited', { target, id, text: clean });
      for (const [sid, peer] of onlineUsers.entries()) {
        if (peer.name.toLowerCase() === String(target).toLowerCase()) {
          io.to(sid).emit('msgEdited', { target: u.name, id, text: clean });
        }
      }
    }
  });

  socket.on('getPvtHistory', (peerName) => {
    const u = onlineUsers.get(socket.id);
    if (!u || !peerName) return;
    const key = pvtKey(u.name, peerName);
    socket.emit('pvtHistory', {
      peer: peerName,
      messages: pvtHistory.get(key) || []
    });
  });

  socket.on('pvtMsg', ({ to, text, replyTo }) => {
    const u = onlineUsers.get(socket.id);
    if (!u || !to) return;
    const clean = String(text || '').trim().slice(0, 1000);
    if (!clean) return;

    const msg = {
      id: 'pm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      type: 'text',
      from: u.name,
      to,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      text: clean,
      replyTo: sanitizeReply(replyTo),
      edited: false,
      time: Date.now()
    };
    pushPvtHistory(u.name, to, msg);
    socket.emit('pvtMsg', { peer: to, msg });
    for (const [sid, peer] of onlineUsers.entries()) {
      if (peer.name.toLowerCase() === String(to).toLowerCase()) {
        io.to(sid).emit('pvtMsg', { peer: u.name, msg });
      }
    }
  });

  socket.on('pvtImg', ({ to, image, replyTo }) => {
    const u = onlineUsers.get(socket.id);
    if (!u || !to || !image || !String(image).startsWith('data:image/')) return;
    const msg = {
      id: 'pimg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      type: 'image',
      from: u.name,
      to,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      image,
      replyTo: sanitizeReply(replyTo),
      time: Date.now()
    };
    pushPvtHistory(u.name, to, msg);
    socket.emit('pvtMsg', { peer: to, msg });
    for (const [sid, peer] of onlineUsers.entries()) {
      if (peer.name.toLowerCase() === String(to).toLowerCase()) {
        io.to(sid).emit('pvtMsg', { peer: u.name, msg });
      }
    }
  });

  socket.on('pvtVoice', ({ to, audio, duration, replyTo }) => {
    const u = onlineUsers.get(socket.id);
    if (!u || !to || !audio || !String(audio).startsWith('data:audio/')) return;
    const msg = {
      id: 'pvoc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      type: 'voice',
      from: u.name,
      to,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      audio,
      duration: Math.min(60, Math.max(1, Number(duration) || 1)),
      replyTo: sanitizeReply(replyTo),
      time: Date.now()
    };
    pushPvtHistory(u.name, to, msg);
    socket.emit('pvtMsg', { peer: to, msg });
    for (const [sid, peer] of onlineUsers.entries()) {
      if (peer.name.toLowerCase() === String(to).toLowerCase()) {
        io.to(sid).emit('pvtMsg', { peer: u.name, msg });
      }
    }
  });

  socket.on('setPinnedNotice', (rawText) => {
    const u = onlineUsers.get(socket.id);
    if (!u || (!u.isAdmin && !u.isMod)) return;
    store.pinnedNotice = normalizeNotice(rawText).slice(0, 220);
    saveData();
    io.emit('pinnedNotice', store.pinnedNotice);
  });

  socket.on('deleteMsg', ({ id, target }) => {
    const u = onlineUsers.get(socket.id);
    if (!u || (!u.isAdmin && !u.isMod)) return;

    if (!target || target === 'main') {
      const idx = mainHistory.findIndex(m => m.id === id);
      if (idx === -1) return;
      const targetMsg = mainHistory[idx];
      if (!u.isAdmin && (targetMsg.isAdmin || targetMsg.isMod)) return;
      mainHistory.splice(idx, 1);
      io.emit('msgDeleted', { target: 'main', id });
    }
  });

  socket.on('modAction', ({ action, targetName }) => {
    const actor = onlineUsers.get(socket.id);
    if (!actor || (!actor.isAdmin && !actor.isMod) || !targetName) return;

    const lowerTarget = String(targetName).toLowerCase();
    if (lowerTarget === 'admin') return;

    let targetSocketId = null;
    let targetUser = null;
    for (const [sid, usr] of onlineUsers.entries()) {
      if (usr.name.toLowerCase() === lowerTarget) {
        targetSocketId = sid;
        targetUser = usr;
        break;
      }
    }

    const targetIsMod = store.moderators.includes(lowerTarget) || (targetUser && targetUser.isMod);
    if (!actor.isAdmin && targetIsMod) return;

    if (action === 'mute') {
      if (mutedUsers.has(lowerTarget)) mutedUsers.delete(lowerTarget);
      else mutedUsers.add(lowerTarget);
      broadcastUsers();
      const sysMsg = {
        id: 'sys-' + Date.now(),
        type: 'system',
        text: `${actor.isAdmin ? '👑' : '🛡️'} ${actor.name} je ${mutedUsers.has(lowerTarget) ? 'utišao/la' : 'uklonio/la utišanje za'} korisnika ${targetName}.`,
        time: Date.now()
      };
      pushMainHistory(sysMsg);
      io.emit('mainMsg', sysMsg);
    } else if (action === 'kick') {
      if (targetSocketId) {
        const tSock = io.sockets.sockets.get(targetSocketId);
        if (tSock) {
          tSock.emit('forceDisconnect', `Izbacio/la vas je ${actor.isAdmin ? 'Admin' : 'Moderator'} (${actor.name}).`);
          tSock.disconnect(true);
        }
        onlineUsers.delete(targetSocketId);
        broadcastUsers();
      }
      const sysMsg = {
        id: 'sys-' + Date.now(),
        type: 'system',
        text: `${actor.isAdmin ? '👑' : '🛡️'} ${actor.name} je izbacio/la korisnika ${targetName} iz sobe.`,
        time: Date.now()
      };
      pushMainHistory(sysMsg);
      io.emit('mainMsg', sysMsg);
    } else if (action === 'ban' && actor.isAdmin) {
      if (!store.bannedNames.includes(lowerTarget)) store.bannedNames.push(lowerTarget);
      if (targetUser && targetUser.ip && !store.bannedIps.includes(targetUser.ip)) {
        store.bannedIps.push(targetUser.ip);
      }
      saveData();
      if (targetSocketId) {
        const tSock = io.sockets.sockets.get(targetSocketId);
        if (tSock) {
          tSock.emit('forceDisconnect', 'Trajno ste blokirani (Ban) od strane Admina.');
          tSock.disconnect(true);
        }
        onlineUsers.delete(targetSocketId);
      }
      broadcastUsers();
      sendAdminState(socket);
      const sysMsg = {
        id: 'sys-' + Date.now(),
        type: 'system',
        text: `👑 Admin je trajno blokirao (Ban) korisnika ${targetName}.`,
        time: Date.now()
      };
      pushMainHistory(sysMsg);
      io.emit('mainMsg', sysMsg);
    } else if (action === 'toggleMod' && actor.isAdmin) {
      const idx = store.moderators.indexOf(lowerTarget);
      let nowMod = false;
      if (idx === -1) {
        store.moderators.push(lowerTarget);
        nowMod = true;
      } else {
        store.moderators.splice(idx, 1);
        nowMod = false;
      }
      if (store.registeredUsers[lowerTarget]) {
        store.registeredUsers[lowerTarget].isMod = nowMod;
      }
      saveData();

      if (targetUser) {
        targetUser.isMod = nowMod;
        if (targetSocketId) {
          io.to(targetSocketId).emit('roleUpdated', { isAdmin: false, isMod: nowMod });
        }
      }
      broadcastUsers();
      sendAdminState(socket);
      const sysMsg = {
        id: 'sys-' + Date.now(),
        type: 'system',
        text: nowMod
          ? `👑 Admin je imenovao korisnika ${targetName} za 🛡️ Moderatora!`
          : `👑 Admin je uklonio status Moderatora korisniku ${targetName}.`,
        time: Date.now()
      };
      pushMainHistory(sysMsg);
      io.emit('mainMsg', sysMsg);
    }
  });

  socket.on('clearRoom', () => {
    const u = onlineUsers.get(socket.id);
    if (!u || !u.isAdmin) return;
    mainHistory.length = 0;
    io.emit('roomCleared');
  });

  socket.on('adminAction', ({ type, value }) => {
    const u = onlineUsers.get(socket.id);
    if (!u || !u.isAdmin) return;

    if (type === 'changeAdminPass') {
      const p = String(value || '').trim();
      if (p.length >= 4) {
        store.adminPassword = p;
        saveData();
        socket.emit('sysNotice', 'Admin lozinka je uspješno promijenjena.');
      }
    } else if (type === 'unbanName') {
      store.bannedNames = store.bannedNames.filter(n => n !== String(value).toLowerCase());
      saveData();
      sendAdminState(socket);
    } else if (type === 'unbanIp') {
      store.bannedIps = store.bannedIps.filter(i => i !== String(value));
      saveData();
      sendAdminState(socket);
    } else if (type === 'deleteReg') {
      const lower = String(value).toLowerCase();
      delete store.registeredUsers[lower];
      store.moderators = store.moderators.filter(m => m !== lower);
      saveData();
      sendAdminState(socket);
    }
  });

  socket.on('disconnect', () => {
    floodTracker.delete(socket.id);
    const u = onlineUsers.get(socket.id);
    if (!u) return;
    onlineUsers.delete(socket.id);
    broadcastUsers();

    const lower = u.name.toLowerCase();
    const timer = setTimeout(() => {
      pendingDisconnects.delete(lower);
      const stillHere = Array.from(onlineUsers.values()).some(x => x.name.toLowerCase() === lower);
      if (!stillHere) {
        if (!u.isRegistered && !u.isAdmin) {
          cleanupGuestPvts(u.name);
        }
        const sysMsg = {
          id: 'sys-' + Date.now(),
          type: 'system',
          text: `${u.name} je napustio/la sobu.`,
          time: Date.now()
        };
        pushMainHistory(sysMsg);
        io.emit('mainMsg', sysMsg);
      }
    }, 300000);

    pendingDisconnects.set(lower, timer);
  });
});

server.listen(PORT, () => {
  console.log(`Balkanci Chat v8.1 pokrenut na portu ${PORT}`);
});
