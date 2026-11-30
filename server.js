const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 5 * 1024 * 1024,
  pingTimeout: 60000,
  pingInterval: 25000
});

const PORT = process.env.PORT || 3000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'Carter15';
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GIST_ID = process.env.GIST_ID || '';

const PALETTE = [
  '#38bdf8', '#f472b6', '#4ade80', '#facc15', '#fb923c', '#a78bfa',
  '#2dd4bf', '#f87171', '#60a5fa', '#e879f9', '#34d399', '#fbbf24',
  '#f43f5e', '#818cf8', '#22d3ee', '#a3e635', '#c084fc', '#fb7185'
];

let store = {
  users: {},       // lowerNick -> { nick, passHash, color, isMod, createdAt }
  bans: {},        // lowerNick -> { reason, by, at }
  ipBans: {},      // ip -> { nick, by, at }
  pinnedNotice: '' // čisti string, prazan dok se ne zada
};

function normalizeNotice(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '[object Object]' || trimmed === 'null' || trimmed === 'undefined') return '';
    return trimmed.slice(0, 280);
  }
  if (typeof val === 'object' && typeof val.text === 'string') {
    return normalizeNotice(val.text);
  }
  return '';
}

function hashPass(p) {
  return crypto.createHash('sha256').update(String(p || '')).digest('hex');
}

function loadStoreLocal() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (raw && typeof raw === 'object') {
        store.users = raw.users || {};
        store.bans = raw.bans || {};
        store.ipBans = raw.ipBans || {};
        store.pinnedNotice = normalizeNotice(raw.pinnedNotice);
      }
    }
  } catch (e) {
    console.error('Greška pri učitavanju lokalne baze:', e.message);
  }
}

async function loadStoreGist() {
  if (!GITHUB_TOKEN || !GIST_ID) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: {
        'Authorization': `Bearer ${GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'BalkanciChat-v7'
      }
    });
    if (!res.ok) return;
    const data = await res.json();
    const file = data.files && data.files['chat-data.json'];
    if (file && file.content) {
      const parsed = JSON.parse(file.content);
      if (parsed && typeof parsed === 'object') {
        store.users = parsed.users || store.users;
        store.bans = parsed.bans || store.bans;
        store.ipBans = parsed.ipBans || store.ipBans;
        store.pinnedNotice = normalizeNotice(parsed.pinnedNotice);
        fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), 'utf8');
      }
    }
  } catch (e) {
    console.error('Greška pri učitavanju s Gista:', e.message);
  }
}

let gistSaveTimer = null;
function saveStore() {
  store.pinnedNotice = normalizeNotice(store.pinnedNotice);
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), 'utf8');
  } catch (e) {
    console.error('Greška pri lokalnom spremanju:', e.message);
  }
  if (!GITHUB_TOKEN || !GIST_ID) return;
  if (gistSaveTimer) clearTimeout(gistSaveTimer);
  gistSaveTimer = setTimeout(async () => {
    try {
      await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${GITHUB_TOKEN}`,
          'Accept': 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'BalkanciChat-v7'
        },
        body: JSON.stringify({
          files: {
            'chat-data.json': { content: JSON.stringify(store, null, 2) }
          }
        })
      });
    } catch (e) {
      console.error('Greška pri spremanju na Gist:', e.message);
    }
  }, 1200);
}

loadStoreLocal();
loadStoreGist();

// PWA manifest & ikona
app.get('/manifest.json', (req, res) => {
  res.json({
    name: 'Balkanci Chat',
    short_name: 'BalkanciChat',
    start_url: '/',
    display: 'standalone',
    background_color: '#0b1120',
    theme_color: '#0f172a',
    icons: [
      { src: '/icon.svg', sizes: '192x192', type: 'image/svg+xml' },
      { src: '/icon.svg', sizes: '512x512', type: 'image/svg+xml' }
    ]
  });
});

