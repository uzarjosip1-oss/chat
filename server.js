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
  allowEIO3: true,
  perMessageDeflate: false,
  cors: { origin: '*' }
});

const ADMIN_PASS = process.env.ADMIN_PASS || 'Admin1234';
const GUEST_GRACE_MS = 35000;
const AUTH_GRACE_MS = 60000;

const users = {}; // socketId -> userObj
const sessions = {}; // sessionToken -> { name, role, socketId, disconnectTimer }
const registered = {}; // lowerName -> { name, pass }
const kicked = new Set(); // lowerName
const bannedIps = new Set();
const bannedNames = new Set(); // lowerName

const esc = s => String(s || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const fmt = t => {
  const safe = esc(t);
  return safe.replace(
    /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^\s<]*&amp;)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g,
    '<div class="yt-box"><div class="yt"><iframe src="https://www.youtube.com/embed/$1?rel=0" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" loading="lazy" frameborder="0" allowfullscreen></iframe></div><button type="button" class="yt-mini-btn" onclick="openMiniPlayer(\'$1\')">📌 Pusti u mini-playeru (radi i u PVT)</button></div>'
  );
};

function getClientIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  if (fwd) return fwd.split(',')[0].trim();
  return socket.handshake.address || 'unknown';
}

function getIndexPath() {
  const rootIndex = path.join(__dirname, 'index.html');
  if (fs.existsSync(rootIndex)) return rootIndex;
  const pubIndex = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(pubIndex)) return pubIndex;
  return rootIndex;
}

app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.get('/ping', (req, res) => res.status(200).send('OK'));

app.get('/', (req, res) => {
  res.sendFile(getIndexPath());
});

app.use(express.static(__dirname, { index: false }));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

let userListTimer = null;
function broadcastUserList() {
  if (userListTimer) return;
  userListTimer = setTimeout(() => {
    userListTimer = null;
    const list = Object.values(users).map(u => ({
      id: u.id,
      name: u.name,
      role: u.role
    }));
    io.emit('userList', list);
  }, 80);
}

function sendAdminData(targetSocket) {
  const s = targetSocket || io;
  const payload = {
    kicked: Array.from(kicked),
    banned: Array.from(bannedNames),
    registered: Object.values(registered).map(r => r.name)
  };
  if (targetSocket) {
    targetSocket.emit('adminData', payload);
  } else {
    Object.values(users).forEach(u => {
      if (u.role === 'Admin') {
        io.to(u.id).emit('adminData', payload);
      }
    });
  }
}

function disconnectOldUser(oldSocketId, reasonMsg) {
  const oldSock = io.sockets.sockets.get(oldSocketId);
  if (oldSock) {
    if (reasonMsg) oldSock.emit('forceLogout', reasonMsg);
    oldSock.disconnect(true);
  }
  delete users[oldSocketId];
}

