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

const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';
const GUEST_GRACE_MS = 35000;
const AUTH_GRACE_MS = 60000;

const users = new Map();
const tokenToUser = new Map();
const registered = new Map();
const kicked = new Set();
const banned = new Set();

function resolveIndexPath() {
  const rootPath = path.join(__dirname, 'index.html');
  if (fs.existsSync(rootPath)) return rootPath;
  const pubPath = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(pubPath)) return pubPath;
  return rootPath;
}

app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.get('/ping', (req, res) => res.status(200).send('OK'));

app.get('/', (req, res) => {
  res.sendFile(resolveIndexPath());
});

app.use(express.static(__dirname));
app.use(express.static(path.join(__dirname, 'public')));

const esc = s => String(s || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function formatMessage(text) {
  let safe = esc(text);
  const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^\s&<]*&amp;)*v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/gi;
  safe = safe.replace(ytRegex, (match, videoId) => {
    return `<div class="yt-box"><div class="yt"><iframe src="https://www.youtube.com/embed/${videoId}?rel=0" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" frameborder="0" allowfullscreen></iframe></div><button type="button" class="yt-pin-btn" onclick="pinYoutube('${videoId}')">📌 Pokreni u mini-playeru (radi i u PVT)</button></div>`;
  });
  return safe;
}

function getTime() {
  return new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });
}

function genToken() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

let listTimer = null;
function broadcastUserList() {
  if (listTimer) return;
  listTimer = setTimeout(() => {
    listTimer = null;
    const list = [];
    for (const u of users.values()) {
      list.push({ id: u.id, name: u.name, role: u.role });
    }
    list.sort((a, b) => {
      if (a.role === 'admin' && b.role !== 'admin') return -1;
      if (b.role === 'admin' && a.role !== 'admin') return 1;
      return a.name.localeCompare(b.name, 'hr');
    });
    io.emit('userList', list);
  }, 80);
}

function findUserByName(name) {
  const lower = name.toLowerCase();
  for (const u of users.values()) {
    if (u.name.toLowerCase() === lower) return u;
  }
  return null;
}

function removeUserSession(u, announce = true) {
  if (!u) return;
  if (u.disconnectTimer) {
    clearTimeout(u.disconnectTimer);
    u.disconnectTimer = null;
  }
  users.delete(u.id);
  tokenToUser.delete(u.token);
  if (announce) {
    io.emit('sys', `${u.name} je napustio/la sobu.`);
  }
  broadcastUserList();
}

