const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 5e6,
  pingTimeout: 60000,
  pingInterval: 25000
});

const PORT = process.env.PORT || 3000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'Carter15';
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GIST_ID = process.env.GIST_ID || '';
const GIST_TOKEN = process.env.GIST_TOKEN || '';

// Stanje u memoriji
let registeredUsers = {}; // nameLower -> { name, pass, color }
let bannedNames = new Set();
let mutedNames = new Set();
let kickedNames = new Set();
let pinnedNotice = '';

let mainHistory = []; // max 100
let pvtHistory = {};  // pairKey -> Array (max 100)
const MAX_HISTORY = 100;

const onlineUsers = new Map(); // socket.id -> userObj
const pendingDisconnects = new Map(); // nameLower -> timeout
const floodMap = new Map(); // nameLower -> { lastText, lastMedia }

const COLORS = [
  '#ff3b30', '#2ecc71', '#3498db', '#f1c40f', '#ff8c00', '#9b59b6',
  '#ff4da6', '#00d2d3', '#ffffff', '#27ae60', '#f38ba8', '#89b4fa',
  '#f9e2af', '#a6e3a1', '#fab387', '#cba6f7', '#94e2d5', '#bac2de'
];

// Učitavanje trajnih podataka
function loadLocalData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      registeredUsers = raw.registeredUsers || {};
      bannedNames = new Set(raw.bannedNames || []);
      pinnedNotice = raw.pinnedNotice || '';
    }
  } catch (e) {
    console.error('Greška pri učitavanju chat-data.json:', e.message);
  }
}

async function loadGistData() {
  if (!GIST_ID || !GIST_TOKEN) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: { Authorization: `token ${GIST_TOKEN}`, 'User-Agent': 'balkanci-chat' }
    });
    if (res.ok) {
      const data = await res.json();
      const content = data.files?.['chat-data.json']?.content;
      if (content) {
        const parsed = JSON.parse(content);
        registeredUsers = parsed.registeredUsers || registeredUsers;
        bannedNames = new Set(parsed.bannedNames || Array.from(bannedNames));
        if (typeof parsed.pinnedNotice === 'string') pinnedNotice = parsed.pinnedNotice;
      }
    }
  } catch (e) {
    console.error('Gist load error:', e.message);
  }
}

async function savePersistentData() {
  const payload = {
    registeredUsers,
    bannedNames: Array.from(bannedNames),
    pinnedNotice
  };
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(payload, null, 2));
  } catch (e) {}

  if (GIST_ID && GIST_TOKEN) {
    try {
      await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          Authorization: `token ${GIST_TOKEN}`,
          'Content-Type': 'application/json',
          'User-Agent': 'balkanci-chat'
        },
        body: JSON.stringify({
          files: { 'chat-data.json': { content: JSON.stringify(payload, null, 2) } }
        })
      });
    } catch (e) {}
  }
}

loadLocalData();
loadGistData();

// Posluživanje datoteka bez keširanja
function sendNoCache(res, filePath, contentType) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  if (contentType) res.setHeader('Content-Type', contentType);
  res.sendFile(filePath);
}

app.get('/', (req, res) => sendNoCache(res, path.join(__dirname, 'index.html'), 'text/html; charset=utf-8'));
app.get('/index.html', (req, res) => sendNoCache(res, path.join(__dirname, 'index.html'), 'text/html; charset=utf-8'));
app.get('/style.css', (req, res) => sendNoCache(res, path.join(__dirname, 'style.css'), 'text/css; charset=utf-8'));
app.get('/app.js', (req, res) => sendNoCache(res, path.join(__dirname, 'app.js'), 'application/javascript; charset=utf-8'));
app.get('/ping', (req, res) => res.status(200).send('OK'));

// PWA Manifest i ikona
app.get('/manifest.json', (req, res) => {
  res.json({
    name: 'Balkanci Chat',
    short_name: 'Balkanci',
    start_url: '/',
    display: 'standalone',
    background_color: '#11111b',
    theme_color: '#181825',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }]
  });
});

