const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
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
  const pubIndex = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(rootIndex)) return res.sendFile(rootIndex);
  if (fs.existsSync(pubIndex)) return res.sendFile(pubIndex);
  res.status(404).send('index.html nije pronaden.');
});

app.use(express.static(__dirname));

const users = {};
const registered = {};
const kicked = {};
const banned = new Set();
const disconnectTimers = {};

const esc = s => String(s || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const fmt = t => {
  const safe = esc(t);
  return safe.replace(
    /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^&\s<]*&amp;)*v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g,
    (match, id) =>
      `<div class="yt-box"><div class="yt"><iframe src="https://www.youtube.com/embed/${id}?rel=0" referrerpolicy="strict-origin-when-cross-origin" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div><button type="button" class="yt-pin-btn" onclick="openMiniPlayer('${id}')">📌 Pusti u mini-playeru (radi i u PVT)</button></div>`
  );
};

const nowTime = () => {
  const d = new Date();
  return d.toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zagreb' });
};

let listTimer = null;
function broadcastUsers() {
  if (listTimer) return;
  listTimer = setTimeout(() => {
    listTimer = null;
    const list = Object.values(users).map(u => ({
      id: u.id,
      name: u.name,
      role: u.role,
      away: !!u.away
    }));
    io.emit('userList', list);
  }, 60);
}

function findUserByName(name) {
  const low = String(name || '').trim().toLowerCase();
  return Object.values(users).find(u => u.name.toLowerCase() === low);
}

function findUserByToken(token) {
  if (!token) return null;
  return Object.values(users).find(u => u.token === token);
}

function removeUserCompletely(id, announce = true) {
  if (disconnectTimers[id]) {
    clearTimeout(disconnectTimers[id]);
    delete disconnectTimers[id];
  }
  const u = users[id];
  if (!u) return;
  delete users[id];
  if (announce) {
    io.emit('sys', `${u.name} je napustio/la sobu.`);
  }
  broadcastUsers();
}

