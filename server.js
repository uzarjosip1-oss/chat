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
  maxHttpBufferSize: 1e6,
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 10000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'Carter15';
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GIST_ID = process.env.GIST_ID || '';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';

const PALETTE = [
  '#ff3b30', '#2ecc71', '#3498db', '#f1c40f', '#ff8c00', '#9b59b6',
  '#ff4da6', '#00d2d3', '#ffffff', '#27ae60', '#f38ba8', '#89b4fa',
  '#f9e2af', '#a6e3a1', '#fab387', '#cba6f7', '#94e2d5', '#bac2de'
];

const DEFAULT_COLOR = '#89b4fa';
const DEFAULT_ADMIN_COLOR = '#f9e2af';

function sanitizeColor(c, isAdmin = false) {
  if (typeof c === 'string') {
    const low = c.trim().toLowerCase();
    if (PALETTE.includes(low)) return low;
  }
  return isAdmin ? DEFAULT_ADMIN_COLOR : DEFAULT_COLOR;
}

app.get('/ping', (req, res) => res.send('OK'));
app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'index.html'));
});

const users = {};
let registered = {}; // key -> { name, pass, color }
let banned = new Set();
const kicked = {};
const muted = {};
const graceTimers = {};

function loadLocalData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (raw.registered) registered = raw.registered;
      if (Array.isArray(raw.banned)) banned = new Set(raw.banned);
    }
  } catch (e) {
    console.error('Greška pri učitavanju chat-data.json:', e.message);
  }
}

async function loadGistData() {
  if (!GIST_ID || !GITHUB_TOKEN) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json'
      }
    });
    if (!res.ok) return;
    const json = await res.json();
    const content = json?.files?.['chat-data.json']?.content;
    if (content) {
      const raw = JSON.parse(content);
      if (raw.registered) registered = raw.registered;
      if (Array.isArray(raw.banned)) banned = new Set(raw.banned);
      fs.writeFileSync(DATA_FILE, JSON.stringify({ registered, banned: Array.from(banned) }, null, 2));
      console.log('Podaci učitani iz GitHub Gista.');
    }
  } catch (e) {
    console.error('Gist load greška:', e.message);
  }
}

let saveTimer = null;
function saveData() {
  const payload = JSON.stringify({ registered, banned: Array.from(banned) }, null, 2);
  try {
    fs.writeFileSync(DATA_FILE, payload);
  } catch (_) {}

  if (!GIST_ID || !GITHUB_TOKEN) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${GITHUB_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          files: { 'chat-data.json': { content: payload } }
        })
      });
    } catch (e) {
      console.error('Gist save greška:', e.message);
    }
  }, 1500);
}

loadLocalData();
loadGistData();

const esc = s => String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

