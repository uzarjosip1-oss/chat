const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 25000,
  pingTimeout: 60000,
  perMessageDeflate: false,
  allowEIO3: true,
  cors: { origin: '*' }
});

const ADMIN_PASS = process.env.ADMIN_PASS || 'Admin1234';
const GUEST_GRACE_MS = 35000;
const AUTH_GRACE_MS = 60000;

const users = {};
const sessions = {};
const registered = {};
const banned = new Set();
const kicked = new Map();
const disconnectTimers = {};

const esc = s => String(s || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function formatMessage(text) {
  let safe = esc(text);
  const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^&\s<]+&)*v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g;
  safe = safe.replace(ytRegex, (_, id) => {
    return `<div class="yt-box"><div class="yt"><iframe src="https://www.youtube.com/embed/${id}?rel=0" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen loading="lazy"></iframe></div><button type="button" class="yt-pin-btn" onclick="pinYouTube('${id}')">📌 Mini-player (svira i u PVT)</button></div>`;
  });
  return safe;
}

function getTime() {
  return new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });
}

let userBroadcastTimer = null;
function scheduleBroadcastUsers() {
  if (userBroadcastTimer) return;
  userBroadcastTimer = setTimeout(() => {
    userBroadcastTimer = null;
    const list = Object.values(users).map(u => ({
      id: u.id,
      name: u.name,
      role: u.role
    }));
    list.sort((a, b) => {
      if (a.role === 'admin' && b.role !== 'admin') return -1;
      if (b.role === 'admin' && a.role !== 'admin') return 1;
      return a.name.localeCompare(b.name, 'hr');
    });
    io.emit('userList', list);
    io.emit('users', list);
  }, 60);
}

function findUserByName(name) {
  const lower = String(name || '').trim().toLowerCase();
  return Object.values(users).find(u => u.name.toLowerCase() === lower) || null;
}

function disconnectOldUser(oldUser, reasonMsg) {
  if (!oldUser) return;
  if (disconnectTimers[oldUser.name.toLowerCase()]) {
    clearTimeout(disconnectTimers[oldUser.name.toLowerCase()]);
    delete disconnectTimers[oldUser.name.toLowerCase()];
  }
  const oldSock = io.sockets.sockets.get(oldUser.id);
  if (oldSock) {
    oldSock.emit('forceLogout', reasonMsg || 'Prijavljeni ste s drugog uređaja ili prozora.');
    oldSock.disconnect(true);
  }
  delete users[oldUser.id];
}

app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.get('/ping', (req, res) => {
  res.status(200).send('OK v4.2');
});

app.get('/', (req, res) => {
  const rootHtml = path.join(__dirname, 'index.html');
  const pubHtml = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(rootHtml)) {
    return res.sendFile(rootHtml);
  }
  if (fs.existsSync(pubHtml)) {
    return res.sendFile(pubHtml);
  }
  res.status(404).send('index.html nije pronadjen.');
});

app.use(express.static(__dirname));
app.use(express.static(path.join(__dirname, 'public')));

