const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 25000,
  pingTimeout: 60000,
  maxHttpBufferSize: 1e6,
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 10000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'Carter15';

app.get('/ping', (req, res) => res.send('OK'));

app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'index.html'));
});

const users = {};
const registered = {};
const banned = new Set();
const kicked = {};
const muted = {};
const graceTimers = {};

const esc = s => String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

function formatMsg(text, msgId) {
  let safe = esc(text);
  const placeholders = [];
  const hold = html => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `\x00PH${idx}\x00`;
  };

  // 1. YouTube poveznice
  const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g;
  safe = safe.replace(ytRegex, (_, id) =>
    hold(`<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${id}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe></div><button class="yt-pin" onclick="pinVideo('${id}')">📌 Mini-player (svira i u PVT)</button></div>`)
  );

  // 2. Direktne slike preko linka
  const imgRegex = /(https?:\/\/[^\s<]+?\.(?:jpg|jpeg|png|gif|webp)(?:\?[^\s<]*)?)/gi;
  safe = safe.replace(imgRegex, (_, url) =>
    hold(`<div class="img-wrap" data-msgid="${msgId}"><img src="${url}" class="chat-img" onclick="openLightbox(this.src)" loading="lazy" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`)
  );

  // 3. Ostale web poveznice -> klikabilne u novom tabu
  const urlRegex = /((?:https?:\/\/|www\.)[^\s<\x00]+)/gi;
  safe = safe.replace(urlRegex, rawUrl => {
    let cleanUrl = rawUrl;
    let suffix = '';
    while (/[.,!?;:)]$/.test(cleanUrl)) {
      suffix = cleanUrl.slice(-1) + suffix;
      cleanUrl = cleanUrl.slice(0, -1);
    }
    const href = /^https?:\/\//i.test(cleanUrl) ? cleanUrl : 'https://' + cleanUrl;
    return hold(`<a href="${href}" target="_blank" rel="noopener noreferrer" class="chat-link">${cleanUrl}</a>`) + suffix;
  });

  // 4. @spominjanje korisnika
  safe = safe.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');

  // Vraćanje HTML blokova
  safe = safe.replace(/\x00PH(\d+)\x00/g, (_, idx) => placeholders[Number(idx)] || '');
  return safe;
}

function broadcastUsers() {
  const list = Object.values(users).map(u => ({
    id: u.id,
    name: u.name,
    isAdmin: u.isAdmin,
    isMuted: Boolean(muted[u.name.toLowerCase()] && Date.now() < muted[u.name.toLowerCase()])
  }));
  io.emit('userList', list);
}