io.on('connection', socket => {
  const ip = getClientIp(socket);

  function handleLogin(data, cb) {
    const ack = typeof cb === 'function' ? cb : () => {};
    if (bannedIps.has(ip)) {
      const err = 'Vaša IP adresa je blokirana.';
      socket.emit('authErr', err);
      return ack({ ok: false, err });
    }

    const mode = (data && data.mode) || 'guest';
    const rawName = String((data && data.name) || '').trim().slice(0, 22);
    const pass = String((data && data.pass) || '').trim();
    const token = String((data && data.token) || '').trim() || ('tok_' + Math.random().toString(36).slice(2) + Date.now());

    if (!rawName || rawName.length < 2) {
      const err = 'Unesite nadimak (najmanje 2 znaka).';
      socket.emit('authErr', err);
      return ack({ ok: false, err });
    }

    const lower = rawName.toLowerCase();

    if (bannedNames.has(lower)) {
      const err = 'Ovaj nadimak ima zabranu pristupa (Ban).';
      socket.emit('authErr', err);
      return ack({ ok: false, err });
    }

    if (kicked.has(lower)) {
      const err = 'Izbaceni ste (Kick). Pričekajte da admin ukloni zabranu.';
      socket.emit('authErr', err);
      return ack({ ok: false, err });
    }

    let role = 'Gost';
    let isTakeoverAllowed = false;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) {
        const err = 'Pogrešna admin lozinka.';
        socket.emit('authErr', err);
        return ack({ ok: false, err });
      }
      role = 'Admin';
      isTakeoverAllowed = true;
    } else if (mode === 'register') {
      if (pass.length < 3) {
        const err = 'Lozinka mora imati najmanje 3 znaka.';
        socket.emit('authErr', err);
        return ack({ ok: false, err });
      }
      if (registered[lower]) {
        const err = 'Nadimak je već registriran. Odaberite Prijava.';
        socket.emit('authErr', err);
        return ack({ ok: false, err });
      }
      registered[lower] = { name: rawName, pass };
      role = 'Član';
      isTakeoverAllowed = true;
      sendAdminData();
    } else if (mode === 'login') {
      const rec = registered[lower];
      if (!rec) {
        const err = 'Nadimak nije registriran.';
        socket.emit('authErr', err);
        return ack({ ok: false, err });
      }
      if (rec.pass !== pass) {
        const err = 'Pogrešna lozinka.';
        socket.emit('authErr', err);
        return ack({ ok: false, err });
      }
      role = 'Član';
      isTakeoverAllowed = true;
    } else {
      if (registered[lower]) {
        const err = 'Nadimak je registriran. Odaberite Prijava i unesite lozinku.';
        socket.emit('authErr', err);
        return ack({ ok: false, err });
      }
      role = 'Gost';
    }

    const existingUser = Object.values(users).find(u => u.name.toLowerCase() === lower);
    if (existingUser) {
      const sess = Object.values(sessions).find(s => s.name.toLowerCase() === lower);
      const isHanging = sess && sess.disconnectTimer;
      if (isTakeoverAllowed || isHanging || (sess && sess.token === token)) {
        if (sess && sess.disconnectTimer) {
          clearTimeout(sess.disconnectTimer);
          sess.disconnectTimer = null;
        }
        disconnectOldUser(existingUser.id, isHanging ? null : 'Prijavili ste se s drugog uređaja ili prozora.');
      } else {
        const err = 'Nadimak je trenutno zauzet.';
        socket.emit('authErr', err);
        return ack({ ok: false, err });
      }
    }

    users[socket.id] = { id: socket.id, name: rawName, role, ip, token };
    sessions[token] = { token, name: rawName, role, ip, socketId: socket.id, disconnectTimer: null };

    const authPayload = { id: socket.id, name: rawName, role, token };
    socket.emit('authOk', authPayload);
    ack({ ok: true, user: authPayload });

    io.emit('sys', `${esc(rawName)} (${esc(role)}) je ušao/la u sobu.`);
    broadcastUserList();
    if (role === 'Admin') sendAdminData(socket);
  }

  socket.on('join', handleLogin);
  socket.on('auth', handleLogin);

  socket.on('resumeSession', (data, cb) => {
    const ack = typeof cb === 'function' ? cb : () => {};
    const token = data && data.token;
    if (!token || !sessions[token]) {
      return ack({ ok: false });
    }
    const sess = sessions[token];
    const lower = sess.name.toLowerCase();

    if (bannedIps.has(ip) || bannedNames.has(lower) || kicked.has(lower)) {
      delete sessions[token];
      return ack({ ok: false });
    }

    if (sess.disconnectTimer) {
      clearTimeout(sess.disconnectTimer);
      sess.disconnectTimer = null;
    }

    if (sess.socketId && sess.socketId !== socket.id && users[sess.socketId]) {
      delete users[sess.socketId];
    }

    sess.socketId = socket.id;
    sess.ip = ip;
    users[socket.id] = { id: socket.id, name: sess.name, role: sess.role, ip, token };

    const authPayload = { id: socket.id, name: sess.name, role: sess.role, token };
    socket.emit('authOk', authPayload);
    broadcastUserList();
    if (sess.role === 'Admin') sendAdminData(socket);
    ack({ ok: true, user: authPayload });
  });

  socket.on('pubMsg', (msg, cb) => {
    const ack = typeof cb === 'function' ? cb : () => {};
    const u = users[socket.id];
    const text = String(msg || '').trim().slice(0, 1000);
    if (!u || !text) return ack({ ok: false });

    const time = new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });
    io.emit('pubMsg', {
      id: u.id,
      name: u.name,
      role: u.role,
      html: fmt(text),
      time
    });
    ack({ ok: true });
  });

  socket.on('pvtMsg', (data, cb) => {
    const ack = typeof cb === 'function' ? cb : () => {};
    const u = users[socket.id];
    if (!u || !data) return ack({ ok: false });

    const text = String(data.msg || '').trim().slice(0, 1000);
    if (!text) return ack({ ok: false });

    let target = users[data.toId];
    if (!target && data.toName) {
      const targetLower = String(data.toName).toLowerCase();
      target = Object.values(users).find(x => x.name.toLowerCase() === targetLower);
    }

    if (!target) {
      return ack({ ok: false, err: 'Korisnik više nije na mreži.' });
    }

    const time = new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });
    const payload = {
      fromId: u.id,
      fromName: u.name,
      fromRole: u.role,
      toId: target.id,
      toName: target.name,
      html: fmt(text),
      time
    };

    io.to(target.id).emit('pvtMsg', payload);
    if (target.id !== u.id) {
      socket.emit('pvtMsg', payload);
    }
    ack({ ok: true, targetId: target.id, targetName: target.name });
  });

  socket.on('adminAction', (data, cb) => {
    const ack = typeof cb === 'function' ? cb : () => {};
    const u = users[socket.id];
    if (!u || u.role !== 'Admin' || !data) return ack({ ok: false });

    const { action, targetId, targetName } = data;
    const targetUser = targetId ? users[targetId] : Object.values(users).find(x => x.name.toLowerCase() === String(targetName || '').toLowerCase());
    const nameToAct = targetUser ? targetUser.name : String(targetName || '').trim();
    const lower = nameToAct.toLowerCase();

    if (action === 'kick' && targetUser && targetUser.role !== 'Admin') {
      kicked.add(lower);
      io.emit('sys', `Admin je izbacio korisnika ${esc(targetUser.name)} (Kick).`);
      disconnectOldUser(targetUser.id, 'Admin vas je izbacio iz sobe (Kick).');
      broadcastUserList();
      sendAdminData();
    } else if (action === 'ban' && targetUser && targetUser.role !== 'Admin') {
      bannedNames.add(lower);
      if (targetUser.ip && targetUser.ip !== 'unknown') bannedIps.add(targetUser.ip);
      io.emit('sys', `Admin je trajno zabranio pristup korisniku ${esc(targetUser.name)} (Ban).`);
      disconnectOldUser(targetUser.id, 'Admin vam je trajno zabranio pristup (Ban).');
      broadcastUserList();
      sendAdminData();
    } else if (action === 'unkick' && lower) {
      kicked.delete(lower);
      sendAdminData();
    } else if (action === 'unban' && lower) {
      bannedNames.delete(lower);
      if (!bannedNames.size) bannedIps.clear();
      sendAdminData();
    } else if (action === 'delReg' && lower) {
      delete registered[lower];
      sendAdminData();
    }
    ack({ ok: true });
  });

  socket.on('logoutManual', () => {
    const u = users[socket.id];
    if (u) {
      if (u.token && sessions[u.token]) {
        if (sessions[u.token].disconnectTimer) clearTimeout(sessions[u.token].disconnectTimer);
        delete sessions[u.token];
      }
      delete users[socket.id];
      io.emit('sys', `${esc(u.name)} je napustio/la sobu.`);
      broadcastUserList();
    }
  });

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;

    const sess = u.token ? sessions[u.token] : null;
    const delay = u.role === 'Gost' ? GUEST_GRACE_MS : AUTH_GRACE_MS;

    if (sess) {
      sess.disconnectTimer = setTimeout(() => {
        if (users[socket.id]) {
          delete users[socket.id];
          io.emit('sys', `${esc(u.name)} je napustio/la sobu.`);
          broadcastUserList();
        }
        delete sessions[u.token];
      }, delay);
    } else {
      delete users[socket.id];
      io.emit('sys', `${esc(u.name)} je napustio/la sobu.`);
      broadcastUserList();
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Balkanci Chat v3.8 radi na portu', PORT));
