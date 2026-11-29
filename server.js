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

app.get('/ping', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send('OK');
});

app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const rootFile = path.join(__dirname, 'index.html');
  const pubFile = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(rootFile)) return res.sendFile(rootFile);
  if (fs.existsSync(pubFile)) return res.sendFile(pubFile);
  res.status(404).send('index.html nije pronaden');
});

app.use(express.static(__dirname, {
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-store');
  }
}));

const users = {};
const registered = {};
const kicked = {};
const banned = {};
const disconnectTimers = {};
const sessionIndex = {};

function esc(str) {
  return String(str || '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[m]));
}

function fmt(text) {
  let safe = esc(text);
  const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^\s<]*&amp;)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g;
  safe = safe.replace(ytRegex, (match, vid) => {
    return (
      '<div class="yt-box">' +
      '<div class="yt"><iframe src="https://www.youtube.com/embed/' + vid + '" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" loading="lazy" frameborder="0" allowfullscreen></iframe></div>' +
      '<button type="button" class="yt-pin-btn" onclick="openMiniPlayer(\'' + vid + '\')">📌 Mini-player (svira i u PVT)</button>' +
      '</div>'
    );
  });
  return safe;
}

let listTimer = null;
function broadcastUsers() {
  if (listTimer) return;
  listTimer = setTimeout(() => {
    listTimer = null;
    const list = Object.values(users).map((u) => ({
      id: u.id,
      name: u.name,
      isAdmin: u.isAdmin,
      isReg: u.isReg
    }));
    io.emit('userList', list);
  }, 60);
}

function getIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  if (fwd) return fwd.split(',')[0].trim();
  return socket.handshake.address || 'unknown';
}

function findUserByName(name) {
  const low = name.toLowerCase();
  return Object.values(users).find((u) => u.name.toLowerCase() === low);
}

function clearGrace(name) {
  const key = name.toLowerCase();
  if (disconnectTimers[key]) {
    clearTimeout(disconnectTimers[key]);
    delete disconnectTimers[key];
  }
}

function handleJoin(socket, data, ack) {
  try {
    const mode = (data && data.mode) || 'guest';
    const rawName = ((data && (data.name || data.username)) || '').trim();
    const pass = ((data && (data.pass || data.password)) || '').trim();
    const token = ((data && data.token) || '').trim() || ('tok_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10));
    const ip = getIp(socket);

    if (banned[ip]) {
      const msg = 'Zabranjen vam je pristup (BAN).';
      socket.emit('authErr', msg);
      if (typeof ack === 'function') ack({ ok: false, err: msg });
      return;
    }

    if (!rawName || rawName.length < 2 || rawName.length > 20) {
      const msg = 'Nadimak mora imati između 2 i 20 znakova.';
      socket.emit('authErr', msg);
      if (typeof ack === 'function') ack({ ok: false, err: msg });
      return;
    }

    const low = rawName.toLowerCase();

    if (kicked[low] && kicked[low] > Date.now()) {
      const sec = Math.ceil((kicked[low] - Date.now()) / 1000);
      const msg = 'Izbačeni ste (Kick). Pokušajte za ' + sec + 's.';
      socket.emit('authErr', msg);
      if (typeof ack === 'function') ack({ ok: false, err: msg });
      return;
    } else if (kicked[low]) {
      delete kicked[low];
    }

    let isAdmin = false;
    let isReg = false;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) {
        const msg = 'Pogrešna admin lozinka.';
        socket.emit('authErr', msg);
        if (typeof ack === 'function') ack({ ok: false, err: msg });
        return;
      }
      isAdmin = true;
      isReg = true;
    } else if (mode === 'register') {
      if (low === 'admin') {
        const msg = 'Taj nadimak je rezerviran.';
        socket.emit('authErr', msg);
        if (typeof ack === 'function') ack({ ok: false, err: msg });
        return;
      }
      if (!pass || pass.length < 3) {
        const msg = 'Lozinka mora imati najmanje 3 znaka.';
        socket.emit('authErr', msg);
        if (typeof ack === 'function') ack({ ok: false, err: msg });
        return;
      }
      if (registered[low]) {
        const msg = 'Nadimak je već registriran.';
        socket.emit('authErr', msg);
        if (typeof ack === 'function') ack({ ok: false, err: msg });
        return;
      }
      registered[low] = { name: rawName, pass };
      isReg = true;
    } else if (mode === 'login') {
      if (!registered[low] || registered[low].pass !== pass) {
        const msg = 'Neispravan nadimak ili lozinka.';
        socket.emit('authErr', msg);
        if (typeof ack === 'function') ack({ ok: false, err: msg });
        return;
      }
      isReg = true;
    } else {
      if (low === 'admin' || registered[low]) {
        const msg = 'Taj nadimak je zaštićen lozinkom.';
        socket.emit('authErr', msg);
        if (typeof ack === 'function') ack({ ok: false, err: msg });
        return;
      }
    }

    const existing = findUserByName(rawName);
    if (existing) {
      if (isAdmin || isReg || disconnectTimers[low]) {
        clearGrace(rawName);
        const oldSock = io.sockets.sockets.get(existing.id);
        if (oldSock && oldSock.id !== socket.id) {
          oldSock.emit('forceLogout', 'Prijavljeni ste s drugog prozora.');
          oldSock.disconnect(true);
        }
        delete users[existing.id];
      } else {
        const msg = 'Nadimak je trenutno zauzet.';
        socket.emit('authErr', msg);
        if (typeof ack === 'function') ack({ ok: false, err: msg });
        return;
      }
    }

    clearGrace(rawName);
    users[socket.id] = {
      id: socket.id,
      name: rawName,
      isAdmin,
      isReg,
      ip,
      token
    };
    sessionIndex[token] = socket.id;

    const payload = {
      id: socket.id,
      name: rawName,
      isAdmin,
      isReg,
      token
    };

    socket.emit('joined', payload);
    if (typeof ack === 'function') ack({ ok: true, user: payload });

    io.emit('sys', esc(rawName) + ' je ušao/la u sobu.');
    broadcastUsers();
  } catch (e) {
    console.error('Greška pri prijavi:', e);
    if (typeof ack === 'function') ack({ ok: false, err: 'Greška na serveru.' });
  }
}