io.on('connection', socket => {
  const ip = (socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();

  socket.on('resumeSession', (data, cb) => {
    const token = data && data.token;
    const existing = findUserByToken(token);
    if (!existing) {
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }
    const oldId = existing.id;
    if (disconnectTimers[oldId]) {
      clearTimeout(disconnectTimers[oldId]);
      delete disconnectTimers[oldId];
    }
    delete users[oldId];
    existing.id = socket.id;
    existing.ip = ip;
    existing.away = false;
    users[socket.id] = existing;
    broadcastUsers();
    if (typeof cb === 'function') {
      cb({ ok: true, id: socket.id, name: existing.name, role: existing.role, token: existing.token });
    }
  });

  function handleJoin(data, cb) {
    const reply = res => {
      if (typeof cb === 'function') cb(res);
      else if (!res.ok) socket.emit('authErr', res.msg);
      else socket.emit('joined', res);
    };

    if (banned.has(ip)) {
      return reply({ ok: false, msg: 'Vaša IP adresa je trajno blokirana (Ban).' });
    }

    const mode = (data && data.mode) || 'guest';
    const rawName = String((data && data.name) || '').trim();
    const pass = String((data && data.pass) || '');

    if (!rawName || rawName.length < 2 || rawName.length > 20) {
      return reply({ ok: false, msg: 'Nadimak mora imati između 2 i 20 znakova.' });
    }
    if (!/^[a-zA-Z0-9čćžšđČĆŽŠĐ _.-]+$/.test(rawName)) {
      return reply({ ok: false, msg: 'Nadimak sadrži nedozvoljene znakove.' });
    }

    const low = rawName.toLowerCase();
    if (kicked[low] && Date.now() < kicked[low]) {
      const rem = Math.ceil((kicked[low] - Date.now()) / 60000);
      return reply({ ok: false, msg: `Privremeno ste izbačeni (Kick). Pokušajte za ${rem} min.` });
    } else if (kicked[low]) {
      delete kicked[low];
    }

    let role = 'Gost';
    let canTakeOver = false;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) {
        return reply({ ok: false, msg: 'Pogrešna Admin lozinka!' });
      }
      role = 'Admin';
      canTakeOver = true;
    } else if (mode === 'register') {
      if (low === 'admin' || registered[low]) {
        return reply({ ok: false, msg: 'Taj nadimak je već registriran.' });
      }
      if (pass.length < 3) {
        return reply({ ok: false, msg: 'Lozinka mora imati najmanje 3 znaka.' });
      }
      registered[low] = { name: rawName, pass };
      role = 'Član';
      canTakeOver = true;
    } else if (mode === 'login') {
      if (!registered[low] || registered[low].pass !== pass) {
        return reply({ ok: false, msg: 'Pogrešan nadimak ili lozinka.' });
      }
      role = 'Član';
      canTakeOver = true;
    } else {
      if (low === 'admin' || registered[low]) {
        return reply({ ok: false, msg: 'Taj nadimak je rezerviran za registriranog korisnika.' });
      }
    }

    const existing = findUserByName(rawName);
    if (existing) {
      const isGhost = !!disconnectTimers[existing.id];
      if (canTakeOver || isGhost) {
        const oldSock = io.sockets.sockets.get(existing.id);
        if (oldSock) {
          oldSock.emit('kicked', 'Prijavili ste se s drugog prozora ili uređaja.');
          oldSock.disconnect(true);
        }
        removeUserCompletely(existing.id, false);
      } else {
        return reply({ ok: false, msg: 'Nadimak je trenutno zauzet.' });
      }
    }

    const token = crypto.randomBytes(16).toString('hex');
    users[socket.id] = {
      id: socket.id,
      name: rawName,
      role,
      ip,
      token,
      away: false
    };

    reply({ ok: true, id: socket.id, name: rawName, role, token });
    io.emit('sys', `${rawName} (${role}) je ušao/la u sobu.`);
    broadcastUsers();
  }

  socket.on('join', handleJoin);
  socket.on('auth', handleJoin);

  socket.on('pubMsg', (data, cb) => {
    const u = users[socket.id];
    const txt = String(typeof data === 'string' ? data : (data && data.text) || '').trim();
    if (!u) {
      if (typeof cb === 'function') cb({ ok: false, reason: 'no_session' });
      return;
    }
    if (!txt) {
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }
    const clean = txt.slice(0, 600);
    io.emit('pubMsg', {
      id: socket.id,
      name: u.name,
      role: u.role,
      text: fmt(clean),
      time: nowTime()
    });
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('pvtMsg', (data, cb) => {
    const u = users[socket.id];
    if (!u || !data) {
      if (typeof cb === 'function') cb({ ok: false, reason: 'no_session' });
      return;
    }
    const txt = String(data.text || '').trim();
    if (!txt) {
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }
    let target = data.toId ? users[data.toId] : null;
    if (!target && data.toName) {
      target = findUserByName(data.toName);
    }
    if (!target) {
      if (typeof cb === 'function') cb({ ok: false, reason: 'offline' });
      return;
    }
    const clean = txt.slice(0, 600);
    const payload = {
      fromId: socket.id,
      fromName: u.name,
      fromRole: u.role,
      toId: target.id,
      toName: target.name,
      text: fmt(clean),
      time: nowTime()
    };
    io.to(target.id).emit('pvtMsg', payload);
    if (target.id !== socket.id) {
      socket.emit('pvtMsg', payload);
    }
    if (typeof cb === 'function') cb({ ok: true, toId: target.id });
  });

  socket.on('kickUser', targetId => {
    const admin = users[socket.id];
    const target = users[targetId];
    if (!admin || admin.role !== 'Admin' || !target || target.role === 'Admin') return;
    kicked[target.name.toLowerCase()] = Date.now() + 10 * 60 * 1000;
    const tSock = io.sockets.sockets.get(targetId);
    if (tSock) {
      tSock.emit('kicked', 'Admin vas je izbacio iz sobe na 10 minuta.');
      tSock.disconnect(true);
    }
    removeUserCompletely(targetId, false);
    io.emit('sys', `Admin je izbacio (Kick) korisnika ${target.name} na 10 minuta.`);
  });

  socket.on('banUser', targetId => {
    const admin = users[socket.id];
    const target = users[targetId];
    if (!admin || admin.role !== 'Admin' || !target || target.role === 'Admin') return;
    if (target.ip) banned.add(target.ip);
    const tSock = io.sockets.sockets.get(targetId);
    if (tSock) {
      tSock.emit('kicked', 'Admin vam je trajno zabranio pristup (Ban).');
      tSock.disconnect(true);
    }
    removeUserCompletely(targetId, false);
    io.emit('sys', `Admin je trajno blokirao (Ban) korisnika ${target.name}.`);
  });

  socket.on('getAdminData', cb => {
    const admin = users[socket.id];
    if (!admin || admin.role !== 'Admin') return;
    const now = Date.now();
    const activeKicks = Object.entries(kicked)
      .filter(([, exp]) => exp > now)
      .map(([name, exp]) => ({ name, mins: Math.ceil((exp - now) / 60000) }));
    const data = {
      kicked: activeKicks,
      banned: Array.from(banned),
      registered: Object.values(registered).map(r => r.name)
    };
    if (typeof cb === 'function') cb(data);
    else socket.emit('adminData', data);
  });

  socket.on('unkickUser', name => {
    const admin = users[socket.id];
    if (!admin || admin.role !== 'Admin') return;
    delete kicked[String(name || '').toLowerCase()];
    socket.emit('adminToast', `Uklonjen Kick za ${name}.`);
  });

  socket.on('unbanIp', targetIp => {
    const admin = users[socket.id];
    if (!admin || admin.role !== 'Admin') return;
    banned.delete(targetIp);
    socket.emit('adminToast', `Uklonjen Ban za IP ${targetIp}.`);
  });

  socket.on('deleteReg', name => {
    const admin = users[socket.id];
    if (!admin || admin.role !== 'Admin') return;
    delete registered[String(name || '').toLowerCase()];
    socket.emit('adminToast', `Obrisana registracija: ${name}.`);
  });

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;
    u.away = true;
    const grace = u.role === 'Gost' ? GUEST_GRACE_MS : AUTH_GRACE_MS;
    const id = socket.id;
    disconnectTimers[id] = setTimeout(() => {
      removeUserCompletely(id, true);
    }, grace);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat v3.9 radi na portu ${PORT}`));