app.get('/icon.svg', (req, res) => {
  res.type('image/svg+xml').send(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">` +
    `<rect width="120" height="120" rx="28" fill="#0f172a"/>` +
    `<circle cx="60" cy="60" r="42" fill="#2563eb"/>` +
    `<text x="60" y="73" font-size="44" text-anchor="middle" fill="#ffffff" font-family="Arial,sans-serif" font-weight="bold">BC</text>` +
    `</svg>`
  );
});

app.use(express.static(__dirname));

// Stanje sobe
const activeUsers = new Map();       // lowerNick -> userObj
const disconnectedTimers = new Map(); // lowerNick -> timeoutId
const mutedUsers = new Set();        // lowerNick
const mainHistory = [];              // zadnjih 100 poruka
const pvtHistory = new Map();        // pairKey -> array zadnjih 100 poruka
const floodMap = new Map();          // lowerNick -> { lastText, lastMedia }

function getPairKey(a, b) {
  return [String(a).toLowerCase(), String(b).toLowerCase()].sort().join('::');
}

function getClientIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return socket.handshake.address || '';
}

function timeStr() {
  const now = new Date();
  return now.toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zagreb' });
}

function makeMsgId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

function pushMainHistory(item) {
  mainHistory.push(item);
  if (mainHistory.length > 100) mainHistory.shift();
}

function pushPvtHistory(a, b, item) {
  const key = getPairKey(a, b);
  if (!pvtHistory.has(key)) pvtHistory.set(key, []);
  const arr = pvtHistory.get(key);
  arr.push(item);
  if (arr.length > 100) arr.shift();
}

function purgeGuestPvt(nick) {
  const lower = String(nick || '').toLowerCase();
  if (!lower) return;
  for (const key of Array.from(pvtHistory.keys())) {
    if (key.split('::').includes(lower)) {
      pvtHistory.delete(key);
    }
  }
}

function sanitizeReply(replyTo) {
  if (!replyTo || typeof replyTo !== 'object') return null;
  const from = String(replyTo.from || '').trim().slice(0, 24);
  const text = String(replyTo.text || '').trim().slice(0, 140);
  if (!from) return null;
  return { from, text: text || 'Poruka' };
}

function checkFlood(user, isMedia) {
  if (user.isAdmin || user.isMod) return true;
  const now = Date.now();
  const entry = floodMap.get(user.lower) || { lastText: 0, lastMedia: 0 };
  if (isMedia) {
    if (now - entry.lastMedia < 4000) return false;
    entry.lastMedia = now;
  } else {
    if (now - entry.lastText < 800) return false;
    entry.lastText = now;
  }
  floodMap.set(user.lower, entry);
  return true;
}

function broadcastUsers() {
  const list = Array.from(activeUsers.values()).map(u => ({
    nick: u.nick,
    color: u.color,
    isAdmin: !!u.isAdmin,
    isMod: !!u.isMod,
    isGuest: !!u.isGuest,
    isMuted: mutedUsers.has(u.lower),
    statusType: u.statusType || 'online',
    statusText: u.statusText || ''
  }));
  list.sort((a, b) => {
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
    if (a.isMod !== b.isMod) return a.isMod ? -1 : 1;
    return a.nick.localeCompare(b.nick, 'hr');
  });
  io.emit('userList', list);
}

function emitSystemMain(text) {
  const msg = { id: makeMsgId(), type: 'system', text, time: timeStr() };
  pushMainHistory(msg);
  io.emit('sysMsg', msg);
}