app.get('/icon.svg', (req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
    <rect width="128" height="128" rx="28" fill="#181825"/>
    <path d="M28 36h72a12 12 0 0 1 12 12v36a12 12 0 0 1-12 12H54l-22 16v-16h-4a12 12 0 0 1-12-12V48a12 12 0 0 1 12-12z" fill="#89b4fa"/>
    <circle cx="48" cy="66" r="6" fill="#11111b"/>
    <circle cx="64" cy="66" r="6" fill="#11111b"/>
    <circle cx="80" cy="66" r="6" fill="#11111b"/>
  </svg>`);
});

// Pomoćne funkcije
function getTimeStr() {
  return new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zagreb' });
}

function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function extractYouTubeId(url) {
  const m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function formatMsg(rawText) {
  const clean = String(rawText || '').trim().slice(0, 1000);
  const urlRegex = /(https?:\/\/[^\s<]+)/gi;
  const parts = clean.split(urlRegex);
  let ytId = null;

  const htmlParts = parts.map(part => {
    if (/^https?:\/\//i.test(part)) {
      const id = extractYouTubeId(part);
      if (id && !ytId) ytId = id;
      const safeUrl = escHtml(part);
      return `<a class="chat-link" href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a>`;
    } else {
      let escaped = escHtml(part);
      escaped = escaped.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');
      return escaped;
    }
  });

  let html = htmlParts.join('');
  if (ytId) {
    html += `<div class="yt-box">
      <div class="yt-frame">
        <iframe src="https://www.youtube.com/embed/${ytId}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
      </div>
      <button class="yt-pin" onclick="pinVideo('${ytId}')">📌 Otvori u mini-playeru</button>
    </div>`;
  }
  return html;
}

function sanitizeReply(replyTo) {
  if (!replyTo || typeof replyTo !== 'object') return null;
  const from = String(replyTo.from || '').trim().slice(0, 25);
  const text = String(replyTo.text || '').trim().slice(0, 140);
  if (!from) return null;
  return { from, text: text || 'Poruka' };
}

function pairKey(a, b) {
  return [String(a || '').toLowerCase(), String(b || '').toLowerCase()].sort().join('__');
}

function purgeGuestPvt(guestName) {
  const lower = String(guestName || '').toLowerCase();
  if (!lower) return;
  for (const key of Object.keys(pvtHistory)) {
    const parts = key.split('__');
    if (parts.includes(lower)) {
      delete pvtHistory[key];
    }
  }
}

function checkFlood(user, isMedia = false) {
  if (user.isAdmin) return true;
  const key = user.name.toLowerCase();
  const now = Date.now();
  const rec = floodMap.get(key) || { lastText: 0, lastMedia: 0 };
  if (isMedia) {
    if (now - rec.lastMedia < 4000) return false;
    rec.lastMedia = now;
  } else {
    if (now - rec.lastText < 800) return false;
    rec.lastText = now;
  }
  floodMap.set(key, rec);
  return true;
}

function broadcastUserList() {
  const list = Array.from(onlineUsers.values()).map(u => ({
    id: u.id,
    name: u.name,
    color: u.color,
    isAdmin: u.isAdmin,
    isRegistered: u.isRegistered,
    isMuted: mutedNames.has(u.name.toLowerCase()),
    statusState: u.statusState || 'online',
    statusText: u.statusText || ''
  }));
  io.emit('userList', list);
}

io.on('connection', socket => {
  socket.on('join', (payload, cb) => {
    const mode = payload?.mode || 'guest';
    const rawName = String(payload?.name || '').trim();
    const pass = String(payload?.pass || '').trim();
    const token = String(payload?.token || '');
    let color = COLORS.includes(payload?.color) ? payload.color : '#3498db';

    if (!rawName || rawName.length > 20 || !/^[a-zA-Z0-9čćžšđČĆŽŠĐ _-]+$/.test(rawName)) {
      return cb?.({ ok: false, err: 'Nadimak mora imati 1–20 dozvoljenih znakova.' });
    }
    const lower = rawName.toLowerCase();

    if (bannedNames.has(lower)) {
      return cb?.({ ok: false, err: 'Ovaj nadimak je banovan.' });
    }
    if (kickedNames.has(lower)) {
      return cb?.({ ok: false, err: 'Privremeno si izbačen iz sobe.' });
    }

    let isAdmin = false;
    let isRegistered = false;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return cb?.({ ok: false, err: 'Pogrešna admin lozinka.' });
      isAdmin = true;
      color = registeredUsers[lower]?.color || payload?.color || '#f9e2af';
    } else if (mode === 'register') {
      if (lower === 'admin') return cb?.({ ok: false, err: 'Nadimak Admin je rezerviran.' });
      if (registeredUsers[lower]) return cb?.({ ok: false, err: 'Taj nadimak je već registriran.' });
      if (pass.length < 3) return cb?.({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      registeredUsers[lower] = { name: rawName, pass, color };
      isRegistered = true;
      savePersistentData();
    } else if (mode === 'login') {
      const reg = registeredUsers[lower];
      if (!reg) return cb?.({ ok: false, err: 'Nadimak nije registriran.' });
      if (reg.pass !== pass) return cb?.({ ok: false, err: 'Pogrešna lozinka.' });
      color = reg.color || color;
      isRegistered = true;
    } else {
      if (lower === 'admin' || registeredUsers[lower]) {
        return cb?.({ ok: false, err: 'Taj nadimak je registriran — odaberi Prijava.' });
      }
    }

    // Provjeri je li već online
    for (const [sid, u] of onlineUsers.entries()) {
      if (u.name.toLowerCase() === lower) {
        if (u.token === token) {
          onlineUsers.delete(sid);
        } else {
          return cb?.({ ok: false, err: 'Korisnik s tim nadimkom je već u sobi.' });
        }
      }
    }

    if (pendingDisconnects.has(lower)) {
      clearTimeout(pendingDisconnects.get(lower));
      pendingDisconnects.delete(lower);
    }

    const user = {
      id: socket.id,
      name: registeredUsers[lower]?.name || rawName,
      color,
      isAdmin,
      isRegistered,
      token,
      statusState: 'online',
      statusText: ''
    };
    onlineUsers.set(socket.id, user);

    cb?.({
      ok: true,
      user,
      mainHistory,
      pinnedNotice
    });

    io.emit('sys', `${isAdmin ? '👑 ' : ''}${user.name} je ušao/la u sobu.`);
    broadcastUserList();
  });

  socket.on('resume', (payload, cb) => {
    const token = String(payload?.token || '');
    const lower = String(payload?.name || '').trim().toLowerCase();
    if (!token || !lower) return cb?.({ ok: false });

    for (const [sid, u] of onlineUsers.entries()) {
      if (u.name.toLowerCase() === lower && u.token === token) {
        onlineUsers.delete(sid);
        u.id = socket.id;
        onlineUsers.set(socket.id, u);
        if (pendingDisconnects.has(lower)) {
          clearTimeout(pendingDisconnects.get(lower));
          pendingDisconnects.delete(lower);
        }
        broadcastUserList();
        return cb?.({ ok: true, user: u, mainHistory, pinnedNotice });
      }
    }
    cb?.({ ok: false });
  });

  socket.on('getPvtHistory', (payload, cb) => {
    const me = onlineUsers.get(socket.id);
    if (!me) return cb?.({ history: [] });
    const partner = String(payload?.partnerName || '').trim();
    if (!partner) return cb?.({ history: [] });
    const key = pairKey(me.name, partner);
    cb?.({ history: pvtHistory[key] || [] });
  });

  socket.on('pubMsg', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user) return;
    if (mutedNames.has(user.name.toLowerCase())) {
      return socket.emit('sys', '🔇 Utišan/a si i ne možeš slati poruke.');
    }
    if (!checkFlood(user, false)) return;

    const rawText = typeof payload === 'string' ? payload : payload?.text;
    const replyTo = typeof payload === 'object' ? sanitizeReply(payload?.replyTo) : null;
    const clean = String(rawText || '').trim().slice(0, 1000);
    if (!clean) return;

    const msgObj = {
      msgId: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      from: user.name,
      color: user.color,
      isAdmin: user.isAdmin,
      time: getTimeStr(),
      ts: Date.now(),
      rawText: clean,
      html: formatMsg(clean),
      replyTo,
      edited: false
    };

    mainHistory.push(msgObj);
    if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
    io.emit('pubMsg', msgObj);
  });

  socket.on('editMsg', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user) return;
    const msgId = String(payload?.msgId || '');
    const newText = String(payload?.text || '').trim().slice(0, 1000);
    if (!msgId || !newText) return;

    const item = mainHistory.find(m => m.msgId === msgId);
    if (!item) return;
    if (item.from.toLowerCase() !== user.name.toLowerCase() && !user.isAdmin) return;
    if (!user.isAdmin && Date.now() - item.ts > 60000) return;

    item.rawText = newText;
    item.html = formatMsg(newText);
    item.edited = true;
    io.emit('msgEdited', { msgId, html: item.html, rawText: newText });
  });

  socket.on('pvtMsg', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user) return;
    if (mutedNames.has(user.name.toLowerCase())) {
      return socket.emit('sys', '🔇 Utišan/a si i ne možeš slati poruke.');
    }
    if (!checkFlood(user, false)) return;

    const toName = String(payload?.toName || '').trim();
    const clean = String(payload?.text || '').trim().slice(0, 1000);
    const replyTo = sanitizeReply(payload?.replyTo);
    if (!toName || !clean) return;

    const msgObj = {
      msgId: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      fromName: user.name,
      fromColor: user.color,
      fromAdmin: user.isAdmin,
      toName,
      time: getTimeStr(),
      rawText: clean,
      html: formatMsg(clean),
      replyTo
    };

    const key = pairKey(user.name, toName);
    if (!pvtHistory[key]) pvtHistory[key] = [];
    pvtHistory[key].push(msgObj);
    if (pvtHistory[key].length > MAX_HISTORY) pvtHistory[key].shift();

    socket.emit('pvtMsg', msgObj);
    for (const [sid, u] of onlineUsers.entries()) {
      if (u.name.toLowerCase() === toName.toLowerCase() && sid !== socket.id) {
        io.to(sid).emit('pvtMsg', msgObj);
      }
    }
  });

  // Slike
  socket.on('pubImg', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user || mutedNames.has(user.name.toLowerCase())) return;
    if (!checkFlood(user, true)) return;
    const dataUrl = String(payload?.img || payload?.dataUrl || '');
    if (!dataUrl.startsWith('data:image/') || dataUrl.length > 1.5e6) return;

    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${dataUrl}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msgObj = { msgId, from: user.name, color: user.color, isAdmin: user.isAdmin, time: getTimeStr(), rawText: '📷 Slika', html, isMedia: true };

    mainHistory.push(msgObj);
    if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtImg', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user || mutedNames.has(user.name.toLowerCase())) return;
    if (!checkFlood(user, true)) return;
    const toName = String(payload?.toName || '').trim();
    const dataUrl = String(payload?.img || payload?.dataUrl || '');
    if (!toName || !dataUrl.startsWith('data:image/') || dataUrl.length > 1.5e6) return;

    const msgId = 'pimg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${dataUrl}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msgObj = { msgId, fromName: user.name, fromColor: user.color, fromAdmin: user.isAdmin, toName, time: getTimeStr(), rawText: '📷 Slika', html, isMedia: true };

    const key = pairKey(user.name, toName);
    if (!pvtHistory[key]) pvtHistory[key] = [];
    pvtHistory[key].push(msgObj);
    if (pvtHistory[key].length > MAX_HISTORY) pvtHistory[key].shift();

    socket.emit('pvtMsg', msgObj);
    for (const [sid, u] of onlineUsers.entries()) {
      if (u.name.toLowerCase() === toName.toLowerCase() && sid !== socket.id) {
        io.to(sid).emit('pvtMsg', msgObj);
      }
    }
  });

  // Glasovne poruke
  socket.on('pubVoice', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user || mutedNames.has(user.name.toLowerCase())) return;
    if (!checkFlood(user, true)) return;
    const audio = String(payload?.audio || '');
    if (!audio.startsWith('data:audio/') || audio.length > 1.2e6) return;

    const msgId = 'voc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msgObj = { msgId, from: user.name, color: user.color, isAdmin: user.isAdmin, time: getTimeStr(), rawText: '🎤 Glasovna poruka', html, isMedia: true };

    mainHistory.push(msgObj);
    if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtVoice', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user || mutedNames.has(user.name.toLowerCase())) return;
    if (!checkFlood(user, true)) return;
    const toName = String(payload?.toName || '').trim();
    const audio = String(payload?.audio || '');
    if (!toName || !audio.startsWith('data:audio/') || audio.length > 1.2e6) return;

    const msgId = 'pvoc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msgObj = { msgId, fromName: user.name, fromColor: user.color, fromAdmin: user.isAdmin, toName, time: getTimeStr(), rawText: '🎤 Glasovna poruka', html, isMedia: true };

    const key = pairKey(user.name, toName);
    if (!pvtHistory[key]) pvtHistory[key] = [];
    pvtHistory[key].push(msgObj);
    if (pvtHistory[key].length > MAX_HISTORY) pvtHistory[key].shift();

    socket.emit('pvtMsg', msgObj);
    for (const [sid, u] of onlineUsers.entries()) {
      if (u.name.toLowerCase() === toName.toLowerCase() && sid !== socket.id) {
        io.to(sid).emit('pvtMsg', msgObj);
      }
    }
  });

  socket.on('deleteImg', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user) return;
    const msgId = String(payload?.msgId || '');
    const m = mainHistory.find(x => x.msgId === msgId);
    if (m && (user.isAdmin || m.from.toLowerCase() === user.name.toLowerCase())) {
      m.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
    }
    io.emit('imgDeleted', { msgId });
  });

  socket.on('deleteVoice', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user) return;
    const msgId = String(payload?.msgId || '');
    const m = mainHistory.find(x => x.msgId === msgId);
    if (m && (user.isAdmin || m.from.toLowerCase() === user.name.toLowerCase())) {
      m.html = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
    }
    io.emit('voiceDeleted', { msgId });
  });

  socket.on('deleteMsg', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user?.isAdmin) return;
    const msgId = String(payload?.msgId || '');
    mainHistory = mainHistory.filter(m => m.msgId !== msgId);
    io.emit('msgDeleted', { msgId });
  });

  socket.on('clearMain', () => {
    const user = onlineUsers.get(socket.id);
    if (!user?.isAdmin) return;
    mainHistory = [];
    io.emit('clearMain', user.name);
  });

  socket.on('setPinnedNotice', text => {
    const user = onlineUsers.get(socket.id);
    if (!user?.isAdmin) return;
    pinnedNotice = String(text || '').trim().slice(0, 180);
    savePersistentData();
    io.emit('pinnedNotice', pinnedNotice);
  });

  socket.on('changeColor', newColor => {
    const user = onlineUsers.get(socket.id);
    if (!user || !COLORS.includes(newColor)) return;
    user.color = newColor;
    const lower = user.name.toLowerCase();
    if (registeredUsers[lower]) {
      registeredUsers[lower].color = newColor;
      savePersistentData();
    }
    broadcastUserList();
  });

  socket.on('updateStatus', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user) return;
    const allowed = ['online', 'busy', 'away'];
    user.statusState = allowed.includes(payload?.state) ? payload.state : 'online';
    user.statusText = String(payload?.text || '').trim().slice(0, 60);
    broadcastUserList();
  });

  socket.on('typing', payload => {
    const user = onlineUsers.get(socket.id);
    if (!user) return;
    const toName = String(payload?.toName || '').trim().toLowerCase();
    for (const [sid, u] of onlineUsers.entries()) {
      if (u.name.toLowerCase() === toName) {
        io.to(sid).emit('typing', { fromName: user.name });
      }
    }
  });

  socket.on('getAdminData', () => {
    const user = onlineUsers.get(socket.id);
    if (!user?.isAdmin) return;
    socket.emit('adminData', {
      muted: Array.from(mutedNames),
      banned: Array.from(bannedNames),
      kicked: Array.from(kickedNames),
      registered: Object.values(registeredUsers).map(r => r.name)
    });
  });

  socket.on('adminAction', payload => {
    const admin = onlineUsers.get(socket.id);
    if (!admin?.isAdmin) return;
    const type = payload?.type;
    const targetName = String(payload?.name || '').trim();
    const lower = targetName.toLowerCase();
    if (!lower || lower === 'admin') return;

    if (type === 'mute') {
      mutedNames.add(lower);
      io.emit('sys', `🔇 Admin 👑 ${admin.name} je utišao/la korisnika ${targetName}.`);
    } else if (type === 'unmute') {
      mutedNames.delete(lower);
      io.emit('sys', `🔊 Admin 👑 ${admin.name} je skinuo/la mute korisniku ${targetName}.`);
    } else if (type === 'kick') {
      kickedNames.add(lower);
      setTimeout(() => kickedNames.delete(lower), 5 * 60 * 1000);
      for (const [sid, u] of onlineUsers.entries()) {
        if (u.name.toLowerCase() === lower) {
          io.to(sid).emit('forceLogout', 'Izbačen/a si iz sobe od strane Admina.');
          onlineUsers.delete(sid);
        }
      }
      io.emit('sys', `👢 Admin 👑 ${admin.name} je izbacio/la korisnika ${targetName}.`);
    } else if (type === 'ban') {
      bannedNames.add(lower);
      savePersistentData();
      for (const [sid, u] of onlineUsers.entries()) {
        if (u.name.toLowerCase() === lower) {
          io.to(sid).emit('forceLogout', 'Banovan/a si sa chata od strane Admina.');
          onlineUsers.delete(sid);
        }
      }
      io.emit('sys', `⛔ Admin 👑 ${admin.name} je banovao/la korisnika ${targetName}.`);
    } else if (type === 'unban') {
      bannedNames.delete(lower);
      savePersistentData();
    } else if (type === 'unkick') {
      kickedNames.delete(lower);
    } else if (type === 'delReg') {
      delete registeredUsers[lower];
      savePersistentData();
    }

    broadcastUserList();
    socket.emit('adminData', {
      muted: Array.from(mutedNames),
      banned: Array.from(bannedNames),
      kicked: Array.from(kickedNames),
      registered: Object.values(registeredUsers).map(r => r.name)
    });
  });

  socket.on('explicitLogout', () => {
    const user = onlineUsers.get(socket.id);
    if (!user) return;
    const lower = user.name.toLowerCase();
    if (pendingDisconnects.has(lower)) {
      clearTimeout(pendingDisconnects.get(lower));
      pendingDisconnects.delete(lower);
    }
    onlineUsers.delete(socket.id);
    if (!user.isRegistered && !user.isAdmin) {
      purgeGuestPvt(user.name);
    }
    io.emit('sys', `${user.name} je napustio/la sobu.`);
    broadcastUserList();
  });

  socket.on('disconnect', () => {
    const user = onlineUsers.get(socket.id);
    if (!user) return;
    const lower = user.name.toLowerCase();
    // 5 minuta zaštite za prebacivanje tabova na mobitelu
    const timer = setTimeout(() => {
      const current = onlineUsers.get(socket.id);
      if (current && current.id === socket.id) {
        onlineUsers.delete(socket.id);
        if (!current.isRegistered && !current.isAdmin) {
          purgeGuestPvt(current.name);
        }
        io.emit('sys', `${current.name} je napustio/la sobu.`);
        broadcastUserList();
      }
      pendingDisconnects.delete(lower);
    }, 300000);
    pendingDisconnects.set(lower, timer);
  });
});

server.listen(PORT, () => {
  console.log(`Balkanci Chat v7.1 radi na portu ${PORT}`);
});
