const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 25000,
  pingTimeout: 60000,
  allowEIO3: true,
  perMessageDeflate: false,
  cors: { origin: '*' }
});

const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';
const GUEST_GRACE_MS = 35000;
const AUTH_GRACE_MS = 60000;

app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/ping', (req, res) => {
  res.status(200).send('OK');
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const users = {}; // socketId -> user object
const sessions = {}; // token -> user object
const registered = {}; // lowerName -> { name, pass }
const bannedIps = new Set();
const bannedNames = new Set();
const kickedNames = new Map(); // lowerName -> timeoutId
const disconnectTimers = new Map(); // token -> timeoutId

const esc = s => String(s || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const fmt = t => {
  const safe = esc(t);
  return safe.replace(
    /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^\s<]*&amp;)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g,
    (_, id) =>
      `<div class="yt-box">` +
        `<div class="yt"><iframe src="https://www.youtube.com/embed/${id}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>` +
        `<button type="button" class="yt-pin-btn" onclick="openMiniPlayer('${id}')">📌 Pusti u mini-playeru (radi i u PVT)</button>` +
      `</div>`
  );
};

const getIp = socket => {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  if (fwd) return fwd.split(',')[0].trim();
  return socket.handshake.address || 'unknown';
};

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

function sendAdminData(socket) {
  if (!socket) return;
  const u = users[socket.id];
  if (!u || u.role !== 'admin') return;
  socket.emit('adminData', {
    bannedIps: Array.from(bannedIps),
    bannedNames: Array.from(bannedNames),
    kickedNames: Array.from(kickedNames.keys()),
    registered: Object.values(registered).map(r => r.name)
  });
}

function removeUserCompletely(token, announce = true) {
  const sess = sessions[token];
  if (!sess) return;
  if (disconnectTimers.has(token)) {
    clearTimeout(disconnectTimers.get(token));
    disconnectTimers.delete(token);
  }
  delete users[sess.id];
  delete sessions[token];
  if (announce) {
    io.emit('sys', `${esc(sess.name)} je napustio/la sobu.`);
  }
  broadcastUsers();
}