io.on('connection', (socket) => {
  socket.emit('pinnedNotice', store.pinnedNotice);

  function completeJoin(userObj, isResume) {
    const prevTimer = disconnectedTimers.get(userObj.lower);
    if (prevTimer) {
      clearTimeout(prevTimer);
      disconnectedTimers.delete(userObj.lower);
    }

    const existing = activeUsers.get(userObj.lower);
    if (existing && existing.socketId !== socket.id) {
      const oldSock = io.sockets.sockets.get(existing.socketId);
      if (oldSock) oldSock.disconnect(true);
    }

    userObj.socketId = socket.id;
    userObj.ip = getClientIp(socket);
    activeUsers.set(userObj.lower, userObj);
    socket.data.userLower = userObj.lower;

    socket.emit('joined', {
      nick: userObj.nick,
      color: userObj.color,
      isAdmin: !!userObj.isAdmin,
      isMod: !!userObj.isMod,
      isGuest: !!userObj.isGuest,
      statusType: userObj.statusType || 'online',
      statusText: userObj.statusText || '',
      pinnedNotice: store.pinnedNotice
    });

    socket.emit('mainHistory', mainHistory);
    broadcastUsers();

    if (!isResume) {
      emitSystemMain(`${userObj.isAdmin ? '👑 ' : (userObj.isMod ? '🛡️ ' : '')}${userObj.nick} je ušao/la u sobu.`);
    }
  }

  socket.on('join', (payload = {}) => {
    const mode = payload.mode || 'guest';
    const rawNick = String(payload.nick || '').trim().replace(/\s+/g, ' ');
    const pass = String(payload.pass || '');
    const color = PALETTE.includes(payload.color) ? payload.color : PALETTE[0];
    const ip = getClientIp(socket);

    if (!rawNick || rawNick.length < 2 || rawNick.length > 20) {
      return socket.emit('joinError', 'Nadimak mora imati između 2 i 20 znakova.');
    }
    if (!/^[a-zA-Z0-9čćžšđČĆŽŠĐ._-]+$/.test(rawNick)) {
      return socket.emit('joinError', 'Nadimak smije sadržavati samo slova, brojke, točku, crticu i donju crtu.');
    }

    const lower = rawNick.toLowerCase();

    if (store.bans[lower] || (ip && store.ipBans[ip])) {
      return socket.emit('joinError', 'Pristup ovom chatu vam je trajno zabranjen.');
    }

    // Admin provjera
    if (lower === 'admin') {
      if (pass !== ADMIN_PASS) {
        return socket.emit('joinError', 'Za nadimak Admin potrebna je ispravna Admin lozinka (odaberi tab Prijava).');
      }
      return completeJoin({
        nick: 'Admin',
        lower: 'admin',
        color,
        isAdmin: true,
        isMod: false,
        isGuest: false,
        statusType: 'online',
        statusText: ''
      }, false);
    }

    if (mode === 'register') {
      if (pass.length < 4) {
        return socket.emit('joinError', 'Lozinka za registraciju mora imati najmanje 4 znaka.');
      }
      if (store.users[lower]) {
        return socket.emit('joinError', 'Taj nadimak je već registriran. Odaberi tab Prijava.');
      }
      store.users[lower] = {
        nick: rawNick,
        passHash: hashPass(pass),
        color,
        isMod: false,
        createdAt: Date.now()
      };
      saveStore();
      return completeJoin({
        nick: rawNick,
        lower,
        color,
        isAdmin: false,
        isMod: false,
        isGuest: false,
        statusType: 'online',
        statusText: ''
      }, false);
    }

    if (mode === 'login') {
      const reg = store.users[lower];
      if (!reg) {
        return socket.emit('joinError', 'Taj nadimak nije registriran.');
      }
      if (reg.passHash !== hashPass(pass)) {
        return socket.emit('joinError', 'Pogrešna lozinka za registrirani nadimak.');
      }
      const chosenColor = payload.color && PALETTE.includes(payload.color) ? payload.color : reg.color;
      reg.color = chosenColor;
      saveStore();
      return completeJoin({
        nick: reg.nick,
        lower,
        color: chosenColor,
        isAdmin: false,
        isMod: !!reg.isMod,
        isGuest: false,
        statusType: 'online',
        statusText: ''
      }, false);
    }

    // Gost
    if (store.users[lower]) {
      return socket.emit('joinError', 'Taj nadimak je zaštićen registracijom. Upiši lozinku na tabu Prijava ili odaberi drugi nadimak.');
    }
    if (activeUsers.has(lower)) {
      return socket.emit('joinError', 'Taj nadimak je trenutno zauzet u sobi.');
    }

    return completeJoin({
      nick: rawNick,
      lower,
      color,
      isAdmin: false,
      isMod: false,
      isGuest: true,
      statusType: 'online',
      statusText: ''
    }, false);
  });

  socket.on('resume', (payload = {}) => {
    const lower = String(payload.nick || '').trim().toLowerCase();
    if (!lower) return;
    const existing = activeUsers.get(lower);
    if (existing) {
      return completeJoin(existing, true);
    }
  });

  socket.on('explicitLogout', () => {
    const lower = socket.data.userLower;
    if (!lower) return;
    const u = activeUsers.get(lower);
    const t = disconnectedTimers.get(lower);
    if (t) {
      clearTimeout(t);
      disconnectedTimers.delete(lower);
    }
    if (u) {
      if (u.isGuest) purgeGuestPvt(u.nick);
      activeUsers.delete(lower);
      broadcastUsers();
      emitSystemMain(`${u.nick} se odjavio/la iz chata.`);
    }
    socket.data.userLower = null;
  });

  socket.on('disconnect', () => {
    const lower = socket.data.userLower;
    if (!lower) return;
    const u = activeUsers.get(lower);
    if (!u || u.socketId !== socket.id) return;

    // 5 minuta zaštite veze (za prebacivanje tabova na mobitelu)
    const timer = setTimeout(() => {
      const curr = activeUsers.get(lower);
      if (curr && curr.socketId === socket.id) {
        if (curr.isGuest) purgeGuestPvt(curr.nick);
        activeUsers.delete(lower);
        disconnectedTimers.delete(lower);
        broadcastUsers();
        emitSystemMain(`${curr.nick} je napustio/la sobu.`);
      }
    }, 5 * 60 * 1000);

    disconnectedTimers.set(lower, timer);
  });

  socket.on('changeColor', (color) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || !PALETTE.includes(color)) return;
    u.color = color;
    if (store.users[u.lower]) {
      store.users[u.lower].color = color;
      saveStore();
    }
    broadcastUsers();
  });

  socket.on('changeStatus', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u) return;
    const allowed = ['online', 'busy', 'away'];
    u.statusType = allowed.includes(data.statusType) ? data.statusType : 'online';
    u.statusText = String(data.statusText || '').trim().slice(0, 40);
    broadcastUsers();
  });

  // Glavna soba - tekst
  socket.on('pubMsg', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u) return;
    if (mutedUsers.has(u.lower)) {
      return socket.emit('sysWarn', 'Utišani ste od strane moderatora/admina i ne možete slati poruke.');
    }
    const text = String(data.text || '').trim().slice(0, 800);
    if (!text) return;
    if (!checkFlood(u, false)) {
      return socket.emit('sysWarn', 'Usporite malo sa slanjem poruka.');
    }

    const msg = {
      id: makeMsgId(),
      type: 'text',
      from: u.nick,
      color: u.color,
      isAdmin: !!u.isAdmin,
      isMod: !!u.isMod,
      text,
      replyTo: sanitizeReply(data.replyTo),
      edited: false,
      ts: Date.now(),
      time: timeStr()
    };
    pushMainHistory(msg);
    io.emit('pubMsg', msg);
  });

  // Uređivanje vlastite poruke unutar 60s
  socket.on('editMsg', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u) return;
    const id = String(data.id || '');
    const newText = String(data.text || '').trim().slice(0, 800);
    const target = String(data.target || 'main');
    if (!id || !newText) return;

    if (target === 'main') {
      const m = mainHistory.find(x => x.id === id && x.type === 'text');
      if (!m || m.from.toLowerCase() !== u.lower) return;
      if (Date.now() - (m.ts || 0) > 65000) return;
      m.text = newText;
      m.edited = true;
      io.emit('msgEdited', { target: 'main', id, text: newText });
    } else {
      const key = getPairKey(u.nick, target);
      const arr = pvtHistory.get(key) || [];
      const m = arr.find(x => x.id === id && x.type === 'text');
      if (!m || m.from.toLowerCase() !== u.lower) return;
      if (Date.now() - (m.ts || 0) > 65000) return;
      m.text = newText;
      m.edited = true;
      socket.emit('msgEdited', { target, id, text: newText });
      const peer = activeUsers.get(target.toLowerCase());
      if (peer) io.to(peer.socketId).emit('msgEdited', { target: u.nick, id, text: newText });
    }
  });

  // Glavna soba - slika
  socket.on('pubImage', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || mutedUsers.has(u.lower)) return;
    const img = String(data.image || '');
    if (!img.startsWith('data:image/') || img.length > 2.5 * 1024 * 1024) return;
    if (!checkFlood(u, true)) return socket.emit('sysWarn', 'Pričekajte par sekundi prije nove slike.');

    const msg = {
      id: makeMsgId(),
      type: 'image',
      from: u.nick,
      color: u.color,
      isAdmin: !!u.isAdmin,
      isMod: !!u.isMod,
      image: img,
      replyTo: sanitizeReply(data.replyTo),
      time: timeStr()
    };
    pushMainHistory(msg);
    io.emit('pubImage', msg);
  });

  // Glavna soba - glasovna
  socket.on('pubVoice', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || mutedUsers.has(u.lower)) return;
    const audio = String(data.audio || '');
    if (!audio.startsWith('data:audio/') || audio.length > 1.2 * 1024 * 1024) return;
    if (!checkFlood(u, true)) return socket.emit('sysWarn', 'Pričekajte par sekundi prije nove glasovne poruke.');

    const msg = {
      id: makeMsgId(),
      type: 'voice',
      from: u.nick,
      color: u.color,
      isAdmin: !!u.isAdmin,
      isMod: !!u.isMod,
      audio,
      duration: Number(data.duration) || 0,
      replyTo: sanitizeReply(data.replyTo),
      time: timeStr()
    };
    pushMainHistory(msg);
    io.emit('pubVoice', msg);
  });

  // Privatne poruke (PVT)
  socket.on('getPvtHistory', (peerNick) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || !peerNick) return;
    const key = getPairKey(u.nick, peerNick);
    socket.emit('pvtHistory', { peer: peerNick, messages: pvtHistory.get(key) || [] });
  });

  socket.on('pvtMsg', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u) return;
    const toNick = String(data.to || '').trim();
    const text = String(data.text || '').trim().slice(0, 800);
    if (!toNick || !text) return;
    if (!checkFlood(u, false)) return;

    const peer = activeUsers.get(toNick.toLowerCase());
    if (!peer) return socket.emit('sysWarn', `Korisnik ${toNick} više nije online.`);

    const msg = {
      id: makeMsgId(),
      type: 'text',
      from: u.nick,
      to: peer.nick,
      color: u.color,
      isAdmin: !!u.isAdmin,
      isMod: !!u.isMod,
      text,
      replyTo: sanitizeReply(data.replyTo),
      edited: false,
      ts: Date.now(),
      time: timeStr()
    };
    pushPvtHistory(u.nick, peer.nick, msg);
    socket.emit('pvtMsg', msg);
    if (peer.socketId !== socket.id) {
      io.to(peer.socketId).emit('pvtMsg', msg);
    }
  });

  socket.on('pvtImage', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u) return;
    const toNick = String(data.to || '').trim();
    const img = String(data.image || '');
    if (!toNick || !img.startsWith('data:image/') || img.length > 2.5 * 1024 * 1024) return;
    if (!checkFlood(u, true)) return;

    const peer = activeUsers.get(toNick.toLowerCase());
    if (!peer) return;

    const msg = {
      id: makeMsgId(),
      type: 'image',
      from: u.nick,
      to: peer.nick,
      color: u.color,
      isAdmin: !!u.isAdmin,
      isMod: !!u.isMod,
      image: img,
      replyTo: sanitizeReply(data.replyTo),
      time: timeStr()
    };
    pushPvtHistory(u.nick, peer.nick, msg);
    socket.emit('pvtImage', msg);
    if (peer.socketId !== socket.id) {
      io.to(peer.socketId).emit('pvtImage', msg);
    }
  });

  socket.on('pvtVoice', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u) return;
    const toNick = String(data.to || '').trim();
    const audio = String(data.audio || '');
    if (!toNick || !audio.startsWith('data:audio/') || audio.length > 1.2 * 1024 * 1024) return;
    if (!checkFlood(u, true)) return;

    const peer = activeUsers.get(toNick.toLowerCase());
    if (!peer) return;

    const msg = {
      id: makeMsgId(),
      type: 'voice',
      from: u.nick,
      to: peer.nick,
      color: u.color,
      isAdmin: !!u.isAdmin,
      isMod: !!u.isMod,
      audio,
      duration: Number(data.duration) || 0,
      replyTo: sanitizeReply(data.replyTo),
      time: timeStr()
    };
    pushPvtHistory(u.nick, peer.nick, msg);
    socket.emit('pvtVoice', msg);
    if (peer.socketId !== socket.id) {
      io.to(peer.socketId).emit('pvtVoice', msg);
    }
  });

  // Brisanje poruke / slike / glasovne (Admin, Moderator za obične korisnike, ili vlasnik poruke)
  socket.on('deleteItem', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u) return;
    const id = String(data.id || '');
    const target = String(data.target || 'main');
    if (!id) return;

    if (target === 'main') {
      const idx = mainHistory.findIndex(x => x.id === id);
      if (idx === -1) return;
      const item = mainHistory[idx];
      const isOwner = item.from && item.from.toLowerCase() === u.lower;
      const canModDelete = u.isMod && !item.isAdmin && !item.isMod;
      if (!u.isAdmin && !canModDelete && !isOwner) return;

      mainHistory.splice(idx, 1);
      io.emit('itemDeleted', { target: 'main', id });
    } else {
      const key = getPairKey(u.nick, target);
      const arr = pvtHistory.get(key) || [];
      const idx = arr.findIndex(x => x.id === id);
      if (idx === -1) return;
      const item = arr[idx];
      if (!u.isAdmin && item.from.toLowerCase() !== u.lower) return;

      arr.splice(idx, 1);
      socket.emit('itemDeleted', { target, id });
      const peer = activeUsers.get(target.toLowerCase());
      if (peer) io.to(peer.socketId).emit('itemDeleted', { target: u.nick, id });
    }
  });

  // Prikvačena obavijest (Admin i Moderator)
  function handleSetPin(raw) {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || (!u.isAdmin && !u.isMod)) return;
    const clean = normalizeNotice(raw);
    store.pinnedNotice = clean;
    saveStore();
    io.emit('pinnedNotice', store.pinnedNotice);
  }
  socket.on('setPinnedNotice', handleSetPin);
  socket.on('setPin', handleSetPin);
  socket.on('pinNotice', handleSetPin);

  // Admin: Imenovanje / skidanje Moderatora (samo Admin može!)
  socket.on('toggleMod', (targetNick) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || !u.isAdmin) return;
    const lower = String(targetNick || '').trim().toLowerCase();
    if (!lower || lower === 'admin') return;

    const targetOnline = activeUsers.get(lower);
    const nextModState = targetOnline ? !targetOnline.isMod : !(store.users[lower] && store.users[lower].isMod);

    if (targetOnline) {
      targetOnline.isMod = nextModState;
      const tSock = io.sockets.sockets.get(targetOnline.socketId);
      if (tSock) {
        tSock.emit('roleUpdated', { isAdmin: false, isMod: nextModState });
      }
    }
    if (store.users[lower]) {
      store.users[lower].isMod = nextModState;
      saveStore();
    }

    broadcastUsers();
    const displayNick = targetOnline ? targetOnline.nick : (store.users[lower] ? store.users[lower].nick : targetNick);
    emitSystemMain(
      nextModState
        ? `🛡️ ${displayNick} je imenovan/a za Moderatora sobe.`
        : `ℹ️ ${displayNick} više nije Moderator sobe.`
    );
  });

  // Moderacija: Mute / Kick (Admin može svakog osim sebe; Moderator samo obične korisnike!)
  socket.on('modAction', (data = {}) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || (!u.isAdmin && !u.isMod)) return;
    const action = String(data.action || '');
    const targetLower = String(data.nick || '').trim().toLowerCase();
    if (!targetLower || targetLower === 'admin' || targetLower === u.lower) return;

    const target = activeUsers.get(targetLower);
    // Moderator NE MOŽE dirati Admina niti drugog Moderatora!
    if (u.isMod && !u.isAdmin) {
      if (!target || target.isAdmin || target.isMod) return;
      if (action === 'ban') return; // Moderator nema pravo na trajni Ban
    }

    if (action === 'mute') {
      if (mutedUsers.has(targetLower)) {
        mutedUsers.delete(targetLower);
        emitSystemMain(`🔊 ${target ? target.nick : data.nick} ponovno može pisati.`);
      } else {
        mutedUsers.add(targetLower);
        emitSystemMain(`🔇 ${target ? target.nick : data.nick} je utišan/a.`);
      }
      broadcastUsers();
    } else if (action === 'kick' && target) {
      const tSock = io.sockets.sockets.get(target.socketId);
      if (tSock) {
        tSock.emit('kicked', `Izbacio vas je ${u.isAdmin ? 'Admin' : 'Moderator'}.`);
        tSock.disconnect(true);
      }
      if (target.isGuest) purgeGuestPvt(target.nick);
      activeUsers.delete(targetLower);
      broadcastUsers();
      emitSystemMain(`👢 ${target.nick} je izbačen/a iz sobe.`);
    } else if (action === 'ban' && u.isAdmin) {
      const banNick = target ? target.nick : String(data.nick || targetLower);
      store.bans[targetLower] = { by: u.nick, at: Date.now() };
      if (target && target.ip) {
        store.ipBans[target.ip] = { nick: banNick, by: u.nick, at: Date.now() };
      }
      saveStore();
      if (target) {
        const tSock = io.sockets.sockets.get(target.socketId);
        if (tSock) {
          tSock.emit('kicked', 'Trajno ste banirani s ovog chata.');
          tSock.disconnect(true);
        }
        if (target.isGuest) purgeGuestPvt(target.nick);
        activeUsers.delete(targetLower);
      }
      broadcastUsers();
      emitSystemMain(`⛔ ${banNick} je trajno baniran/a.`);
    }
  });

  // Admin: Očisti glavnu sobu
  socket.on('clearMain', () => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || !u.isAdmin) return;
    mainHistory.length = 0;
    io.emit('mainCleared');
    emitSystemMain('🧹 Admin je očistio glavnu sobu.');
  });

  // Admin Panel podaci (registrirani + banirani)
  socket.on('getAdminData', () => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || !u.isAdmin) return;
    const regList = Object.values(store.users).map(x => ({
      nick: x.nick,
      color: x.color,
      isMod: !!x.isMod
    }));
    const banList = Object.keys(store.bans);
    socket.emit('adminData', { registered: regList, bans: banList });
  });

  socket.on('adminUnban', (nick) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || !u.isAdmin) return;
    const lower = String(nick || '').trim().toLowerCase();
    delete store.bans[lower];
    for (const [ip, info] of Object.entries(store.ipBans)) {
      if (info && String(info.nick || '').toLowerCase() === lower) {
        delete store.ipBans[ip];
      }
    }
    saveStore();
    socket.emit('adminData', {
      registered: Object.values(store.users).map(x => ({ nick: x.nick, color: x.color, isMod: !!x.isMod })),
      bans: Object.keys(store.bans)
    });
  });

  socket.on('adminDeleteReg', (nick) => {
    const u = activeUsers.get(socket.data.userLower);
    if (!u || !u.isAdmin) return;
    const lower = String(nick || '').trim().toLowerCase();
    delete store.users[lower];
    saveStore();
    socket.emit('adminData', {
      registered: Object.values(store.users).map(x => ({ nick: x.nick, color: x.color, isMod: !!x.isMod })),
      bans: Object.keys(store.bans)
    });
  });
});

server.listen(PORT, () => {
  console.log(`Balkanci Chat v7.2 pokrenut na portu ${PORT}`);
});