io.on('connection', (socket) => {
  socket.on('join', (data, cb) => {
    const rawName = String(data?.name || '').trim().slice(0, 24);
    const mode = data?.mode || 'guest';
    const pass = String(data?.pass || '');
    const lower = rawName.toLowerCase();

    if (!rawName || rawName.length < 2) {
      return cb?.({ ok: false, err: 'Nadimak mora imati barem 2 znaka.' });
    }
    if (banned.has(lower)) {
      return cb?.({ ok: false, err: 'Vaš nadimak je trajno banovan iz sobe.' });
    }
    if (kicked.has(lower)) {
      return cb?.({ ok: false, err: 'Privremeno ste izbačeni (kick). Pričekajte da admin ukloni zabranu.' });
    }

    let role = 'guest';
    let isVerifiedOwner = false;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) {
        return cb?.({ ok: false, err: 'Pogrešna admin lozinka.' });
      }
      role = 'admin';
      isVerifiedOwner = true;
    } else if (mode === 'register') {
      if (pass.length < 3) {
        return cb?.({ ok: false, err: 'Lozinka za registraciju mora imati barem 3 znaka.' });
      }
      if (registered.has(lower)) {
        return cb?.({ ok: false, err: 'Taj nadimak je već registriran. Odaberite Prijava.' });
      }
      registered.set(lower, { name: rawName, pass });
      role = 'member';
      isVerifiedOwner = true;
    } else if (mode === 'login') {
      const reg = registered.get(lower);
      if (!reg || reg.pass !== pass) {
        return cb?.({ ok: false, err: 'Pogrešan nadimak ili lozinka.' });
      }
      role = 'member';
      isVerifiedOwner = true;
    } else {
      if (registered.has(lower)) {
        return cb?.({ ok: false, err: 'Taj nadimak je registriran. Prijavite se s lozinkom.' });
      }
    }

    const existing = findUserByName(rawName);
    if (existing) {
      if (isVerifiedOwner || existing.disconnectTimer) {
        const oldSock = io.sockets.sockets.get(existing.id);
        if (oldSock) {
          oldSock.emit('kicked', 'Prijavljeni ste s drugog prozora/uređaja.');
          oldSock.disconnect(true);
        }
        removeUserSession(existing, false);
      } else {
        return cb?.({ ok: false, err: 'Nadimak je trenutno zauzet.' });
      }
    }

    const token = genToken();
    const userObj = {
      id: socket.id,
      name: rawName,
      role,
      token,
      disconnectTimer: null
    };

    users.set(socket.id, userObj);
    tokenToUser.set(token, userObj);

    const roleLabel = role === 'admin' ? 'Admin' : (role === 'member' ? 'Član' : 'Gost');
    io.emit('sys', `${rawName} (${roleLabel}) je ušao/la u sobu.`);
    broadcastUserList();

    cb?.({ ok: true, id: socket.id, name: rawName, role, token });
  });

  socket.on('resumeSession', (data, cb) => {
    const token = String(data?.token || '');
    const u = tokenToUser.get(token);
    if (!u) {
      return cb?.({ ok: false });
    }
    if (banned.has(u.name.toLowerCase()) || kicked.has(u.name.toLowerCase())) {
      removeUserSession(u, false);
      return cb?.({ ok: false });
    }

    if (u.disconnectTimer) {
      clearTimeout(u.disconnectTimer);
      u.disconnectTimer = null;
    }

    if (u.id !== socket.id) {
      users.delete(u.id);
      u.id = socket.id;
      users.set(socket.id, u);
    }

    broadcastUserList();
    cb?.({ ok: true, id: u.id, name: u.name, role: u.role, token: u.token });
  });

  socket.on('pubMsg', (data, cb) => {
    const u = users.get(socket.id);
    const text = String(data?.text || '').trim().slice(0, 800);
    if (!u || !text) return cb?.({ ok: false });

    io.emit('pubMsg', {
      id: u.id,
      name: u.name,
      role: u.role,
      time: getTime(),
      html: formatMessage(text)
    });
    cb?.({ ok: true });
  });

  socket.on('pvtMsg', (data, cb) => {
    const u = users.get(socket.id);
    const text = String(data?.text || '').trim().slice(0, 800);
    if (!u || !text) return cb?.({ ok: false });

    let target = users.get(data?.toId);
    if (!target && data?.toName) {
      target = findUserByName(String(data.toName));
    }
    if (!target) {
      return cb?.({ ok: false, err: 'Korisnik više nije na mreži.' });
    }

    const payload = {
      fromId: u.id,
      fromName: u.name,
      fromRole: u.role,
      toId: target.id,
      toName: target.name,
      time: getTime(),
      html: formatMessage(text)
    };

    io.to(target.id).emit('pvtMsg', payload);
    if (target.id !== u.id) {
      socket.emit('pvtMsg', payload);
    }
    cb?.({ ok: true });
  });

  socket.on('adminAction', (data, cb) => {
    const admin = users.get(socket.id);
    if (!admin || admin.role !== 'admin') return cb?.({ ok: false });

    const action = data?.action;
    const targetName = String(data?.targetName || '').trim();
    const lower = targetName.toLowerCase();

    if (action === 'kick' || action === 'ban') {
      const target = findUserByName(targetName);
      if (!target || target.role === 'admin') return cb?.({ ok: false });

      if (action === 'kick') kicked.add(lower);
      if (action === 'ban') {
        banned.add(lower);
        kicked.delete(lower);
      }

      const targetSock = io.sockets.sockets.get(target.id);
      if (targetSock) {
        targetSock.emit('kicked', action === 'ban' ? 'Trajno ste banovani od strane admina.' : 'Izbačeni ste (kick) od strane admina.');
        targetSock.disconnect(true);
      }
      removeUserSession(target, false);
      io.emit('sys', `${target.name} je ${action === 'ban' ? 'banovan/a' : 'izbačen/a'} od strane admina.`);
      return cb?.({ ok: true });
    }

    if (action === 'unkick') {
      kicked.delete(lower);
      return cb?.({ ok: true });
    }
    if (action === 'unban') {
      banned.delete(lower);
      return cb?.({ ok: true });
    }
    if (action === 'delReg') {
      registered.delete(lower);
      return cb?.({ ok: true });
    }
    if (action === 'getLists') {
      return cb?.({
        ok: true,
        kicked: Array.from(kicked),
        banned: Array.from(banned),
        registered: Array.from(registered.values()).map(r => r.name)
      });
    }
  });

  socket.on('disconnect', () => {
    const u = users.get(socket.id);
    if (!u) return;
    if (u.disconnectTimer) clearTimeout(u.disconnectTimer);

    const delay = u.role === 'guest' ? GUEST_GRACE_MS : AUTH_GRACE_MS;
    u.disconnectTimer = setTimeout(() => {
      if (u.id === socket.id) {
        removeUserSession(u, true);
      }
    }, delay);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Balkanci Chat v3.7 radi na portu ${PORT}`);
});
