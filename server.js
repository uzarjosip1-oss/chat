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
  allowEIO3: true
});

const ADMIN_PASS = process.env.ADMIN_PASS || 'Admin1234';
const GUEST_GRACE_MS = 35000;
const AUTH_GRACE_MS = 60000;

app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.get('/ping', (req, res) => res.status(200).send('OK'));

app.get('/', (req, res) => {
  const rootIndex = path.join(__dirname, 'index.html');
  const publicIndex = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(rootIndex)) {
    return res.sendFile(rootIndex);
  }
  if (fs.existsSync(publicIndex)) {
    return res.sendFile(publicIndex);
  }
  res.status(404).send('index.html nije pronaden');
});

app.use(express.static(__dirname));
app.use(express.static(path.join(__dirname, 'public')));

const users = {}; // socketId -> user
const sessions = {}; // token -> user state
const registered = {}; // lowerName -> { name, pass }
const banned = new Set(); // lowerName or ip
const kicked = new Map(); // lowerName -> expiry timestamp
const disconnectTimers = {}; // token -> timeoutId

const esc = s => String(s || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^"'\s<]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)?/g;

const fmt = t => esc(t).replace(ytRegex, (_, id) => {
  return `<div class="yt-box"><div class="yt"><iframe src="https://www.youtube.com/embed/${id}?rel=0" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" loading="lazy" allowfullscreen></iframe></div><button type="button" class="yt-pin-btn" onclick="openMiniPlayer('${id}')">📌 Mini-player (svira i u PVT)</button></div>`;
});

let userListTimer = null;
function broadcastUsers() {
  if (userListTimer) return;
  userListTimer = setTimeout(() => {
    userListTimer = null;
    const list = Object.values(users).map(u => ({
      id: u.id,
      name: u.name,
      role: u.role
    }));
    io.emit('userList', list);
  }, 60);
}

function getClientIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  if (fwd) return fwd.split(',')[0].trim();
  return socket.handshake.address || '';
}

function findUserByName(name) {
  const lower = String(name || '').toLowerCase();
  return Object.values(users).find(u => u.name.toLowerCase() === lower);
}

function removeUserByToken(token, announce = true) {
  const sess = sessions[token];
  if (!sess) return;
  if (disconnectTimers[token]) {
    clearTimeout(disconnectTimers[token]);
    delete disconnectTimers[token];
  }
  const oldSocketId = sess.socketId;
  if (oldSocketId && users[oldSocketId]) {
    delete users[oldSocketId];
  }
  delete sessions[token];
  if (announce) {
    io.emit('sys', `${esc(sess.name)} je napustio/la sobu.`);
  }
  broadcastUsers();
}