function formatMsg(text) {
  let safe = esc(text);

  // YouTube
  const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g;
  safe = safe.replace(ytRegex, (_, id) =>
    `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${id}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe></div><button class="yt-pin" onclick="pinVideo('${id}')">📌 Mini-player (svira i u PVT)</button></div>`
  );

  // Direktne slike preko linka
  const imgRegex = /(https?:\/\/[^\s<]+?\.(?:jpg|jpeg|png|gif|webp)(?:\?[^\s<]*)?)/gi;
  safe = safe.replace(imgRegex, (_, url) =>
    `<div class="img-wrap"><img src="${url}" class="chat-img" onclick="openLightbox(this.src)" loading="lazy" /></div>`
  );

  // Obični web linkovi (otvaraju se u novom tabu)
  safe = safe.replace(/(^|[\s(>])((?:https?:\/\/|www\.)[^\s<)"']+)/gi, (full, prefix, url) => {
    const href = url.startsWith('http') ? url : 'https://' + url;
    return `${prefix}<a href="${href}" target="_blank" rel="noopener noreferrer" class="chat-link">${url}</a>`;
  });

  // @spominjanje
  safe = safe.replace(/(^|\s)@([a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention">@$2</span>');
  return safe;
}

function broadcastUsers() {
  const list = Object.values(users).map(u => ({
    id: u.id,
    name: u.name,
    isAdmin: u.isAdmin,
    color: u.color,
    isMuted: !!(muted[u.name.toLowerCase()] && muted[u.name.toLowerCase()] > Date.now())
  }));
  io.emit('userList', list);
}

io.on('connection', socket => {
  function handleJoin(data, cb) {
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
    let chosenColor = sanitizeColor(data?.color, mode === 'admin');

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return reply({ ok: false, err: 'Pogrešna admin lozinka!' });
      isAdmin = true;
      chosenColor = sanitizeColor(data?.color, true);
    } else if (mode === 'register') {
      if (pass.length < 3) return reply({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      if (registered[key]) return reply({ ok: false, err: 'Nadimak je već registriran.' });
      registered[key] = { name: rawName, pass, color: chosenColor };
      saveData();
    } else if (mode === 'login') {
      if (!registered[key] || registered[key].pass !== pass) return reply({ ok: false, err: 'Pogrešan nadimak ili lozinka.' });
      if (data?.color) {
        registered[key].color = chosenColor;
        saveData();
      } else if (registered[key].color) {
        chosenColor = sanitizeColor(registered[key].color, false);
      }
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

    users[socket.id] = { id: socket.id, name: rawName, isAdmin, color: chosenColor, token };
    reply({ ok: true, user: users[socket.id] });
    io.emit('sys', `${isAdmin ? '👑 ' : ''}${esc(rawName)} je ušao/la u sobu.`);
    broadcastUsers();
  }

  socket.on('join', handleJoin);
  socket.on('auth', handleJoin);

  socket.on('changeColor', (newColor, cb) => {
    const u = users[socket.id];
    if (!u) return;
    const valid = sanitizeColor(newColor, u.isAdmin);
    u.color = valid;
    const key = u.name.toLowerCase();
    if (registered[key]) {
      registered[key].color = valid;
      saveData();
    }
    broadcastUsers();
    if (typeof cb === 'function') cb({ ok: true, color: valid });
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
      return reply({ ok: true, user: users[socket.id] });
    }
    reply({ ok: false });
  });

  socket.on('pubMsg', (text, cb) => {
    const u = users[socket.id];
    if (!u || !text || !text.trim()) return;
    const key = u.name.toLowerCase();
    if (muted[key] && muted[key] > Date.now()) {
      socket.emit('sys', '🔇 Utišani ste (Mute) i trenutno ne možete pisati.');
      return;
    }
    const clean = text.trim();
    const mentions = (clean.match(/@([a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g) || []).map(m => m.slice(1).toLowerCase());
    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const hasLinkImg = /https?:\/\/[^\s<]+?\.(?:jpg|jpeg|png|gif|webp)/i.test(clean);
    io.emit('pubMsg', {
      msgId,
      from: u.name,
      isAdmin: u.isAdmin,
      color: u.color,
      html: formatMsg(clean),
      hasImage: hasLinkImg,
      mentions,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    });
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('pubImg', data => {
    const u = users[socket.id];
    if (!u || !data?.img || typeof data.img !== 'string' || !data.img.startsWith('data:image/')) return;
    if (data.img.length > 450000) return;
    const key = u.name.toLowerCase();
    if (muted[key] && muted[key] > Date.now()) {
      socket.emit('sys', '🔇 Utišani ste (Mute) i trenutno ne možete slati slike.');
      return;
    }
    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    io.emit('pubMsg', {
      msgId,
      from: u.name,
      isAdmin: u.isAdmin,
      color: u.color,
      html: `<div class="img-wrap"><img src="${data.img}" class="chat-img" onclick="openLightbox(this.src)" /></div>`,
      hasImage: true,
      mentions: [],
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    });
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
    const msgId = 'pm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const hasLinkImg = /https?:\/\/[^\s<]+?\.(?:jpg|jpeg|png|gif|webp)/i.test(clean);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color,
      toId: target.id, toName: target.name,
      html: formatMsg(clean),
      hasImage: hasLinkImg,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('pvtImg', data => {
    const u = users[socket.id];
    if (!u || !data?.img || !data.img.startsWith('data:image/') || data.img.length > 450000) return;
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
    if (!target) return;
    const msgId = 'pmi_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color,
      toId: target.id, toName: target.name,
      html: `<div class="img-wrap"><img src="${data.img}" class="chat-img" onclick="openLightbox(this.src)" /></div>`,
      hasImage: true,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
  });

  socket.on('deleteImg', data => {
    const u = users[socket.id];
    if (!u || !data?.msgId) return;
    io.emit('imgDeleted', { msgId: data.msgId, by: u.name });
  });

  socket.on('deleteMsg', data => {
    const u = users[socket.id];
    if (!u || !u.isAdmin || !data?.msgId) return;
    io.emit('msgDeleted', { msgId: data.msgId });
  });

  socket.on('typingPvt', data => {
    const u = users[socket.id];
    if (!u || !data?.toName) return;
    const target = Object.values(users).find(x => x.name.toLowerCase() === data.toName.toLowerCase());
    if (target && target.id !== socket.id) {
      io.to(target.id).emit('typingPvt', { fromName: u.name });
    }
  });

  socket.on('adminAction', data => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
    if (data.type === 'clearRoom') {
      io.emit('roomCleared', u.name);
      return;
    }
    const targetName = (data?.name || '').trim();
    const key = targetName.toLowerCase();

    if (data.type === 'mute') {
      muted[key] = Date.now() + 10 * 60 * 1000;
      io.emit('sys', `🔇 Admin je utišao/la korisnika ${esc(targetName)} na 10 min.`);
      broadcastUsers();
    } else if (data.type === 'unmute') {
      delete muted[key];
      io.emit('sys', `🔊 Admin je uklonio/la utišavanje za ${esc(targetName)}.`);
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
        delete users[current.id];
        io.emit('sys', `${esc(current.name)} je napustio/la sobu.`);
        broadcastUsers();
      }
      delete graceTimers[token];
    }, 45000);
  });
});

server.listen(PORT, () => console.log(`Balkanci Chat v6.0 radi na portu ${PORT}`));
