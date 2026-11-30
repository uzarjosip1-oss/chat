const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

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

const ALLOWED_REACTIONS = ['❤️', '😂', '👍', '🔥'];

// PWA Manifest i SVG ikona posluženi izravno bez dodatnih datoteka
app.get('/manifest.json', (req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json');
  res.json({
    name: 'Balkanci Chat',
    short_name: 'Balkanci',
    start_url: '/',
    display: 'standalone',
    background_color: '#11111b',
    theme_color: '#181825',
    icons: [
      { src: '/icon.svg', sizes: '192x192 512x512', type: 'image/svg+xml', purpose: 'any maskable' }
    ]
  });
});

app.get('/icon.svg', (req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect width="512" height="512" rx="112" fill="#181825"/>
    <path d="M112 144h288c26.5 0 48 21.5 48 48v144c0 26.5-21.5 48-48 48H216l-88 64v-64h-16c-26.5 0-48-21.5-48-48V192c0-26.5 21.5-48 48-48z" fill="#3498db"/>
    <text x="256" y="292" font-family="system-ui,sans-serif" font-size="140" font-weight="bold" fill="#ffffff" text-anchor="middle">BC</text>
  </svg>`);
});

const noCacheFile = file => (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, file));
};

app.get('/ping', (req, res) => res.send('OK'));
app.get('/', noCacheFile('index.html'));
app.get('/style.css', noCacheFile('style.css'));
app.get('/app.js', noCacheFile('app.js'));

const users = {};
let registered = {};
let banned = new Set();
const kicked = {};
const muted = {};
const graceTimers = {};
const floodTracker = {};

// Povijest zadnjih 100 poruka
let mainHistory = [];
const pvtHistory = {};
const MAX_HISTORY = 100;

function getPvtKey(a, b) {
  return [String(a || '').toLowerCase(), String(b || '').toLowerCase()].sort().join('__');
}

function purgeGuestPvt(guestName) {
  const low = String(guestName || '').toLowerCase();
  if (!low) return;
  for (const key of Object.keys(pvtHistory)) {
    const parts = key.split('__');
    if (parts.includes(low)) {
      delete pvtHistory[key];
    }
  }
}

async function loadPersistentData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (raw.registered) registered = raw.registered;
      if (Array.isArray(raw.banned)) banned = new Set(raw.banned);
    }
  } catch (e) { console.error('Local load err:', e.message); }

  if (GIST_ID && GITHUB_TOKEN) {
    try {
      const r = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        headers: { Authorization: `token ${GITHUB_TOKEN}`, 'User-Agent': 'BalkanciChat' }
      });
      if (r.ok) {
        const g = await r.json();
        const content = g.files?.['chat-data.json']?.content;
        if (content) {
          const parsed = JSON.parse(content);
          if (parsed.registered) registered = parsed.registered;
          if (Array.isArray(parsed.banned)) banned = new Set(parsed.banned);
        }
      }
    } catch (e) { console.error('Gist load err:', e.message); }
  }
}

async function savePersistentData() {
  const payload = JSON.stringify({ registered, banned: Array.from(banned) }, null, 2);
  try { fs.writeFileSync(DATA_FILE, payload, 'utf8'); } catch (_) {}
  if (GIST_ID && GITHUB_TOKEN) {
    try {
      await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          Authorization: `token ${GITHUB_TOKEN}`,
          'Content-Type': 'application/json',
          'User-Agent': 'BalkanciChat'
        },
        body: JSON.stringify({ files: { 'chat-data.json': { content: payload } } })
      });
    } catch (_) {}
  }
}

loadPersistentData();

const esc = s => String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

function extractYouTubeId(rawUrl) {
  const m = rawUrl.match(/(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function formatMsg(rawText) {
  const urlRegex = /((?:https?:\/\/|www\.)[^\s<]+)/gi;
  let result = '';
  let lastIndex = 0;
  let match;

  while ((match = urlRegex.exec(rawText)) !== null) {
    result += esc(rawText.slice(lastIndex, match.index));
    const rawUrl = match[0];
    const href = rawUrl.startsWith('http') ? rawUrl : 'https://' + rawUrl;
    const ytId = extractYouTubeId(rawUrl);

    if (ytId) {
      result += `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${ytId}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe></div><button class="yt-pin" onclick="pinVideo('${ytId}')">📌 Mini-player (svira i u PVT)</button></div>`;
    } else if (/\.(?:jpg|jpeg|png|gif|webp)(?:\?[^\s<]*)?$/i.test(rawUrl)) {
      result += `<div class="img-wrap"><img src="${esc(href)}" class="chat-img" onclick="openLightbox(this.src)" loading="lazy" /></div>`;
    } else {
      result += `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" class="chat-link">${esc(rawUrl)}</a>`;
    }
    lastIndex = match.index + rawUrl.length;
  }
  result += esc(rawText.slice(lastIndex));
  result = result.replace(/(^|\s)@([a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">@$2</span>');
  return result;
}

function sanitizeReply(reply) {
  if (!reply || typeof reply !== 'object') return null;
  const author = String(reply.author || '').trim().slice(0, 20);
  const text = String(reply.text || '').trim().slice(0, 120);
  if (!author || !text) return null;
  return { author, text };
}

function checkFlood(u, isMedia = false) {
  if (u.isAdmin) return true;
  const now = Date.now();
  const key = u.name.toLowerCase();
  if (!floodTracker[key]) floodTracker[key] = { lastMsg: 0, lastMedia: 0, strikes: 0 };
  const rec = floodTracker[key];

  if (isMedia) {
    if (now - rec.lastMedia < 4000) return false;
    rec.lastMedia = now;
    return true;
  } else {
    if (now - rec.lastMsg < 800) {
      rec.strikes += 1;
      return false;
    }
    rec.lastMsg = now;
    rec.strikes = 0;
    return true;
  }
}

function broadcastUsers() {
  const list = Object.values(users).map(u => ({
    id: u.id,
    name: u.name,
    isAdmin: u.isAdmin,
    color: u.color,
    statusState: u.statusState || 'online',
    statusText: u.statusText || '',
    isMuted: !!(muted[u.name.toLowerCase()] && muted[u.name.toLowerCase()] > Date.now())
  }));
  io.emit('userList', list);
}

io.on('connection', socket => {
  socket.on('join', async (data, cb) => {
    const reply = res => { if (typeof cb === 'function') cb(res); };
    const mode = data?.mode || 'guest';
    const rawName = (data?.name || '').trim();
    const pass = (data?.pass || '').trim();
    const chosenColor = /^#[0-9a-fA-F]{6}$/.test(data?.color || '') ? data.color : '#3498db';
    const token = data?.token || socket.id;

    if (!rawName || rawName.length > 20) return reply({ ok: false, err: 'Nadimak mora imati 1–20 znakova.' });
    const key = rawName.toLowerCase();

    if (banned.has(key)) return reply({ ok: false, err: 'Ovaj nadimak je banovan.' });
    if (kicked[key] && Date.now() < kicked[key]) return reply({ ok: false, err: 'Privremeno si izbačen (kick). Pokušaj kasnije.' });

    let isAdmin = false;
    let isGuest = false;
    let finalColor = chosenColor;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return reply({ ok: false, err: 'Pogrešna admin lozinka!' });
      isAdmin = true;
      finalColor = data?.color || '#f9e2af';
    } else if (mode === 'register') {
      if (pass.length < 3) return reply({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      if (registered[key]) return reply({ ok: false, err: 'Nadimak je već registriran.' });
      registered[key] = { name: rawName, pass, color: chosenColor };
      await savePersistentData();
    } else if (mode === 'login') {
      if (!registered[key] || registered[key].pass !== pass) return reply({ ok: false, err: 'Pogrešan nadimak ili lozinka.' });
      if (data?.color) {
        registered[key].color = data.color;
        await savePersistentData();
      }
      finalColor = registered[key].color || chosenColor;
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

    users[socket.id] = {
      id: socket.id,
      name: rawName,
      isAdmin,
      isGuest,
      color: finalColor,
      statusState: 'online',
      statusText: '',
      token
    };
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

  socket.on('getPvtHistory', (data, cb) => {
    const u = users[socket.id];
    const partner = (data?.partnerName || '').trim();
    if (!u || !partner || typeof cb !== 'function') return;
    const key = getPvtKey(u.name, partner);
    cb({ history: pvtHistory[key] || [] });
  });

  socket.on('changeColor', async color => {
    const u = users[socket.id];
    if (!u || !/^#[0-9a-fA-F]{6}$/.test(color || '')) return;
    u.color = color;
    const key = u.name.toLowerCase();
    if (registered[key]) {
      registered[key].color = color;
      await savePersistentData();
    }
    broadcastUsers();
  });

  socket.on('updateStatus', data => {
    const u = users[socket.id];
    if (!u) return;
    const allowedStates = ['online', 'busy', 'away'];
    u.statusState = allowedStates.includes(data?.state) ? data.state : 'online';
    u.statusText = String(data?.text || '').trim().slice(0, 60);
    broadcastUsers();
  });

  socket.on('pubMsg', data => {
    const u = users[socket.id];
    const rawText = typeof data === 'string' ? data : data?.text;
    if (!u || !rawText || !rawText.trim()) return;
    const key = u.name.toLowerCase();
    if (muted[key] && muted[key] > Date.now()) {
      socket.emit('sys', '🔇 Utišani ste (Mute) i trenutno ne možete pisati.');
      return;
    }
    if (!checkFlood(u, false)) {
      socket.emit('sys', '🛡️ Anti-flood: Polako, pričekaj trenutak prije sljedeće poruke.');
      return;
    }
    const clean = rawText.trim().slice(0, 1000);
    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      from: u.name,
      isAdmin: u.isAdmin,
      color: u.color,
      plainText: clean.slice(0, 120),
      replyTo: typeof data === 'object' ? sanitizeReply(data.replyTo) : null,
      reactions: {},
      html: formatMsg(clean),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    mainHistory.push(payload);
    if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
    io.emit('pubMsg', payload);
  });

  socket.on('pubImg', data => {
    const u = users[socket.id];
    const imgData = data?.img || data?.dataUrl;
    if (!u || !imgData || typeof imgData !== 'string' || !imgData.startsWith('data:image/')) return;
    if (imgData.length > 1500000) return;
    const key = u.name.toLowerCase();
    if (muted[key] && muted[key] > Date.now()) {
      socket.emit('sys', '🔇 Utišani ste (Mute) i trenutno ne možete slati slike.');
      return;
    }
    if (!checkFlood(u, true)) {
      socket.emit('sys', '🛡️ Anti-flood: Pričekaj 4 sekunde prije slanja nove slike ili snimke.');
      return;
    }
    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      from: u.name,
      isAdmin: u.isAdmin,
      color: u.color,
      plainText: '📷 Slika',
      replyTo: null,
      reactions: {},
      html: `<div class="img-wrap" data-msgid="${msgId}"><img src="${imgData}" class="chat-img" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    mainHistory.push(payload);
    if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
    io.emit('pubMsg', payload);
  });

  socket.on('pubVoice', data => {
    const u = users[socket.id];
    const audioData = data?.audio;
    if (!u || !audioData || typeof audioData !== 'string' || !audioData.startsWith('data:audio/')) return;
    if (audioData.length > 2000000) return;
    const key = u.name.toLowerCase();
    if (muted[key] && muted[key] > Date.now()) {
      socket.emit('sys', '🔇 Utišani ste (Mute) i trenutno ne možete slati glasovne poruke.');
      return;
    }
    if (!checkFlood(u, true)) {
      socket.emit('sys', '🛡️ Anti-flood: Pričekaj 4 sekunde prije slanja nove snimke ili slike.');
      return;
    }
    const msgId = 'aud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      from: u.name,
      isAdmin: u.isAdmin,
      color: u.color,
      plainText: '🎤 Glasovna poruka',
      replyTo: null,
      reactions: {},
      html: `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audioData}"></audio><button class="del-voice-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    mainHistory.push(payload);
    if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
    io.emit('pubMsg', payload);
  });

  socket.on('pvtMsg', data => {
    const u = users[socket.id];
    if (!u || !data?.text?.trim()) return;
    if (!checkFlood(u, false)) return;
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
    const toName = target ? target.name : (data.toName || '').trim();
    if (!toName) return;

    const clean = data.text.trim().slice(0, 1000);
    const msgId = 'pm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color,
      toId: target?.id || '', toName,
      plainText: clean.slice(0, 120),
      replyTo: sanitizeReply(data.replyTo),
      reactions: {},
      html: formatMsg(clean),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    const pKey = getPvtKey(u.name, toName);
    if (!pvtHistory[pKey]) pvtHistory[pKey] = [];
    pvtHistory[pKey].push(payload);
    if (pvtHistory[pKey].length > MAX_HISTORY) pvtHistory[pKey].shift();

    socket.emit('pvtMsg', payload);
    if (target && target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
  });

  socket.on('pvtImg', data => {
    const u = users[socket.id];
    const imgData = data?.img || data?.dataUrl;
    if (!u || !imgData || !imgData.startsWith('data:image/') || imgData.length > 1500000) return;
    if (!checkFlood(u, true)) return;
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
    const toName = target ? target.name : (data.toName || '').trim();
    if (!toName) return;

    const msgId = 'pmi_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color,
      toId: target?.id || '', toName,
      plainText: '📷 Slika',
      replyTo: null,
      reactions: {},
      html: `<div class="img-wrap" data-msgid="${msgId}"><img src="${imgData}" class="chat-img" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    const pKey = getPvtKey(u.name, toName);
    if (!pvtHistory[pKey]) pvtHistory[pKey] = [];
    pvtHistory[pKey].push(payload);
    if (pvtHistory[pKey].length > MAX_HISTORY) pvtHistory[pKey].shift();

    socket.emit('pvtMsg', payload);
    if (target && target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
  });

  socket.on('pvtVoice', data => {
    const u = users[socket.id];
    const audioData = data?.audio;
    if (!u || !audioData || !audioData.startsWith('data:audio/') || audioData.length > 2000000) return;
    if (!checkFlood(u, true)) return;
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
    const toName = target ? target.name : (data.toName || '').trim();
    if (!toName) return;

    const msgId = 'pma_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color,
      toId: target?.id || '', toName,
      plainText: '🎤 Glasovna poruka',
      replyTo: null,
      reactions: {},
      html: `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audioData}"></audio><button class="del-voice-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    const pKey = getPvtKey(u.name, toName);
    if (!pvtHistory[pKey]) pvtHistory[pKey] = [];
    pvtHistory[pKey].push(payload);
    if (pvtHistory[pKey].length > MAX_HISTORY) pvtHistory[pKey].shift();

    socket.emit('pvtMsg', payload);
    if (target && target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
  });

  // REAKCIJE NA PORUKE
  socket.on('toggleReaction', data => {
    const u = users[socket.id];
    const emoji = data?.emoji;
    const msgId = data?.msgId;
    if (!u || !msgId || !ALLOWED_REACTIONS.includes(emoji)) return;

    let targetMsg = null;
    if (data.room === 'main') {
      targetMsg = mainHistory.find(m => m.msgId === msgId);
    } else if (data.toName) {
      const pKey = getPvtKey(u.name, data.toName);
      targetMsg = (pvtHistory[pKey] || []).find(m => m.msgId === msgId);
    }
    if (!targetMsg) return;

    if (!targetMsg.reactions) targetMsg.reactions = {};
    if (!Array.isArray(targetMsg.reactions[emoji])) targetMsg.reactions[emoji] = [];

    const idx = targetMsg.reactions[emoji].indexOf(u.name);
    if (idx >= 0) {
      targetMsg.reactions[emoji].splice(idx, 1);
      if (targetMsg.reactions[emoji].length === 0) delete targetMsg.reactions[emoji];
    } else {
      targetMsg.reactions[emoji].push(u.name);
    }

    const update = { msgId, reactions: targetMsg.reactions };
    if (data.room === 'main') {
      io.emit('reactionUpdated', update);
    } else {
      socket.emit('reactionUpdated', update);
      const partner = Object.values(users).find(x => x.name.toLowerCase() === (data.toName || '').toLowerCase());
      if (partner && partner.id !== socket.id) io.to(partner.id).emit('reactionUpdated', update);
    }
  });

  socket.on('deleteImg', data => {
    const u = users[socket.id];
    if (!u || !data?.msgId) return;
    if (data.room === 'main') {
      const item = mainHistory.find(m => m.msgId === data.msgId);
      if (item && (u.isAdmin || item.from.toLowerCase() === u.name.toLowerCase())) {
        item.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
        io.emit('imgDeleted', { msgId: data.msgId, by: u.name });
      }
    } else if (data.toName) {
      const pKey = getPvtKey(u.name, data.toName);
      const item = (pvtHistory[pKey] || []).find(m => m.msgId === data.msgId);
      if (item && (u.isAdmin || item.fromName.toLowerCase() === u.name.toLowerCase())) {
        item.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
        socket.emit('imgDeleted', { msgId: data.msgId, by: u.name });
        const target = Object.values(users).find(x => x.name.toLowerCase() === data.toName.toLowerCase());
        if (target && target.id !== socket.id) io.to(target.id).emit('imgDeleted', { msgId: data.msgId, by: u.name });
      }
    }
  });

  socket.on('deleteVoice', data => {
    const u = users[socket.id];
    if (!u || !data?.msgId) return;
    if (data.room === 'main') {
      const item = mainHistory.find(m => m.msgId === data.msgId);
      if (item && (u.isAdmin || item.from.toLowerCase() === u.name.toLowerCase())) {
        item.html = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
        io.emit('voiceDeleted', { msgId: data.msgId, by: u.name });
      }
    } else if (data.toName) {
      const pKey = getPvtKey(u.name, data.toName);
      const item = (pvtHistory[pKey] || []).find(m => m.msgId === data.msgId);
      if (item && (u.isAdmin || item.fromName.toLowerCase() === u.name.toLowerCase())) {
        item.html = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
        socket.emit('voiceDeleted', { msgId: data.msgId, by: u.name });
        const target = Object.values(users).find(x => x.name.toLowerCase() === data.toName.toLowerCase());
        if (target && target.id !== socket.id) io.to(target.id).emit('voiceDeleted', { msgId: data.msgId, by: u.name });
      }
    }
  });

  socket.on('deleteMsg', data => {
    const u = users[socket.id];
    if (!u || !u.isAdmin || !data?.msgId) return;
    mainHistory = mainHistory.filter(m => m.msgId !== data.msgId);
    io.emit('msgDeleted', { msgId: data.msgId });
  });

  socket.on('clearMain', () => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
    mainHistory = [];
    io.emit('clearMain', u.name);
  });

  socket.on('typing', data => {
    const u = users[socket.id];
    if (!u || !data?.toName) return;
    const target = Object.values(users).find(x => x.name.toLowerCase() === data.toName.toLowerCase());
    if (target && target.id !== socket.id) {
      io.to(target.id).emit('typing', { fromName: u.name });
    }
  });

  socket.on('adminAction', async data => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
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
      if (t) {
        if (t.isGuest) purgeGuestPvt(t.name);
        io.to(t.id).emit('forceLogout', 'Izbačeni ste (Kick na 5 min).');
        delete users[t.id];
      }
      io.emit('sys', `Admin je izbacio (kick) korisnika ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'unkick') {
      delete kicked[key];
    } else if (data.type === 'ban') {
      banned.add(key);
      await savePersistentData();
      const t = Object.values(users).find(x => x.name.toLowerCase() === key);
      if (t) {
        if (t.isGuest) purgeGuestPvt(t.name);
        io.to(t.id).emit('forceLogout', 'Banovani ste sa chata.');
        delete users[t.id];
      }
      io.emit('sys', `Admin je banovao korisnika ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'unban') {
      banned.delete(key);
      await savePersistentData();
    } else if (data.type === 'delReg') {
      delete registered[key];
      await savePersistentData();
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

  socket.on('explicitLogout', () => {
    const u = users[socket.id];
    if (!u) return;
    if (graceTimers[u.token]) { clearTimeout(graceTimers[u.token]); delete graceTimers[u.token]; }
    if (u.isGuest) purgeGuestPvt(u.name);
    delete users[socket.id];
    io.emit('sys', `${esc(u.name)} je napustio/la sobu.`);
    broadcastUsers();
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

server.listen(PORT, () => console.log(`Balkanci Chat v6.9 radi na portu ${PORT}`));
