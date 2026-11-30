const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 25000,
  pingTimeout: 60000,
  maxHttpBufferSize: 5e6,
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 10000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'Carter15';
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GIST_ID = process.env.GIST_ID || '';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';

app.get('/ping', (req, res) => res.send('OK'));

app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/style.css', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'style.css'));
});

app.get('/app.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'app.js'));
});

const users = {};
let registered = {};
let banned = new Set();
let savedColors = {};
const kicked = {};
const muted = {};
const graceTimers = {};

const MAX_HISTORY = 100;
let mainHistory = [];
const pvtHistory = {};

function pvtKey(a, b) {
  return [String(a || '').toLowerCase(), String(b || '').toLowerCase()].sort().join('__');
}

function purgeGuestPvt(guestName) {
  const g = String(guestName || '').toLowerCase();
  if (!g) return;
  for (const key of Object.keys(pvtHistory)) {
    const parts = key.split('__');
    if (parts.includes(g)) {
      delete pvtHistory[key];
    }
  }
}

async function loadData() {
  try {
    if (GIST_ID && GITHUB_TOKEN) {
      const r = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        headers: { 'Authorization': `token ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.v3+json' }
      });
      if (r.ok) {
        const j = await r.json();
        const raw = j.files?.['chat-data.json']?.content;
        if (raw) {
          const parsed = JSON.parse(raw);
          registered = parsed.registered || {};
          banned = new Set(parsed.banned || []);
          savedColors = parsed.savedColors || {};
          return;
        }
      }
    }
  } catch (_) {}

  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      registered = parsed.registered || {};
      banned = new Set(parsed.banned || []);
      savedColors = parsed.savedColors || {};
    }
  } catch (_) {}
}

let saveTimer = null;
function saveData() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const payload = JSON.stringify({
      registered,
      banned: Array.from(banned),
      savedColors
    }, null, 2);

    try { fs.writeFileSync(DATA_FILE, payload, 'utf8'); } catch (_) {}

    if (GIST_ID && GITHUB_TOKEN) {
      try {
        await fetch(`https://api.github.com/gists/${GIST_ID}`, {
          method: 'PATCH',
          headers: {
            'Authorization': `token ${GITHUB_TOKEN}`,
            'Accept': 'application/vnd.github.v3+json',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ files: { 'chat-data.json': { content: payload } } })
        });
      } catch (_) {}
    }
  }, 500);
}

loadData();

const esc = s => String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

function formatMsg(text, msgId) {
  const placeholders = [];
  const hold = html => {
    const idx = placeholders.push(html) - 1;
    return `%%PH_${idx}%%`;
  };

  let raw = String(text || '');

  const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?[^\s]*v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s]*)/gi;
  raw = raw.replace(ytRegex, (_, id) => hold(
    `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${id}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe></div><button class="yt-pin" onclick="pinVideo('${id}')">📌 Mini-player (svira i u PVT)</button></div>`
  ));

  const imgRegex = /(https?:\/\/[^\s]+\.(?:jpg|jpeg|png|gif|webp)(?:\?[^\s]*)?)/gi;
  raw = raw.replace(imgRegex, url => {
    const safeUrl = esc(url);
    return hold(`<div class="img-wrap" data-msgid="${msgId}"><img src="${safeUrl}" class="chat-img" onclick="openLightbox(this.src)" loading="lazy" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`);
  });

  const urlRegex = /((?:https?:\/\/|www\.)[^\s<]+)/gi;
  raw = raw.replace(urlRegex, url => {
    const href = url.startsWith('http') ? url : 'https://' + url;
    return hold(`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" class="chat-link">${esc(url)}</a>`);
  });

  let safe = esc(raw);
  safe = safe.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');
  safe = safe.replace(/%%PH_(\d+)%%/g, (_, i) => placeholders[Number(i)] || '');
  return safe;
}

function broadcastUsers() {
  const list = Object.values(users).map(u => ({
    id: u.id,
    name: u.name,
    isAdmin: u.isAdmin,
    isGuest: u.isGuest,
    color: u.color,
    statusState: u.statusState || 'online',
    statusText: u.statusText || '',
    isMuted: Boolean(muted[u.name.toLowerCase()] && Date.now() < muted[u.name.toLowerCase()])
  }));
  io.emit('userList', list);
}

