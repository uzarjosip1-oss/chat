const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 25000,
  pingTimeout: 60000,
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 10000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'Admin1234';

app.get('/ping', (req, res) => res.send('OK'));

app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'index.html'));
});

const users = {};         // socket.id -> { id, name, isAdmin, token }
const registered = {};    // lowercaseName -> { name, pass }
const banned = new Set(); // lowercaseName
const kicked = {};        // lowercaseName -> timestamp
const muted = {};         // lowercaseName -> timestamp
const graceTimers = {};   // token -> timeoutId

const esc = s => String(s || '').replace(/[&<>"']/g, m => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[m]));

function formatMsg(text) {
  let safe = esc(text);

  // YouTube embed
  const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g;
  safe = safe.replace(ytRegex, (_, id) =>
    `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${id}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe></div><button class="yt-pin" onclick="pinVideo('${id}')">📌 Mini-player (svira i u PVT)</button></div>`
  );

  // Slike putem direktnog linka (.jpg, .jpeg, .png, .gif, .webp)
  const imgRegex = /(https?:\/\/[^\s<]+\.(?:jpg|jpeg|png|gif|webp)(?:\?[^\s<]*)?)/gi;
  safe = safe.replace(imgRegex, (url) => {
    if (url.includes('youtube.com') || url.includes('youtu.be')) return url;
    return `<div class="img-box"><a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="Slika" loading="lazy" /></a></div>`;
  });

  // Isticanje @spominjanja
  safe = safe.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention">$2</span>');

  return safe;
}

function broadcastUsers() {
  const list = Object.values(users).map(u => ({
    id: u.id,
    name: u.name,
    isAdmin: u.isAdmin,
    isMuted: Boolean(muted[u.name.toLowerCase()] && muted[u.name.toLowerCase()] > Date.now())
  }));
  io.emit('userList', list);
}

io.on('connection', socket => {
  socket.on('join', (data, cb) => {
    const reply = res => { if (typeof cb === 'function') cb(res); };
    const mode = data?.mode || 'guest';
    const rawName = (data?.name || '').trim();
    const pass = (data?.pass || '').trim();
    const token = data?.token || socket.id;

    if (!rawName || rawName.length > 20) return reply({ ok: false, err: 'Nadimak mora imati 1–20 znakova.' });
    const key = rawName.toLowerCase();

    if (banned.has(key)) return reply({ ok: false, err: 'Ovaj nadimak je banovan.' });
    if (kicked[key] && Date.now() < kicked[key]) return reply({ ok: false, err: 'Privremeno si izbačen (kick). Pokušaj kasnije.' });

    let isAdmin = false;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return reply({ ok: false, err: 'Pogrešna admin lozinka!' });
      isAdmin = true;
    } else if (mode === 'register') {
      if (pass.length < 3) return reply({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      if (registered[key]) return reply({ ok: false, err: 'Nadimak je već registriran.' });
      registered[key] = { name: rawName, pass };
    } else if (mode === 'login') {
      if (!registered[key] || registered[key].pass !== pass) return reply({ ok: false, err: 'Pogrešan nadimak ili lozinka.' });
    } else {
      if (registered[key]) return reply({ ok: false, err: 'Nadimak je registriran. Odaberi Prijava.' });
    }

    for (const [oldId, u] of Object.entries(users)) {
      if (u.name.toLowerCase() === key) {
        if (graceTimers[u.token]) { clearTimeout(graceTimers[u.token]); delete graceTimers[u.token]; }
        if (oldId !== socket.id) {
          io.to(oldId).emit('forceLogout', 'Prijavljeni ste s drugog uređaja/prozora.');
          delete users[oldId];
        }
      }
    }

    users[socket.id] = { id: socket.id, name: rawName, isAdmin, token };
    reply({ ok: true, user: users[socket.id] });
    io.emit('sys', `${isAdmin ? '👑 ' : ''}${esc(rawName)} je ušao/la u sobu.`);
    broadcastUsers();
  });

  socket.on('resume', (data, cb) => {
    const reply = res => { if (typeof cb === 'function') cb(res); };
    const token = data?.token;
    const rawName = (data?.name || '').trim();
    if (!token || !rawName) return reply({ ok: false });

    if (graceTimers[token]) {
      clearTimeout(graceTimers[token]);
      delete graceTimers[token];
    }

    const oldEntry = Object.entries(users).find(([, u]) => u.token === token || u.name.toLowerCase() === rawName.toLowerCase());
    if (oldEntry) {
      const [oldId, oldUser] = oldEntry;
      delete users[oldId];
      users[socket.id] = { ...oldUser, id: socket.id, token };
      broadcastUsers();
      return reply({ ok: true, user: users[socket.id] });
    }
    reply({ ok: false });
  });

  socket.on('pubMsg', (text, cb) => {
    const u = users[socket.id];
    if (!u || !text || !text.trim()) return;
    const key = u.name.toLowerCase();
    if (muted[key] && Date.now() < muted[key]) {
      socket.emit('sys', '🔇 Utišani ste (Mute) i trenutno ne možete pisati u sobi.');
      return;
    }
    const clean = text.trim();
    io.emit('pubMsg', {
      from: u.name,
      isAdmin: u.isAdmin,
      raw: clean,
      html: formatMsg(clean),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    });
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('pvtMsg', (data, cb) => {
    const u = users[socket.id];
    if (!u || !data?.text?.trim()) return;
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
    if (!target) {
      if (typeof cb === 'function') cb({ ok: false, err: 'Korisnik nije online.' });
      return;
    }
    const clean = data.text.trim();
    const payload = {
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin,
      toId: target.id, toName: target.name,
      html: formatMsg(clean),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('pvtTyping', data => {
    const u = users[socket.id];
    if (!u || !data?.toName) return;
    const target = Object.values(users).find(x => x.name.toLowerCase() === data.toName.toLowerCase());
    if (target && target.id !== socket.id) {
      io.to(target.id).emit('pvtTyping', { fromName: u.name, isTyping: Boolean(data.isTyping) });
    }
  });

  socket.on('clearMain', () => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
    io.emit('mainCleared', `🧹 Admin 👑 ${esc(u.name)} je očistio/la glavnu sobu.`);
  });

  socket.on('adminAction', data => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
    const targetName = (data?.name || '').trim();
    const key = targetName.toLowerCase();

    if (data.type === 'mute') {
      muted[key] = Date.now() + 10 * 60 * 1000;
      io.emit('sys', `🔇 Admin 👑 ${esc(u.name)} je utišao/la korisnika ${esc(targetName)} na 10 min.`);
      broadcastUsers();
    } else if (data.type === 'unmute') {
      delete muted[key];
      io.emit('sys', `🔊 Admin 👑 ${esc(u.name)} je uklonio/la utišavanje za ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'kick') {
      kicked[key] = Date.now() + 5 * 60 * 1000;
      const t = Object.values(users).find(x => x.name.toLowerCase() === key);
      if (t) { io.to(t.id).emit('forceLogout', 'Izbačeni ste (Kick na 5 min).'); delete users[t.id]; }
      io.emit('sys', `Admin 👑 ${esc(u.name)} je izbacio/la (kick) korisnika ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'unkick') {
      delete kicked[key];
    } else if (data.type === 'ban') {
      banned.add(key);
      const t = Object.values(users).find(x => x.name.toLowerCase() === key);
      if (t) { io.to(t.id).emit('forceLogout', 'Banovani ste sa chata.'); delete users[t.id]; }
      io.emit('sys', `Admin 👑 ${esc(u.name)} je banovao/la korisnika ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'unban') {
      banned.delete(key);
    } else if (data.type === 'delReg') {
      delete registered[key];
    }

    sendAdminData(socket);
  });

  socket.on('getAdminData', () => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
    sendAdminData(socket);
  });

  function sendAdminData(sock) {
    sock.emit('adminData', {
      banned: Array.from(banned),
      kicked: Object.keys(kicked).filter(k => kicked[k] > Date.now()),
      muted: Object.keys(muted).filter(k => muted[k] > Date.now()),
      registered: Object.values(registered).map(r => r.name)
    });
  }

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;
    const token = u.token;
    graceTimers[token] = setTimeout(() => {
      const current = Object.values(users).find(x => x.token === token);
      if (current) {
        delete users[current.id];
        io.emit('sys', `${current.isAdmin ? '👑 ' : ''}${esc(current.name)} je napustio/la sobu.`);
        broadcastUsers();
      }
      delete graceTimers[token];
    }, 45000);
  });
});

server.listen(PORT, () => console.log(`Balkanci Chat v5.3 radi na portu ${PORT}`));