io.on('connection', (socket) => {
  socket.on('join', (data, ack) => handleJoin(socket, data, ack));
  socket.on('auth', (data, ack) => handleJoin(socket, data, ack));

  socket.on('resumeSession', (data, ack) => {
    const token = data && data.token;
    const name = data && data.name;
    if (!token || !name) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    const low = name.toLowerCase();
    const existing = findUserByName(name);
    if (existing && existing.token === token) {
      clearGrace(name);
      const oldId = existing.id;
      delete users[oldId];
      existing.id = socket.id;
      existing.ip = getIp(socket);
      users[socket.id] = existing;
      sessionIndex[token] = socket.id;
      broadcastUsers();
      if (typeof ack === 'function') ack({ ok: true, id: socket.id });
      return;
    }
    if (typeof ack === 'function') ack({ ok: false });
  });

  socket.on('pubMsg', (data, ack) => {
    const u = users[socket.id];
    const txt = typeof data === 'string' ? data : (data && data.text);
    if (!u || !txt || !txt.trim()) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    const clean = txt.trim().slice(0, 600);
    io.emit('pubMsg', {
      fromId: u.id,
      fromName: u.name,
      isAdmin: u.isAdmin,
      html: fmt(clean),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    });
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('pvtMsg', (data, ack) => {
    const u = users[socket.id];
    if (!u || !data || !data.text || !data.text.trim()) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    let target = data.toId ? users[data.toId] : null;
    if (!target && data.toName) {
      target = findUserByName(data.toName);
    }
    if (!target) {
      if (typeof ack === 'function') ack({ ok: false, err: 'Korisnik nije online.' });
      return;
    }
    const clean = data.text.trim().slice(0, 600);
    const msgObj = {
      fromId: u.id,
      fromName: u.name,
      toId: target.id,
      toName: target.name,
      html: fmt(clean),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    io.to(target.id).emit('pvtMsg', msgObj);
    socket.emit('pvtMsg', msgObj);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('kickUser', (targetId) => {
    const admin = users[socket.id];
    const target = users[targetId];
    if (!admin || !admin.isAdmin || !target || target.isAdmin) return;
    kicked[target.name.toLowerCase()] = Date.now() + 5 * 60 * 1000;
    clearGrace(target.name);
    const tSock = io.sockets.sockets.get(targetId);
    if (tSock) {
      tSock.emit('forceLogout', 'Izbačeni ste iz sobe od strane Admina (5 min).');
      tSock.disconnect(true);
    }
    delete users[targetId];
    io.emit('sys', esc(target.name) + ' je izbačen/a (Kick).');
    broadcastUsers();
  });

  socket.on('banUser', (targetId) => {
    const admin = users[socket.id];
    const target = users[targetId];
    if (!admin || !admin.isAdmin || !target || target.isAdmin) return;
    banned[target.ip] = { name: target.name, ip: target.ip };
    clearGrace(target.name);
    const tSock = io.sockets.sockets.get(targetId);
    if (tSock) {
      tSock.emit('forceLogout', 'Zabranjen vam je pristup (BAN).');
      tSock.disconnect(true);
    }
    delete users[targetId];
    io.emit('sys', esc(target.name) + ' je baniran/a (BAN).');
    broadcastUsers();
  });

  socket.on('getAdminData', () => {
    const admin = users[socket.id];
    if (!admin || !admin.isAdmin) return;
    const now = Date.now();
    const activeKicks = Object.entries(kicked)
      .filter(([, exp]) => exp > now)
      .map(([name]) => name);
    socket.emit('adminData', {
      kicked: activeKicks,
      banned: Object.values(banned),
      registered: Object.keys(registered)
    });
  });

  socket.on('unkickUser', (name) => {
    const admin = users[socket.id];
    if (!admin || !admin.isAdmin || !name) return;
    delete kicked[name.toLowerCase()];
    socket.emit('getAdminDataReq');
  });

  socket.on('unbanIp', (ip) => {
    const admin = users[socket.id];
    if (!admin || !admin.isAdmin || !ip) return;
    delete banned[ip];
    socket.emit('getAdminDataReq');
  });

  socket.on('delReg', (name) => {
    const admin = users[socket.id];
    if (!admin || !admin.isAdmin || !name) return;
    delete registered[name.toLowerCase()];
    socket.emit('getAdminDataReq');
  });

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;
    const grace = (u.isAdmin || u.isReg) ? AUTH_GRACE_MS : GUEST_GRACE_MS;
    const key = u.name.toLowerCase();
    clearGrace(u.name);
    disconnectTimers[key] = setTimeout(() => {
      delete disconnectTimers[key];
      const cur = findUserByName(u.name);
      if (cur && cur.id === u.id) {
        delete users[cur.id];
        io.emit('sys', esc(cur.name) + ' je napustio/la sobu.');
        broadcastUsers();
      }
    }, grace);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Balkanci Chat v4.3 server pokrenut na portu ' + PORT);
});