io.on('connection', socket => {
  socket.on('join', (data, cb) => {
    const reply = res => { if (typeof cb === 'function') cb(res); };
    const mode = data?.mode || 'guest';
    const rawName = (data?.name || '').trim();
    const pass = (data?.pass || '').trim();
    const pickedColor = (data?.color || '').trim();
    const token = data?.token || socket.id;

    if (!rawName || rawName.length > 20) return reply({ ok: false, err: 'Nadimak mora imati 1–20 znakova.' });
    const key = rawName.toLowerCase();

    if (banned.has(key)) return reply({ ok: false, err: 'Ovaj nadimak je banovan.' });
    if (kicked[key] && Date.now() < kicked[key]) return reply({ ok: false, err: 'Privremeno si izbačen (kick).' });

    let isAdmin = false;
    let isGuest = false;
    let color = pickedColor || savedColors[key] || '#3498db';

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return reply({ ok: false, err: 'Pogrešna admin lozinka!' });
      isAdmin = true;
      color = pickedColor || savedColors[key] || '#f1c40f';
      savedColors[key] = color;
      saveData();
    } else if (mode === 'register') {
      if (pass.length < 3) return reply({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      if (registered[key]) return reply({ ok: false, err: 'Nadimak je već registriran.' });
      registered[key] = { name: rawName, pass, color };
      savedColors[key] = color;
      saveData();
    } else if (mode === 'login') {
      if (!registered[key] || registered[key].pass !== pass) return reply({ ok: false, err: 'Pogrešan nadimak ili lozinka.' });
      color = pickedColor || registered[key].color || savedColors[key] || '#3498db';
      registered[key].color = color;
      savedColors[key] = color;
      saveData();
    } else {
      if (registered[key]) return reply({ ok: false, err: 'Nadimak je registriran. Odaberi Prijava.' });
      isGuest = true;
      purgeGuestPvt(rawName);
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

    users[socket.id] = { id: socket.id, name: rawName, isAdmin, isGuest, color, statusState: 'online', statusText: '', token };
    reply({ ok: true, user: users[socket.id], mainHistory });
    io.emit('sys', `${isAdmin ? '👑 ' : ''}${esc(rawName)} je ušao/la u sobu.`);
    broadcastUsers();
  });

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
      return reply({ ok: true, user: users[socket.id], mainHistory });
    }
    reply({ ok: false });
  });

  socket.on('explicitLogout', () => {
    const u = users[socket.id];
    if (!u) return;
    if (graceTimers[u.token]) { clearTimeout(graceTimers[u.token]); delete graceTimers[u.token]; }
    if (u.isGuest) purgeGuestPvt(u.name);
    delete users[socket.id];
    io.emit('sys', `${esc(u.name)} je napustio/la sobu.`);
    broadcastUsers();
  });

  socket.on('getPvtHistory', (data, cb) => {
    const u = users[socket.id];
    const partner = (data?.partnerName || '').trim();
    if (!u || !partner) return typeof cb === 'function' && cb({ history: [] });
    const key = pvtKey(u.name, partner);
    if (typeof cb === 'function') cb({ history: pvtHistory[key] || [] });
  });

  socket.on('updateStatus', data => {
    const u = users[socket.id];
    if (!u) return;
    const allowed = ['online', 'busy', 'away'];
    u.statusState = allowed.includes(data?.state) ? data.state : 'online';
    u.statusText = String(data?.text || '').trim().slice(0, 60);
    broadcastUsers();
  });

  socket.on('changeColor', newColor => {
    const u = users[socket.id];
    if (!u || typeof newColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(newColor)) return;
    u.color = newColor;
    const key = u.name.toLowerCase();
    if (!u.isGuest) {
      savedColors[key] = newColor;
      if (registered[key]) registered[key].color = newColor;
      saveData();
    }
    broadcastUsers();
  });

  socket.on('pubMsg', text => {
    const u = users[socket.id];
    if (!u || !text || !text.trim()) return;
    const key = u.name.toLowerCase();
    if (muted[key] && Date.now() < muted[key]) return socket.emit('sys', '🔇 Trenutno ste utišani (Mute).');

    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const msgObj = {
      msgId,
      from: u.name,
      isAdmin: u.isAdmin,
      color: u.color,
      html: formatMsg(text.trim(), msgId),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    mainHistory.push(msgObj);
    if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtMsg', data => {
    const u = users[socket.id];
    if (!u || !data?.text?.trim()) return;
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
    if (!target) return;

    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color,
      toId: target.id, toName: target.name,
      html: formatMsg(data.text.trim(), msgId),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    const pk = pvtKey(u.name, target.name);
    if (!pvtHistory[pk]) pvtHistory[pk] = [];
    pvtHistory[pk].push(payload);
    if (pvtHistory[pk].length > MAX_HISTORY) pvtHistory[pk].shift();

    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
  });

  function handleIncomingImage(data, roomType) {
    const u = users[socket.id];
    const rawImg = data?.img || data?.dataUrl;
    if (!u || typeof rawImg !== 'string' || !rawImg.startsWith('data:image/')) return;
    if (rawImg.length > 2500000) return socket.emit('sys', '⚠️ Slika je prevelika.');

    const key = u.name.toLowerCase();
    if (roomType === 'main' && muted[key] && Date.now() < muted[key]) {
      return socket.emit('sys', '🔇 Trenutno ste utišani (Mute).');
    }

    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img src="${rawImg}" class="chat-img" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const time = new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });

    if (roomType === 'main') {
      const msgObj = { msgId, from: u.name, isAdmin: u.isAdmin, color: u.color, html, time };
      mainHistory.push(msgObj);
      if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
      io.emit('pubMsg', msgObj);
    } else {
      const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
      if (!target) return;
      const payload = { msgId, fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color, toId: target.id, toName: target.name, html, time };
      const pk = pvtKey(u.name, target.name);
      if (!pvtHistory[pk]) pvtHistory[pk] = [];
      pvtHistory[pk].push(payload);
      if (pvtHistory[pk].length > MAX_HISTORY) pvtHistory[pk].shift();

      socket.emit('pvtMsg', payload);
      if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
    }
  }

  socket.on('pubImg', data => handleIncomingImage(data, 'main'));
  socket.on('pvtImg', data => handleIncomingImage(data, 'pvt'));
  socket.on('sendImg', data => handleIncomingImage(data, data?.room === 'pvt' ? 'pvt' : 'main'));

  socket.on('deleteImg', data => {
    const u = users[socket.id];
    if (!u || !data?.msgId) return;
    if (data.room === 'main') {
      mainHistory = mainHistory.map(m => m.msgId === data.msgId ? { ...m, html: '<div class="deleted-img-note">🗑️ Slika je obrisana.</div>' } : m);
      io.emit('imgDeleted', { msgId: data.msgId });
    } else {
      const pk = pvtKey(u.name, data.toName || '');
      if (pvtHistory[pk]) {
        pvtHistory[pk] = pvtHistory[pk].map(m => m.msgId === data.msgId ? { ...m, html: '<div class="deleted-img-note">🗑️ Slika je obrisana.</div>' } : m);
      }
      socket.emit('imgDeleted', { msgId: data.msgId });
      const target = Object.values(users).find(x => x.name.toLowerCase() === (data.toName || '').toLowerCase());
      if (target && target.id !== socket.id) io.to(target.id).emit('imgDeleted', { msgId: data.msgId });
    }
  });

  socket.on('deleteMsg', data => {
    const u = users[socket.id];
    if (!u || !u.isAdmin || !data?.msgId) return;
    mainHistory = mainHistory.filter(m => m.msgId !== data.msgId);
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
    mainHistory = [];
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
      saveData();
      const t = Object.values(users).find(x => x.name.toLowerCase() === key);
      if (t) { io.to(t.id).emit('forceLogout', 'Banovani ste sa chata.'); delete users[t.id]; }
      io.emit('sys', `Admin je banovao korisnika ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'unban') {
      banned.delete(key);
      saveData();
    } else if (data.type === 'delReg') {
      delete registered[key];
      saveData();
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
        if (current.isGuest) purgeGuestPvt(current.name);
        delete users[current.id];
        io.emit('sys', `${esc(current.name)} je napustio/la sobu.`);
        broadcastUsers();
      }
      delete graceTimers[token];
    }, 300000);
  });
});

server.listen(PORT, () => console.log(`Balkanci Chat v6.7 radi na portu ${PORT}`));