io.on('connection', socket => {
  const clientIp = getClientIp(socket);

  function handleJoin(data, ack) {
    try {
      if (!data || typeof data !== 'object') {
        if (ack) ack({ ok: false, error: 'Neispravni podaci prijave.' });
        return;
      }
      const mode = data.mode || 'guest';
      const rawName = String(data.name || '').trim();
      const pass = String(data.pass || '');

      if (!rawName || rawName.length < 2 || rawName.length > 20) {
        if (ack) ack({ ok: false, error: 'Nadimak mora imati između 2 i 20 znakova.' });
        return;
      }

      const lower = rawName.toLowerCase();

      if (banned.has(lower) || banned.has(clientIp)) {
        if (ack) ack({ ok: false, error: 'Pristup vam je trajno zabranjen (BAN).' });
        return;
      }

      if (kicked.has(lower)) {
        const exp = kicked.get(lower);
        if (Date.now() < exp) {
          const left = Math.ceil((exp - Date.now()) / 1000);
          if (ack) ack({ ok: false, error: `Izbaceni ste (Kick). Pokušajte ponovno za ${left}s.` });
          return;
        } else {
          kicked.delete(lower);
        }
      }

      let role = 'Gost';
      if (mode === 'admin') {
        if (pass !== ADMIN_PASS) {
          if (ack) ack({ ok: false, error: 'Pogrešna admin lozinka.' });
          return;
        }
        role = 'Admin';
      } else if (mode === 'register') {
        if (pass.length < 3) {
          if (ack) ack({ ok: false, error: 'Lozinka mora imati najmanje 3 znaka.' });
          return;
        }
        if (registered[lower]) {
          if (ack) ack({ ok: false, error: 'Taj nadimak je već registriran.' });
          return;
        }
        registered[lower] = { name: rawName, pass };
        role = 'Član';
      } else if (mode === 'login') {
        const rec = registered[lower];
        if (!rec || rec.pass !== pass) {
          if (ack) ack({ ok: false, error: 'Pogrešan nadimak ili lozinka.' });
          return;
        }
        role = 'Član';
      } else {
        if (registered[lower]) {
          if (ack) ack({ ok: false, error: 'Taj nadimak je registriran. Odaberite Prijava.' });
          return;
        }
        role = 'Gost';
      }

      const existing = findUserByName(rawName);
      if (existing) {
        const isPendingDisconnect = Boolean(disconnectTimers[existing.token]);
        if (role === 'Admin' || role === 'Član' || isPendingDisconnect) {
          const oldSock = io.sockets.sockets.get(existing.id);
          if (oldSock && oldSock.id !== socket.id) {
            oldSock.emit('kickedOut', 'Prijavili ste se s drugog prozora.');
            oldSock.disconnect(true);
          }
          removeUserByToken(existing.token, false);
        } else {
          if (ack) ack({ ok: false, error: 'Nadimak je trenutno zauzet.' });
          return;
        }
      }

      const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
      const userObj = {
        id: socket.id,
        name: rawName,
        role,
        token,
        ip: clientIp
      };

      users[socket.id] = userObj;
      sessions[token] = {
        socketId: socket.id,
        name: rawName,
        role,
        token,
        ip: clientIp
      };

      socket.emit('joined', {
        id: socket.id,
        name: rawName,
        role,
        token
      });

      io.emit('sys', `${esc(rawName)} (${esc(role)}) je ušao/la u sobu.`);
      broadcastUsers();

      if (ack) ack({ ok: true, id: socket.id, name: rawName, role, token });
    } catch (e) {
      if (ack) ack({ ok: false, error: 'Greška na serveru prilikom prijave.' });
    }
  }

  socket.on('join', handleJoin);
  socket.on('auth', handleJoin);

  socket.on('resumeSession', (data, ack) => {
    const token = data && data.token;
    if (!token || !sessions[token]) {
      if (ack) ack({ ok: false });
      return;
    }
    const sess = sessions[token];
    const lower = sess.name.toLowerCase();
    if (banned.has(lower) || banned.has(clientIp)) {
      removeUserByToken(token, false);
      if (ack) ack({ ok: false });
      return;
    }

    if (disconnectTimers[token]) {
      clearTimeout(disconnectTimers[token]);
      delete disconnectTimers[token];
    }

    if (sess.socketId && users[sess.socketId] && sess.socketId !== socket.id) {
      delete users[sess.socketId];
    }

    sess.socketId = socket.id;
    sess.ip = clientIp;
    users[socket.id] = {
      id: socket.id,
      name: sess.name,
      role: sess.role,
      token: sess.token,
      ip: clientIp
    };

    broadcastUsers();
    if (ack) ack({ ok: true, id: socket.id, name: sess.name, role: sess.role, token: sess.token });
  });

  socket.on('pubMsg', (data, ack) => {
    const u = users[socket.id];
    const text = typeof data === 'string' ? data : (data && data.text);
    if (!u || !text || !String(text).trim()) {
      if (ack) ack({ ok: false });
      return;
    }
    const clean = String(text).trim().slice(0, 1000);
    io.emit('pubMsg', {
      fromId: u.id,
      fromName: u.name,
      role: u.role,
      html: fmt(clean),
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    });
    if (ack) ack({ ok: true });
  });

  socket.on('pvtMsg', (data, ack) => {
    const u = users[socket.id];
    if (!u || !data || !data.text || !String(data.text).trim()) {
      if (ack) ack({ ok: false });
      return;
    }
    let target = data.toId ? users[data.toId] : null;
    if (!target && data.toName) {
      target = findUserByName(data.toName);
    }
    if (!target) {
      if (ack) ack({ ok: false, error: 'Korisnik više nije na mreži.' });
      return;
    }
    const clean = String(data.text).trim().slice(0, 1000);
    const payload = {
      fromId: u.id,
      fromName: u.name,
      fromRole: u.role,
      toId: target.id,
      toName: target.name,
      html: fmt(clean),
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) {
      io.to(target.id).emit('pvtMsg', payload);
    }
    if (ack) ack({ ok: true });
  });

  socket.on('adminAction', (data, ack) => {
    const u = users[socket.id];
    if (!u || u.role !== 'Admin' || !data) {
      if (ack) ack({ ok: false });
      return;
    }
    const { action, targetId, targetName } = data;
    if (action === 'kick') {
      const t = targetId ? users[targetId] : findUserByName(targetName);
      if (t && t.role !== 'Admin') {
        const lower = t.name.toLowerCase();
        kicked.set(lower, Date.now() + 60000);
        const tSock = io.sockets.sockets.get(t.id);
        if (tSock) {
          tSock.emit('kickedOut', 'Admin vas je izbacio iz sobe na 60 sekundi.');
          tSock.disconnect(true);
        }
        removeUserByToken(t.token, false);
        io.emit('sys', `Admin je izbacio (Kick) korisnika ${esc(t.name)}.`);
      }
    } else if (action === 'ban') {
      const t = targetId ? users[targetId] : findUserByName(targetName);
      if (t && t.role !== 'Admin') {
        const lower = t.name.toLowerCase();
        banned.add(lower);
        if (t.ip) banned.add(t.ip);
        const tSock = io.sockets.sockets.get(t.id);
        if (tSock) {
          tSock.emit('kickedOut', 'Admin vam je trajno zabranio pristup (BAN).');
          tSock.disconnect(true);
        }
        removeUserByToken(t.token, false);
        io.emit('sys', `Admin je zabranio (BAN) korisnika ${esc(t.name)}.`);
      }
    } else if (action === 'unkick') {
      const lower = String(targetName || '').toLowerCase();
      kicked.delete(lower);
    } else if (action === 'unban') {
      const val = String(targetName || '');
      banned.delete(val);
      banned.delete(val.toLowerCase());
    } else if (action === 'delReg') {
      const lower = String(targetName || '').toLowerCase();
      delete registered[lower];
    }

    socket.emit('adminLists', {
      banned: Array.from(banned),
      kicked: Array.from(kicked.entries()).filter(([, exp]) => exp > Date.now()).map(([n]) => n),
      registered: Object.values(registered).map(r => r.name)
    });
    if (ack) ack({ ok: true });
  });

  socket.on('getAdminLists', () => {
    const u = users[socket.id];
    if (!u || u.role !== 'Admin') return;
    socket.emit('adminLists', {
      banned: Array.from(banned),
      kicked: Array.from(kicked.entries()).filter(([, exp]) => exp > Date.now()).map(([n]) => n),
      registered: Object.values(registered).map(r => r.name)
    });
  });

  socket.on('logout', () => {
    const u = users[socket.id];
    if (u) {
      removeUserByToken(u.token, true);
    }
  });

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;
    const token = u.token;
    const grace = u.role === 'Gost' ? GUEST_GRACE_MS : AUTH_GRACE_MS;
    if (disconnectTimers[token]) clearTimeout(disconnectTimers[token]);
    disconnectTimers[token] = setTimeout(() => {
      removeUserByToken(token, true);
    }, grace);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Balkanci Chat server pokrenut na portu ' + PORT);
});
