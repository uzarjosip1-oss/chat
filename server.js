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
  perMessageDeflate: false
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
  const rootHtml = path.join(__dirname, 'index.html');
  const pubHtml = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(rootHtml)) return res.sendFile(rootHtml);
  if (fs.existsSync(pubHtml)) return res.sendFile(pubHtml);
  res.status(404).send('index.html nije pronaden');
});

app.use(express.static(__dirname));
app.use(express.static(path.join(__dirname, 'public')));

const users = {};
const registered = {};
const banned = new Set();
const kicked = new Map();
const disconnectTimers = new Map();

function esc(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function fmt(text) {
  let s = esc(text);
  const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^\s<]*&amp;)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)?/g;
  s = s.replace(ytRegex, (match, id) => {
    return `<div class="yt-box"><div class="yt"><iframe src="https://www.youtube.com/embed/${id}?rel=0" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div><button type="button" class="yt-pin" onclick="pinYt('${id}')">📌 Mini-player (svira i u PVT)</button></div>`;
  });
  return s;
}

function getTime() {
  return new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zagreb' });
}

function getUserIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  if (fwd) return fwd.split(',')[0].trim();
  return socket.handshake.address || 'unknown';
}

let userBroadcastTimer = null;
function scheduleUserList() {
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
      return a.name.localeCompare(b.name);
    });
    io.emit('userList', list);
  }, 60);
}

function findUserByName(name) {
  const low = name.toLowerCase();
  return Object.values(users).find(u => u.name.toLowerCase() === low);
}

function findUserByToken(token) {
  if (!token) return null;
  return Object.values(users).find(u => u.token === token);
}