io.on('connection', socket => {
  const handleJoin = (data, cb) => {
    const reply = res => { if (typeof cb === 'function') cb(res); };
    const mode = data?.mode || 'guest';
    const rawName = (data?.name || '').trim();
    const pass = (data?.pass || '').trim();
    const token = data?.token || socket.id;

    if (!rawName || rawName.length > 20) return reply({ ok: false, err: 'Nadimak mora imati 1–20 znakova.' });
    const key = rawName.toLowerCase();

    if (banned.has(key)) return reply({ ok: false, err: 'Ovaj nadimak je banovan.' });
    if (kicked[key] && Date.now() < kicked[key]) return reply({ ok: false, err: 'Privremeno si izbačen (kick).' });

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
  };

  socket.on('join', handleJoin);
  socket.on('auth', handleJoin);

  socket.on('resume', (data, cb) => {
    const reply = res => { if (typeof cb === 'function') cb(res); };
    const token = data?.token;
    const rawName = (data?.name || '').trim();
    if (!token || !rawName) return reply({ ok: false });

    if (graceTimers[token]) { clearTimeout(graceTimers[token]); delete graceTimers[token]; }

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

  socket.on('pubMsg', text => {
    const u = users[socket.id];
    if (!u || !text || !text.trim()) return;
    const key = u.name.toLowerCase();
    if (muted[key] && Date.now() < muted[key]) return socket.emit('sys', '🔇 Trenutno ste utišani (Mute).');

    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    io.emit('pubMsg', {
      msgId,
      from: u.name,
      isAdmin: u.isAdmin,
      html: formatMsg(text.trim(), msgId),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    });
  });

  socket.on('pvtMsg', data => {
    const u = users[socket.id];
    if (!u || !data?.text?.trim()) return;
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
    if (!target) return;

    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin,
      toId: target.id, toName: target.name,
      html: formatMsg(data.text.trim(), msgId),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
  });

  socket.on('sendImg', data => {
    const u = users[socket.id];
    if (!u || !data?.dataUrl || !data.dataUrl.startsWith('data:image/')) return;
    if (data.dataUrl.length > 450000) return socket.emit('sys', '⚠️ Slika je prevelika.');

    const key = u.name.toLowerCase();
    if (data.room === 'main' && muted[key] && Date.now() < muted[key]) {
      return socket.emit('sys', '🔇 Trenutno ste utišani (Mute).');
    }

    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img src="${data.dataUrl}" class="chat-img" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const time = new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });

    if (data.room === 'main') {
      io.emit('pubMsg', { msgId, from: u.name, isAdmin: u.isAdmin, html, time });
    } else {
      const target = Object.values(users).find(x => x.name.toLowerCase() === (data.toName || '').toLowerCase());
      if (!target) return;
      const payload = { msgId, fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, toId: target.id, toName: target.name, html, time };
      socket.emit('pvtMsg', payload);
      if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
    }
  });

  socket.on('deleteImg', data => {
    const u = users[socket.id];
    if (!u || !data?.msgId) return;
    if (data.room === 'main') {
      io.emit('imgDeleted', { msgId: data.msgId });
    } else {
      socket.emit('imgDeleted', { msgId: data.msgId });
      const target = Object.values(users).find(x => x.name.toLowerCase() === (data.toName || '').toLowerCase());
      if (target && target.id !== socket.id) io.to(target.id).emit('imgDeleted', { msgId: data.msgId });
    }
  });

  socket.on('deleteMsg', data => {
    const u = users[socket.id];
    if (!u || !u.isAdmin || !data?.msgId) return;
    io.emit('msgDeleted', { msgId: data.msgId });
  });

  socket.on('typing', data => {
    const u = users[socket.id];
    if (!u || !data?.toName) return;
    const target = Object.values(users).find(x => x.name.toLowerCase() === data.toName.toLowerCase());
    if (target) io.to(target.id).emit('typing', { fromName: u.name });
  });

  socket.on('clearMain', () => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
    io.emit('clearMain', u.name);
  });

  socket.on('adminAction', data => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
    const targetName = (data?.name || '').trim();
    const key = targetName.toLowerCase();

    if (data.type === 'mute') {
      muted[key] = Date.now() + 10 * 60 * 1000;
      io.emit('sys', `🔇 Admin ${esc(u.name)} je utišao/la korisnika ${esc(targetName)} na 10 min.`);
      broadcastUsers();
    } else if (data.type === 'unmute') {
      delete muted[key];
      io.emit('sys', `🔊 Admin ${esc(u.name)} je uklonio/la utišavanje za ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'kick') {
      kicked[key] = Date.now() + 5 * 60 * 1000;
      const t = Object.values(users).find(x => x.name.toLowerCase() === key);
      if (t) { io.to(t.id).emit('forceLogout', 'Izbačeni ste (Kick na 5 min).'); delete users[t.id]; }
      io.emit('sys', `Admin je izbacio (kick) korisnika ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'unkick') {
      delete kicked[key];
    } else if (data.type === 'ban') {
      banned.add(key);
      const t = Object.values(users).find(x => x.name.toLowerCase() === key);
      if (t) { io.to(t.id).emit('forceLogout', 'Banovani ste sa chata.'); delete users[t.id]; }
      io.emit('sys', `Admin je banovao korisnika ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'unban') {
      banned.delete(key);
    } else if (data.type === 'delReg') {
      delete registered[key];
    }

    socket.emit('adminData', {
      banned: Array.from(banned),
      kicked: Object.keys(kicked).filter(k => kicked[k] > Date.now()),
      muted: Object.keys(muted).filter(k => muted[k] > Date.now()),
      registered: Object.values(registered).map(r => r.name)
    });
  });

  socket.on('getAdminData', () => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
    socket.emit('adminData', {
      banned: Array.from(banned),
      kicked: Object.keys(kicked).filter(k => kicked[k] > Date.now()),
      muted: Object.keys(muted).filter(k => muted[k] > Date.now()),
      registered: Object.values(registered).map(r => r.name)
    });
  });

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;
    const token = u.token;
    graceTimers[token] = setTimeout(() => {
      const current = Object.values(users).find(x => x.token === token);
      if (current) {
        delete users[current.id];
        io.emit('sys', `${esc(current.name)} je napustio/la sobu.`);
        broadcastUsers();
      }
      delete graceTimers[token];
    }, 45000);
  });
});

server.listen(PORT, () => console.log(`Balkanci Chat v5.8 radi na portu ${PORT}`));