io.on('connection', socket => {
  const handleEntry = (payload, ack) => {
    const reply = (obj) => {
      if (typeof ack === 'function') ack(obj);
      if (!obj.ok) {
        socket.emit('authErr', obj.msg);
        socket.emit('joinError', obj.msg);
      }
    };

    if (!payload || typeof payload !== 'object') {
      return reply({ ok: false, msg: 'Neispravni podaci za prijavu.' });
    }

    const mode = payload.mode || payload.type || 'guest';
    const rawName = String(payload.name || payload.username || '').trim();
    const pass = String(payload.pass || payload.password || '');
    const token = String(payload.token || payload.sessionToken || '');

    if (!rawName || rawName.length < 2 || rawName.length > 20) {
      return reply({ ok: false, msg: 'Nadimak mora imati između 2 i 20 znakova.' });
    }

    const lower = rawName.toLowerCase();

    if (banned.has(lower)) {
      return reply({ ok: false, msg: 'Imate trajnu zabranu (BAN) pristupa chatu.' });
    }

    if (kicked.has(lower)) {
      const until = kicked.get(lower);
      if (Date.now() < until) {
        const sec = Math.ceil((until - Date.now()) / 1000);
        return reply({ ok: false, msg: `Izbaceni ste (Kick). Pokušajte ponovno za ${sec}s.` });
      }
      kicked.delete(lower);
    }

    let role = 'guest';

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) {
        return reply({ ok: false, msg: 'Pogrešna admin lozinka!' });
      }
      role = 'admin';
    } else if (mode === 'register') {
      if (lower === 'admin') {
        return reply({ ok: false, msg: 'Nadimak Admin je rezerviran.' });
      }
      if (!pass || pass.length < 3) {
        return reply({ ok: false, msg: 'Lozinka za registraciju mora imati najmanje 3 znaka.' });
      }
      if (registered[lower]) {
        return reply({ ok: false, msg: 'Taj nadimak je već registriran.' });
      }
      registered[lower] = { name: rawName, pass };
      role = 'member';
    } else if (mode === 'login') {
      if (!registered[lower]) {
        return reply({ ok: false, msg: 'Korisnik nije registriran.' });
      }
      if (registered[lower].pass !== pass) {
        return reply({ ok: false, msg: 'Pogrešna lozinka.' });
      }
      role = 'member';
    } else {
      if (lower === 'admin' || registered[lower]) {
        return reply({ ok: false, msg: 'Taj nadimak je registriran — odaberite Prijava ili Admin.' });
      }
      role = 'guest';
    }

    const existing = findUserByName(rawName);
    const hasPendingDisconnect = Boolean(disconnectTimers[lower]);

    if (existing) {
      if (role === 'admin' || role === 'member' || hasPendingDisconnect || (token && sessions[token] && sessions[token].name.toLowerCase() === lower)) {
        disconnectOldUser(existing, 'Sesija je preuzeta u novom prozoru.');
      } else {
        return reply({ ok: false, msg: 'Nadimak je trenutno zauzet.' });
      }
    }

    const newToken = token || (Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
    const userObj = {
      id: socket.id,
      name: rawName,
      role,
      token: newToken
    };

    users[socket.id] = userObj;
    sessions[newToken] = { name: rawName, role };

    const authSuccessData = {
      ok: true,
      id: socket.id,
      name: rawName,
      role,
      token: newToken
    };

    socket.emit('joined', authSuccessData);
    socket.emit('authOk', authSuccessData);

    if (!hasPendingDisconnect) {
      const roleLabel = role === 'admin' ? 'Admin' : (role === 'member' ? 'Član' : 'Gost');
      io.emit('sys', `${esc(rawName)} (${roleLabel}) je ušao/la u sobu.`);
    }

    scheduleBroadcastUsers();
    return reply(authSuccessData);
  };

  socket.on('join', handleEntry);
  socket.on('auth', handleEntry);

  socket.on('resumeSession', (data, ack) => {
    const token = data && (data.token || data.sessionToken);
    if (!token || !sessions[token]) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    const saved = sessions[token];
    const lower = saved.name.toLowerCase();

    if (banned.has(lower)) {
      if (typeof ack === 'function') ack({ ok: false, msg: 'Zabranjen pristup.' });
      return;
    }

    if (disconnectTimers[lower]) {
      clearTimeout(disconnectTimers[lower]);
      delete disconnectTimers[lower];
    }

    const existing = findUserByName(saved.name);
    if (existing && existing.id !== socket.id) {
      delete users[existing.id];
    }

    users[socket.id] = {
      id: socket.id,
      name: saved.name,
      role: saved.role,
      token
    };

    scheduleBroadcastUsers();
    if (typeof ack === 'function') {
      ack({ ok: true, id: socket.id, name: saved.name, role: saved.role, token });
    }
  });

  socket.on('pubMsg', (rawText, ack) => {
    const u = users[socket.id];
    const txt = String(rawText || '').trim();
    if (!u || !txt || txt.length > 600) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    io.emit('pubMsg', {
      id: u.id,
      name: u.name,
      role: u.role,
      text: formatMessage(txt),
      time: getTime()
    });
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('pvtMsg', (data, ack) => {
    const u = users[socket.id];
    if (!u || !data) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    const txt = String(data.text || '').trim();
    if (!txt || txt.length > 600) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }

    let target = data.toId ? users[data.toId] : null;
    if (!target && data.toName) {
      target = findUserByName(data.toName);
    }

    if (!target) {
      if (typeof ack === 'function') ack({ ok: false, msg: 'Korisnik više nije na chatu.' });
      return;
    }

    const msgObj = {
      fromId: u.id,
      fromName: u.name,
      fromRole: u.role,
      toId: target.id,
      toName: target.name,
      text: formatMessage(txt),
      time: getTime()
    };

    socket.emit('pvtMsg', msgObj);
    if (target.id !== u.id) {
      io.to(target.id).emit('pvtMsg', msgObj);
    }
    if (typeof ack === 'function') ack({ ok: true, targetId: target.id, targetName: target.name });
  });

  socket.on('adminAction', data => {
    const u = users[socket.id];
    if (!u || u.role !== 'admin' || !data) return;

    const { action, targetId, targetName } = data;
    const targetUser = (targetId && users[targetId]) || (targetName && findUserByName(targetName));
    const lowerName = String(targetName || (targetUser && targetUser.name) || '').trim().toLowerCase();

    if (action === 'kick' && targetUser && targetUser.role !== 'admin') {
      kicked.set(targetUser.name.toLowerCase(), Date.now() + 5 * 60 * 1000);
      const tSock = io.sockets.sockets.get(targetUser.id);
      if (tSock) {
        tSock.emit('forceLogout', 'Admin vas je izbacio iz sobe (Kick na 5 minuta).');
        tSock.disconnect(true);
      }
      delete users[targetUser.id];
      io.emit('sys', `Admin je izbacio korisnika ${esc(targetUser.name)} (Kick).`);
      scheduleBroadcastUsers();
    } else if (action === 'ban' && targetUser && targetUser.role !== 'admin') {
      banned.add(targetUser.name.toLowerCase());
      const tSock = io.sockets.sockets.get(targetUser.id);
      if (tSock) {
        tSock.emit('forceLogout', 'Admin vam je trajno zabranio pristup (BAN).');
        tSock.disconnect(true);
      }
      delete users[targetUser.id];
      io.emit('sys', `Admin je zabranio pristup korisniku ${esc(targetUser.name)} (BAN).`);
      scheduleBroadcastUsers();
    } else if (action === 'unkick' && lowerName) {
      kicked.delete(lowerName);
      socket.emit('adminLists', getAdminLists());
    } else if (action === 'unban' && lowerName) {
      banned.delete(lowerName);
      socket.emit('adminLists', getAdminLists());
    } else if (action === 'delReg' && lowerName) {
      delete registered[lowerName];
      socket.emit('adminLists', getAdminLists());
    }
  });

  function getAdminLists() {
    return {
      banned: Array.from(banned),
      kicked: Array.from(kicked.keys()),
      registered: Object.values(registered).map(r => r.name)
    };
  }

  socket.on('getAdminLists', () => {
    const u = users[socket.id];
    if (u && u.role === 'admin') {
      socket.emit('adminLists', getAdminLists());
    }
  });

  socket.on('logout', () => {
    const u = users[socket.id];
    if (!u) return;
    const lower = u.name.toLowerCase();
    if (disconnectTimers[lower]) {
      clearTimeout(disconnectTimers[lower]);
      delete disconnectTimers[lower];
    }
    delete sessions[u.token];
    delete users[socket.id];
    io.emit('sys', `${esc(u.name)} je napustio/la sobu.`);
    scheduleBroadcastUsers();
  });

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;
    const lower = u.name.toLowerCase();
    const waitMs = u.role === 'guest' ? GUEST_GRACE_MS : AUTH_GRACE_MS;

    if (disconnectTimers[lower]) {
      clearTimeout(disconnectTimers[lower]);
    }

    disconnectTimers[lower] = setTimeout(() => {
      delete disconnectTimers[lower];
      if (users[socket.id]) {
        const leftName = users[socket.id].name;
        delete users[socket.id];
        io.emit('sys', `${esc(leftName)} je napustio/la sobu.`);
        scheduleBroadcastUsers();
      }
    }, waitMs);
  });
});

const PORT = process.env.PORT || 10000;
server.listen(PORT, () => {
  console.log('Balkanci Chat v4.2 server pokrenut na portu ' + PORT);
});