io.on('connection', socket => {
  const ip = getUserIp(socket);

  function handleJoin(data, cb) {
    const respond = typeof cb === 'function' ? cb : () => {};
    if (banned.has(ip)) {
      const msg = 'Pristup vam je trajno zabranjen (Ban).';
      socket.emit('authErr', msg);
      return respond({ ok: false, err: msg });
    }
    const kickExp = kicked.get(ip);
    if (kickExp && Date.now() < kickExp) {
      const sec = Math.ceil((kickExp - Date.now()) / 1000);
      const msg = `Izbaceni ste (Kick). Pokusajte ponovno za ${sec}s.`;
      socket.emit('authErr', msg);
      return respond({ ok: false, err: msg });
    } else if (kickExp) {
      kicked.delete(ip);
    }

    const mode = data?.mode || 'guest';
    const rawName = String(data?.name || '').trim().slice(0, 20);
    const pass = String(data?.pass || '');
    const token = String(data?.token || '') || (Date.now().toString(36) + Math.random().toString(36).slice(2));

    if (!rawName || rawName.length < 2) {
      const msg = 'Nadimak mora imati barem 2 znaka.';
      socket.emit('authErr', msg);
      return respond({ ok: false, err: msg });
    }

    const low = rawName.toLowerCase();
    let role = 'Gost';

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) {
        const msg = 'Netocna admin lozinka.';
        socket.emit('authErr', msg);
        return respond({ ok: false, err: msg });
      }
      role = 'admin';
    } else if (mode === 'register') {
      if (low === 'admin' || registered[low]) {
        const msg = 'Taj nadimak je vec registriran.';
        socket.emit('authErr', msg);
        return respond({ ok: false, err: msg });
      }
      if (pass.length < 3) {
        const msg = 'Lozinka mora imati barem 3 znaka.';
        socket.emit('authErr', msg);
        return respond({ ok: false, err: msg });
      }
      registered[low] = { name: rawName, pass };
      role = 'Clan';
    } else if (mode === 'login') {
      if (!registered[low] || registered[low].pass !== pass) {
        const msg = 'Netocan nadimak ili lozinka.';
        socket.emit('authErr', msg);
        return respond({ ok: false, err: msg });
      }
      role = 'Clan';
    } else {
      if (low === 'admin' || registered[low]) {
        const msg = 'Taj nadimak je rezerviran. Odaberite drugi.';
        socket.emit('authErr', msg);
        return respond({ ok: false, err: msg });
      }
      role = 'Gost';
    }

    const existing = findUserByName(rawName);
    let silentRejoin = false;
    if (existing) {
      const isPendingDc = disconnectTimers.has(existing.name.toLowerCase());
      const canTakeover = (role === 'admin' || role === 'Clan' || existing.token === token || isPendingDc);
      if (!canTakeover) {
        const msg = 'Nadimak je trenutno zauzet.';
        socket.emit('authErr', msg);
        return respond({ ok: false, err: msg });
      }
      if (isPendingDc) {
        clearTimeout(disconnectTimers.get(existing.name.toLowerCase()));
        disconnectTimers.delete(existing.name.toLowerCase());
        silentRejoin = true;
      }
      const oldSock = io.sockets.sockets.get(existing.id);
      if (oldSock && oldSock.id !== socket.id) {
        oldSock.emit('kicked', 'Prijavili ste se s drugog prozora.');
        oldSock.disconnect(true);
      }
      delete users[existing.id];
    }

    users[socket.id] = { id: socket.id, name: rawName, role, ip, token };
    const payload = { ok: true, id: socket.id, name: rawName, role, token };
    socket.emit('joined', payload);
    respond(payload);

    if (!silentRejoin) {
      io.emit('sys', `${esc(rawName)} (${role === 'admin' ? 'Admin' : role}) je usao/la u sobu.`);
    }
    scheduleUserList();
  }

  socket.on('join', handleJoin);
  socket.on('auth', handleJoin);

  socket.on('resumeSession', (data, cb) => {
    const respond = typeof cb === 'function' ? cb : () => {};
    const token = String(data?.token || '');
    const name = String(data?.name || '');
    if (!token || !name) return respond({ ok: false });

    const existing = findUserByToken(token) || findUserByName(name);
    if (existing && (existing.token === token || disconnectTimers.has(existing.name.toLowerCase()))) {
      const low = existing.name.toLowerCase();
      if (disconnectTimers.has(low)) {
        clearTimeout(disconnectTimers.get(low));
        disconnectTimers.delete(low);
      }
      const oldId = existing.id;
      delete users[oldId];
      existing.id = socket.id;
      existing.ip = ip;
      users[socket.id] = existing;
      scheduleUserList();
      return respond({ ok: true, id: socket.id, name: existing.name, role: existing.role, token: existing.token });
    }
    respond({ ok: false });
  });

  socket.on('pubMsg', (text, cb) => {
    const respond = typeof cb === 'function' ? cb : () => {};
    const u = users[socket.id];
    const clean = String(text || '').trim().slice(0, 600);
    if (!u || !clean) return respond({ ok: false });
    io.emit('pubMsg', {
      id: u.id,
      name: u.name,
      role: u.role,
      text: fmt(clean),
      time: getTime()
    });
    respond({ ok: true });
  });

  socket.on('pvtMsg', (data, cb) => {
    const respond = typeof cb === 'function' ? cb : () => {};
    const u = users[socket.id];
    const clean = String(data?.text || '').trim().slice(0, 600);
    if (!u || !clean) return respond({ ok: false });

    let target = users[data?.toId];
    if (!target && data?.toName) {
      target = findUserByName(data.toName);
    }
    if (!target) return respond({ ok: false, err: 'Korisnik vise nije na chatu.' });

    const msgObj = {
      fromId: u.id,
      fromName: u.name,
      fromRole: u.role,
      toId: target.id,
      toName: target.name,
      text: fmt(clean),
      time: getTime()
    };
    socket.emit('pvtMsg', msgObj);
    if (target.id !== socket.id) {
      io.to(target.id).emit('pvtMsg', msgObj);
    }
    respond({ ok: true, targetId: target.id, targetName: target.name });
  });

  socket.on('adminAction', (data, cb) => {
    const respond = typeof cb === 'function' ? cb : () => {};
    const admin = users[socket.id];
    if (!admin || admin.role !== 'admin') return respond({ ok: false });

    const { action, targetId, targetName } = data || {};
    if (action === 'kick') {
      const target = users[targetId] || (targetName ? findUserByName(targetName) : null);
      if (target && target.role !== 'admin') {
        kicked.set(target.ip, Date.now() + 5 * 60 * 1000);
        const tSock = io.sockets.sockets.get(target.id);
        if (tSock) {
          tSock.emit('kicked', 'Admin vas je izbacio iz sobe na 5 minuta.');
          tSock.disconnect(true);
        }
        delete users[target.id];
        io.emit('sys', `Admin je izbacio korisnika ${esc(target.name)}.`);
        scheduleUserList();
      }
    } else if (action === 'ban') {
      const target = users[targetId] || (targetName ? findUserByName(targetName) : null);
      if (target && target.role !== 'admin') {
        banned.add(target.ip);
        const tSock = io.sockets.sockets.get(target.id);
        if (tSock) {
          tSock.emit('kicked', 'Admin vam je trajno zabranio pristup.');
          tSock.disconnect(true);
        }
        delete users[target.id];
        io.emit('sys', `Admin je banirao korisnika ${esc(target.name)}.`);
        scheduleUserList();
      }
    } else if (action === 'unkick') {
      kicked.delete(targetId);
    } else if (action === 'unban') {
      banned.delete(targetId);
    } else if (action === 'delReg') {
      delete registered[String(targetId || '').toLowerCase()];
    }

    socket.emit('adminData', {
      kicked: Array.from(kicked.keys()),
      banned: Array.from(banned),
      registered: Object.values(registered).map(r => r.name)
    });
    respond({ ok: true });
  });

  socket.on('getAdminData', () => {
    const admin = users[socket.id];
    if (!admin || admin.role !== 'admin') return;
    socket.emit('adminData', {
      kicked: Array.from(kicked.keys()),
      banned: Array.from(banned),
      registered: Object.values(registered).map(r => r.name)
    });
  });

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;
    const low = u.name.toLowerCase();
    const delay = u.role === 'Gost' ? GUEST_GRACE_MS : AUTH_GRACE_MS;

    if (disconnectTimers.has(low)) clearTimeout(disconnectTimers.get(low));
    const timer = setTimeout(() => {
      disconnectTimers.delete(low);
      if (users[socket.id]) {
        delete users[socket.id];
        io.emit('sys', `${esc(u.name)} je napustio/la sobu.`);
        scheduleUserList();
      }
    }, delay);
    disconnectTimers.set(low, timer);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Server radi na portu ' + PORT));