io.on('connection', socket => {
  const ip = getIp(socket);

  socket.on('resumeSession', (data, cb) => {
    const token = data && data.token;
    if (!token || !sessions[token]) {
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }
    const sess = sessions[token];
    const lower = sess.name.toLowerCase();
    if (bannedIps.has(ip) || bannedNames.has(lower) || kickedNames.has(lower)) {
      removeUserCompletely(token, false);
      if (typeof cb === 'function') cb({ ok: false, reason: 'Pristup zabranjen.' });
      return;
    }
    if (disconnectTimers.has(token)) {
      clearTimeout(disconnectTimers.get(token));
      disconnectTimers.delete(token);
    }
    if (sess.id && sess.id !== socket.id) {
      delete users[sess.id];
    }
    sess.id = socket.id;
    sess.ip = ip;
    users[socket.id] = sess;
    broadcastUsers();
    if (typeof cb === 'function') cb({ ok: true, user: { id: sess.id, name: sess.name, role: sess.role, token } });
  });

  socket.on('join', (data, cb) => {
    const mode = (data && data.mode) || 'guest';
    const rawName = String((data && data.name) || '').trim().slice(0, 22);
    const pass = String((data && data.pass) || '');
    const lower = rawName.toLowerCase();

    const reply = res => {
      if (typeof cb === 'function') cb(res);
      else if (!res.ok) socket.emit('joinErr', res.error);
    };

    if (!rawName || rawName.length < 2) {
      return reply({ ok: false, error: 'Nadimak mora imati barem 2 znaka.' });
    }
    if (bannedIps.has(ip) || bannedNames.has(lower)) {
      return reply({ ok: false, error: 'Imate trajnu zabranu (BAN) pristupa chatu.' });
    }
    if (kickedNames.has(lower)) {
      return reply({ ok: false, error: 'Privremeno ste izbačeni (KICK). Pokušajte kasnije ili pričekajte unkick.' });
    }

    let role = 'guest';
    let canTakeover = false;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) {
        return reply({ ok: false, error: 'Pogrešna admin lozinka.' });
      }
      role = 'admin';
      canTakeover = true;
    } else if (mode === 'register') {
      if (lower === 'admin') {
        return reply({ ok: false, error: 'Taj nadimak je rezerviran.' });
      }
      if (pass.length < 3) {
        return reply({ ok: false, error: 'Lozinka mora imati barem 3 znaka.' });
      }
      if (registered[lower]) {
        return reply({ ok: false, error: 'Nadimak je već registriran.' });
      }
      registered[lower] = { name: rawName, pass };
      role = 'member';
      canTakeover = true;
    } else if (mode === 'login') {
      const reg = registered[lower];
      if (!reg || reg.pass !== pass) {
        return reply({ ok: false, error: 'Pogrešan nadimak ili lozinka.' });
      }
      role = 'member';
      canTakeover = true;
    } else {
      if (lower === 'admin' || registered[lower]) {
        return reply({ ok: false, error: 'Nadimak je registriran. Odaberite Prijava ili drugi nadimak.' });
      }
    }

    const existingEntry = Object.entries(sessions).find(([, s]) => s.name.toLowerCase() === lower);
    if (existingEntry) {
      const [oldToken, oldSess] = existingEntry;
      const isPendingDisconnect = disconnectTimers.has(oldToken);
      if (canTakeover || isPendingDisconnect) {
        const oldSock = io.sockets.sockets.get(oldSess.id);
        if (oldSock && oldSock.id !== socket.id) {
          oldSock.emit('kicked', 'Prijavljeni ste s drugog prozora ili uređaja.');
          oldSock.disconnect(true);
        }
        removeUserCompletely(oldToken, false);
      } else {
        return reply({ ok: false, error: 'Nadimak je trenutno zauzet.' });
      }
    }

    const token = crypto.randomBytes(16).toString('hex');
    const userObj = { id: socket.id, name: rawName, role, ip, token };
    users[socket.id] = userObj;
    sessions[token] = userObj;

    const roleLabel = role === 'admin' ? 'Admin' : role === 'member' ? 'Član' : 'Gost';
    io.emit('sys', `${esc(rawName)} (${roleLabel}) je ušao/la u sobu.`);
    broadcastUsers();

    reply({ ok: true, user: { id: socket.id, name: rawName, role, token } });
  });

  socket.on('pubMsg', (text, cb) => {
    const u = users[socket.id];
    const clean = String(text || '').trim().slice(0, 600);
    if (!u || !clean) {
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }
    io.emit('pubMsg', {
      id: u.id,
      name: u.name,
      role: u.role,
      html: fmt(clean),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    });
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('pvtMsg', (data, cb) => {
    const u = users[socket.id];
    const clean = String((data && data.text) || '').trim().slice(0, 600);
    const toId = data && data.toId;
    const toName = String((data && data.toName) || '').trim().toLowerCase();

    if (!u || !clean) {
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }

    let target = toId ? users[toId] : null;
    if (!target && toName) {
      target = Object.values(users).find(x => x.name.toLowerCase() === toName);
    }

    if (!target) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Korisnik više nije online.' });
      return;
    }

    const payload = {
      fromId: u.id,
      fromName: u.name,
      fromRole: u.role,
      toId: target.id,
      toName: target.name,
      html: fmt(clean),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };

    target.id && io.to(target.id).emit('pvtMsg', payload);
    if (target.id !== u.id) {
      socket.emit('pvtMsg', payload);
    }
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('adminAction', data => {
    const admin = users[socket.id];
    if (!admin || admin.role !== 'admin' || !data) return;

    const { action, targetId, value } = data;
    const target = targetId ? users[targetId] : null;

    if (action === 'getData') {
      return sendAdminData(socket);
    }

    if (action === 'kick' && target && target.role !== 'admin') {
      const lower = target.name.toLowerCase();
      if (kickedNames.has(lower)) clearTimeout(kickedNames.get(lower));
      const tid = setTimeout(() => {
        kickedNames.delete(lower);
        sendAdminData(socket);
      }, 5 * 60 * 1000);
      kickedNames.set(lower, tid);

      const tSock = io.sockets.sockets.get(target.id);
      if (tSock) {
        tSock.emit('kicked', 'Admin vas je izbacio (KICK na 5 min).');
        tSock.disconnect(true);
      }
      removeUserCompletely(target.token, false);
      io.emit('sys', `Admin je izbacio (KICK) korisnika ${esc(target.name)}.`);
      sendAdminData(socket);
    }

    if (action === 'ban' && target && target.role !== 'admin') {
      const lower = target.name.toLowerCase();
      bannedNames.add(lower);
      if (target.ip && target.ip !== 'unknown') bannedIps.add(target.ip);

      const tSock = io.sockets.sockets.get(target.id);
      if (tSock) {
        tSock.emit('kicked', 'Admin vam je dao trajni BAN.');
        tSock.disconnect(true);
      }
      removeUserCompletely(target.token, false);
      io.emit('sys', `Admin je zabranio pristup (BAN) korisniku ${esc(target.name)}.`);
      sendAdminData(socket);
    }

    if (action === 'unkick' && value) {
      const lower = String(value).toLowerCase();
      if (kickedNames.has(lower)) {
        clearTimeout(kickedNames.get(lower));
        kickedNames.delete(lower);
      }
      sendAdminData(socket);
    }

    if (action === 'unbanName' && value) {
      bannedNames.delete(String(value).toLowerCase());
      sendAdminData(socket);
    }

    if (action === 'unbanIp' && value) {
      bannedIps.delete(String(value));
      sendAdminData(socket);
    }

    if (action === 'delReg' && value) {
      delete registered[String(value).toLowerCase()];
      sendAdminData(socket);
    }
  });

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;
    const token = u.token;
    const delay = u.role === 'guest' ? GUEST_GRACE_MS : AUTH_GRACE_MS;

    if (disconnectTimers.has(token)) clearTimeout(disconnectTimers.get(token));
    const timer = setTimeout(() => {
      removeUserCompletely(token, true);
    }, delay);
    disconnectTimers.set(token, timer);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Balkanci Chat v3.6 pokrenut na portu ${PORT}`);
});
