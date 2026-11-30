const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e6,
  pingTimeout: 300000,
  pingInterval: 25000
});

const ADMIN_PASS = process.env.ADMIN_PASS || 'Carter15';
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GIST_ID = process.env.GIST_ID || '';
const GIST_TOKEN = process.env.GIST_TOKEN || '';

let persistent = {
  registered: {}, // nameLower -> { name, pass, color }
  banned: [],
  muted: [],
  kicked: [],
  pinnedNotice: ''
};

function loadLocalData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      persistent.registered = raw.registered || {};
      persistent.banned = Array.isArray(raw.banned) ? raw.banned : [];
      persistent.muted = Array.isArray(raw.muted) ? raw.muted : [];
      persistent.kicked = Array.isArray(raw.kicked) ? raw.kicked : [];
      persistent.pinnedNotice = typeof raw.pinnedNotice === 'string' ? raw.pinnedNotice : '';
    }
  } catch (e) {
    console.error('Local load error:', e.message);
  }
}

async function loadGistData() {
  if (!GIST_ID || !GIST_TOKEN) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: {
        Authorization: `Bearer ${GIST_TOKEN}`,
        Accept: 'application/vnd.github+json'
      }
    });
    if (!res.ok) return;
    const json = await res.json();
    const content = json.files?.['chat-data.json']?.content;
    if (content) {
      const raw = JSON.parse(content);
      persistent.registered = raw.registered || persistent.registered;
      persistent.banned = Array.isArray(raw.banned) ? raw.banned : persistent.banned;
      persistent.muted = Array.isArray(raw.muted) ? raw.muted : persistent.muted;
      persistent.kicked = Array.isArray(raw.kicked) ? raw.kicked : persistent.kicked;
      if (typeof raw.pinnedNotice === 'string') persistent.pinnedNotice = raw.pinnedNotice;
      fs.writeFileSync(DATA_FILE, JSON.stringify(persistent, null, 2));
    }
  } catch (e) {
    console.error('Gist load error:', e.message);
  }
}

let saveTimer = null;
function scheduleSave() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(persistent, null, 2));
  } catch (e) {
    console.error('Local save error:', e.message);
  }
  if (!GIST_ID || !GIST_TOKEN) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${GIST_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          files: {
            'chat-data.json': {
              content: JSON.stringify(persistent, null, 2)
            }
          }
        })
      });
    } catch (e) {
      console.error('Gist save error:', e.message);
    }
  }, 1500);
}

loadLocalData();
loadGistData();

// Posluživanje statičkih datoteka bez starog keša
function sendNoCache(res, fileName) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, fileName));
}

app.get('/', (req, res) => sendNoCache(res, 'index.html'));
app.get('/index.html', (req, res) => sendNoCache(res, 'index.html'));
app.get('/style.css', (req, res) => sendNoCache(res, 'style.css'));
app.get('/app.js', (req, res) => sendNoCache(res, 'app.js'));

// PWA manifest i ikona
app.get('/manifest.json', (req, res) => {
  res.json({
    name: 'Balkanci Chat',
    short_name: 'Balkanci',
    start_url: '/',
    display: 'standalone',
    background_color: '#11111b',
    theme_color: '#181825',
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }
    ]
  });
});

app.get('/icon.svg', (req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
    <rect width="128" height="128" rx="28" fill="#181825"/>
    <circle cx="64" cy="64" r="44" fill="#89b4fa"/>
    <text x="64" y="78" font-size="48" font-family="Arial, sans-serif" font-weight="bold" text-anchor="middle" fill="#11111b">BC</text>
  </svg>`);
});

// Memorija chata
const usersBySocket = new Map(); // socketId -> userObj
const sessionsByToken = new Map(); // token -> { user, timer }
let mainHistory = []; // max 100
const pvtHistory = new Map(); // "userA|userB" -> array max 100
const floodTracker = new Map(); // nameLower -> { lastText, lastMedia }

function nowTime() {
  return new Date().toLocaleTimeString('hr-HR', {
    timeZone: 'Europe/Zagreb',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function escHtml(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[m]));
}

function pvtKey(a, b) {
  return [a.toLowerCase(), b.toLowerCase()].sort().join('|');
}

function purgeGuestPvt(name) {
  const low = name.toLowerCase();
  for (const key of Array.from(pvtHistory.keys())) {
    const parts = key.split('|');
    if (parts.includes(low)) {
      pvtHistory.delete(key);
    }
  }
}

function formatMessageHtml(raw) {
  const escaped = escHtml(raw);
  const urlRegex = /(https?:\/\/[^\s<]+)/gi;
  let ytEmbeds = '';

  const withLinks = escaped.replace(urlRegex, url => {
    const ytMatch = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    if (ytMatch) {
      const vid = ytMatch[1];
      ytEmbeds += `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${vid}" allowfullscreen></iframe></div><button class="yt-pin" onclick="pinVideo('${vid}')">📌 Otvori u mini-playeru</button></div>`;
    }
    return `<a class="chat-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });

  const withMentions = withLinks.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');
  return withMentions + ytEmbeds;
}

function sanitizeReply(replyTo) {
  if (!replyTo || typeof replyTo !== 'object') return null;
  const from = String(replyTo.from || '').trim().slice(0, 20);
  const text = String(replyTo.text || '').trim().slice(0, 140);
  if (!from) return null;
  return { from, text };
}

function checkFlood(user, isMedia = false) {
  if (user.isAdmin) return true;
  const key = user.name.toLowerCase();
  const now = Date.now();
  const rec = floodTracker.get(key) || { lastText: 0, lastMedia: 0 };
  if (isMedia) {
    if (now - rec.lastMedia < 4000) return false;
    rec.lastMedia = now;
  } else {
    if (now - rec.lastText < 800) return false;
    rec.lastText = now;
  }
  floodTracker.set(key, rec);
  return true;
}

function broadcastUsers() {
  const list = Array.from(usersBySocket.values())
    .map(u => ({
      id: u.id,
      name: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      isGuest: u.isGuest,
      isMuted: persistent.muted.includes(u.name.toLowerCase()),
      statusState: u.statusState || 'online',
      statusText: u.statusText || ''
    }))
    .sort((a, b) => {
      if (a.isAdmin && !b.isAdmin) return -1;
      if (!a.isAdmin && b.isAdmin) return 1;
      return a.name.localeCompare(b.name, 'hr');
    });
  io.emit('userList', list);
}

function emitPinnedNotice(target = io) {
  const text = String(persistent.pinnedNotice || '').trim();
  target.emit('pinnedNotice', { text });
}

io.on('connection', socket => {
  // Odmah pošalji trenutnu prikvačenu obavijest klijentu koji se spoji
  emitPinnedNotice(socket);

  socket.on('join', (payload, cb) => {
    const mode = payload?.mode || 'guest';
    const rawName = String(payload?.name || '').trim();
    const pass = String(payload?.pass || '').trim();
    const color = String(payload?.color || '#3498db').trim();
    const token = String(payload?.token || '').trim();

    if (!rawName || rawName.length > 20) {
      return cb?.({ ok: false, err: 'Nadimak mora imati između 1 i 20 znakova.' });
    }
    const low = rawName.toLowerCase();

    if (persistent.banned.includes(low)) {
      return cb?.({ ok: false, err: 'Ovaj nadimak je banovan.' });
    }
    if (persistent.kicked.includes(low)) {
      return cb?.({ ok: false, err: 'Izbačeni ste iz sobe. Pričekajte da Admin ukloni kick.' });
    }

    for (const u of usersBySocket.values()) {
      if (u.name.toLowerCase() === low) {
        return cb?.({ ok: false, err: 'Taj nadimak je trenutno zauzet.' });
      }
    }

    let isAdmin = false;
    let isGuest = false;
    let finalName = rawName;
    let finalColor = color;

    if (mode === 'admin') {
      if (low !== 'admin' || pass !== ADMIN_PASS) {
        return cb?.({ ok: false, err: 'Neispravna admin prijava.' });
      }
      isAdmin = true;
      finalName = 'Admin';
    } else if (mode === 'register') {
      if (low === 'admin') return cb?.({ ok: false, err: 'Nadimak Admin je rezerviran.' });
      if (pass.length < 3) return cb?.({ ok: false, err: 'Lozinka mora imati najmanje 3 znaka.' });
      if (persistent.registered[low]) {
        return cb?.({ ok: false, err: 'Taj nadimak je već registriran.' });
      }
      persistent.registered[low] = { name: finalName, pass, color: finalColor };
      scheduleSave();
    } else if (mode === 'login') {
      const reg = persistent.registered[low];
      if (!reg || reg.pass !== pass) {
        return cb?.({ ok: false, err: 'Neispravan nadimak ili lozinka.' });
      }
      finalName = reg.name;
      if (!payload?.color && reg.color) finalColor = reg.color;
    } else {
      if (low === 'admin' || persistent.registered[low]) {
        return cb?.({ ok: false, err: 'Taj nadimak je registriran. Odaberi drugi ili se prijavi.' });
      }
      isGuest = true;
    }

    const user = {
      id: socket.id,
      name: finalName,
      color: finalColor,
      isAdmin,
      isGuest,
      token,
      statusState: 'online',
      statusText: ''
    };

    usersBySocket.set(socket.id, user);
    if (token) {
      const oldSess = sessionsByToken.get(token);
      if (oldSess?.timer) clearTimeout(oldSess.timer);
      sessionsByToken.set(token, { user, timer: null });
    }

    cb?.({
      ok: true,
      user,
      mainHistory,
      pinnedNotice: persistent.pinnedNotice || ''
    });

    emitPinnedNotice(socket);
    io.emit('sys', `${isAdmin ? '👑 ' : ''}${finalName} je ušao/la u sobu.`);
    broadcastUsers();
  });

  socket.on('resume', (payload, cb) => {
    const token = String(payload?.token || '').trim();
    const sess = sessionsByToken.get(token);
    if (!sess || !sess.user) return cb?.({ ok: false });

    if (sess.timer) {
      clearTimeout(sess.timer);
      sess.timer = null;
    }
    const user = sess.user;
    for (const [sid, u] of usersBySocket.entries()) {
      if (u.name.toLowerCase() === user.name.toLowerCase() && sid !== socket.id) {
        usersBySocket.delete(sid);
      }
    }
    user.id = socket.id;
    usersBySocket.set(socket.id, user);
    broadcastUsers();
    emitPinnedNotice(socket);
    cb?.({
      ok: true,
      user,
      mainHistory,
      pinnedNotice: persistent.pinnedNotice || ''
    });
  });

  function handleExplicitLogout() {
    const user = usersBySocket.get(socket.id);
    if (!user) return;
    usersBySocket.delete(socket.id);
    if (user.token) {
      const sess = sessionsByToken.get(user.token);
      if (sess?.timer) clearTimeout(sess.timer);
      sessionsByToken.delete(user.token);
    }
    if (user.isGuest) {
      purgeGuestPvt(user.name);
    }
    io.emit('sys', `${user.isAdmin ? '👑 ' : ''}${user.name} je napustio/la sobu.`);
    broadcastUsers();
  }

  socket.on('explicitLogout', handleExplicitLogout);
  socket.on('logout', handleExplicitLogout);

  socket.on('disconnect', () => {
    const user = usersBySocket.get(socket.id);
    if (!user) return;
    if (user.token && sessionsByToken.has(user.token)) {
      const sess = sessionsByToken.get(user.token);
      sess.timer = setTimeout(() => {
        if (usersBySocket.get(user.id)?.id === user.id) {
          usersBySocket.delete(user.id);
          if (user.isGuest) purgeGuestPvt(user.name);
          io.emit('sys', `${user.isAdmin ? '👑 ' : ''}${user.name} je napustio/la sobu.`);
          broadcastUsers();
        }
        sessionsByToken.delete(user.token);
      }, 300000);
    } else {
      usersBySocket.delete(socket.id);
      if (user.isGuest) purgeGuestPvt(user.name);
      io.emit('sys', `${user.isAdmin ? '👑 ' : ''}${user.name} je napustio/la sobu.`);
      broadcastUsers();
    }
  });

  // Prikvačena obavijest Admina (prihvaća sve varijante naziva događaja)
  function handleSetPinnedNotice(payload, cb) {
    const user = usersBySocket.get(socket.id);
    if (!user || !user.isAdmin) {
      return cb?.({ ok: false, err: 'Samo Admin može mijenjati obavijest.' });
    }
    const text = typeof payload === 'string'
      ? payload.trim().slice(0, 220)
      : String(payload?.text || '').trim().slice(0, 220);

    persistent.pinnedNotice = text;
    scheduleSave();
    emitPinnedNotice(io);
    cb?.({ ok: true, text });
  }

  socket.on('setPinnedNotice', handleSetPinnedNotice);
  socket.on('setPin', handleSetPinnedNotice);
  socket.on('pinNotice', handleSetPinnedNotice);
  socket.on('getPinnedNotice', () => emitPinnedNotice(socket));

  socket.on('changeColor', color => {
    const user = usersBySocket.get(socket.id);
    if (!user || typeof color !== 'string') return;
    user.color = color.slice(0, 20);
    const low = user.name.toLowerCase();
    if (persistent.registered[low]) {
      persistent.registered[low].color = user.color;
      scheduleSave();
    }
    broadcastUsers();
  });

  socket.on('updateStatus', payload => {
    const user = usersBySocket.get(socket.id);
    if (!user) return;
    const allowed = ['online', 'busy', 'away'];
    user.statusState = allowed.includes(payload?.state) ? payload.state : 'online';
    user.statusText = String(payload?.text || '').trim().slice(0, 60);
    broadcastUsers();
  });

  socket.on('pubMsg', payload => {
    const user = usersBySocket.get(socket.id);
    if (!user) return;
    if (persistent.muted.includes(user.name.toLowerCase())) return;
    if (!checkFlood(user, false)) return;

    const rawText = typeof payload === 'string' ? payload.trim() : String(payload?.text || '').trim();
    if (!rawText || rawText.length > 600) return;

    const replyTo = typeof payload === 'object' ? sanitizeReply(payload.replyTo) : null;
    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const msg = {
      msgId,
      from: user.name,
      color: user.color,
      isAdmin: user.isAdmin,
      time: nowTime(),
      ts: Date.now(),
      rawText,
      html: formatMessageHtml(rawText),
      replyTo
    };

    mainHistory.push(msg);
    if (mainHistory.length > 100) mainHistory.shift();
    io.emit('pubMsg', msg);
  });

  socket.on('pvtMsg', payload => {
    const user = usersBySocket.get(socket.id);
    if (!user) return;
    const toName = String(payload?.toName || '').trim();
    const rawText = String(payload?.text || '').trim();
    if (!toName || !rawText || rawText.length > 600) return;
    if (!checkFlood(user, false)) return;

    const replyTo = sanitizeReply(payload?.replyTo);
    const msgId = 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const msg = {
      msgId,
      fromName: user.name,
      fromColor: user.color,
      fromAdmin: user.isAdmin,
      toName,
      time: nowTime(),
      ts: Date.now(),
      rawText,
      html: formatMessageHtml(rawText),
      replyTo
    };

    const key = pvtKey(user.name, toName);
    const arr = pvtHistory.get(key) || [];
    arr.push(msg);
    if (arr.length > 100) arr.shift();
    pvtHistory.set(key, arr);

    socket.emit('pvtMsg', msg);
    for (const u of usersBySocket.values()) {
      if (u.name.toLowerCase() === toName.toLowerCase() && u.id !== socket.id) {
        io.to(u.id).emit('pvtMsg', msg);
      }
    }
  });

  socket.on('getPvtHistory', (payload, cb) => {
    const user = usersBySocket.get(socket.id);
    const partnerName = String(payload?.partnerName || '').trim();
    if (!user || !partnerName) return cb?.({ history: [] });
    const key = pvtKey(user.name, partnerName);
    cb?.({ history: pvtHistory.get(key) || [] });
  });

  socket.on('editMsg', payload => {
    const user = usersBySocket.get(socket.id);
    if (!user) return;
    const msgId = String(payload?.msgId || '').trim();
    const newText = String(payload?.text || '').trim();
    if (!msgId || !newText || newText.length > 600) return;

    const mMain = mainHistory.find(m => m.msgId === msgId);
    if (mMain && mMain.from.toLowerCase() === user.name.toLowerCase() && Date.now() - (mMain.ts || 0) <= 65000) {
      mMain.rawText = newText;
      mMain.html = formatMessageHtml(newText);
      mMain.edited = true;
      io.emit('msgEdited', { msgId, html: mMain.html, rawText: newText });
      return;
    }

    for (const arr of pvtHistory.values()) {
      const mPvt = arr.find(m => m.msgId === msgId);
      if (mPvt && mPvt.fromName.toLowerCase() === user.name.toLowerCase() && Date.now() - (mPvt.ts || 0) <= 65000) {
        mPvt.rawText = newText;
        mPvt.html = formatMessageHtml(newText);
        mPvt.edited = true;
        socket.emit('msgEdited', { msgId, html: mPvt.html, rawText: newText });
        for (const u of usersBySocket.values()) {
          if (u.name.toLowerCase() === mPvt.toName.toLowerCase() && u.id !== socket.id) {
            io.to(u.id).emit('msgEdited', { msgId, html: mPvt.html, rawText: newText });
          }
        }
        return;
      }
    }
  });

  socket.on('typing', payload => {
    const user = usersBySocket.get(socket.id);
    const toName = String(payload?.toName || '').trim().toLowerCase();
    if (!user || !toName) return;
    for (const u of usersBySocket.values()) {
      if (u.name.toLowerCase() === toName) {
        io.to(u.id).emit('typing', { fromName: user.name });
      }
    }
  });

  // Slike
  socket.on('pubImg', payload => {
    const user = usersBySocket.get(socket.id);
    if (!user || persistent.muted.includes(user.name.toLowerCase())) return;
    if (!checkFlood(user, true)) return;
    const img = String(payload?.img || '');
    if (!img.startsWith('data:image/') || img.length > 650000) return;

    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msg = { msgId, from: user.name, color: user.color, isAdmin: user.isAdmin, time: nowTime(), html, isMedia: true };
    mainHistory.push(msg);
    if (mainHistory.length > 100) mainHistory.shift();
    io.emit('pubMsg', msg);
  });

  socket.on('pvtImg', payload => {
    const user = usersBySocket.get(socket.id);
    const toName = String(payload?.toName || '').trim();
    const img = String(payload?.img || '');
    if (!user || !toName || !img.startsWith('data:image/') || img.length > 650000) return;
    if (!checkFlood(user, true)) return;

    const msgId = 'pimg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msg = { msgId, fromName: user.name, fromColor: user.color, fromAdmin: user.isAdmin, toName, time: nowTime(), html, isMedia: true };

    const key = pvtKey(user.name, toName);
    const arr = pvtHistory.get(key) || [];
    arr.push(msg);
    if (arr.length > 100) arr.shift();
    pvtHistory.set(key, arr);

    socket.emit('pvtMsg', msg);
    for (const u of usersBySocket.values()) {
      if (u.name.toLowerCase() === toName.toLowerCase() && u.id !== socket.id) {
        io.to(u.id).emit('pvtMsg', msg);
      }
    }
  });

  socket.on('deleteImg', payload => {
    const user = usersBySocket.get(socket.id);
    const msgId = String(payload?.msgId || '');
    if (!user || !msgId) return;
    io.emit('imgDeleted', { msgId });
  });

  // Glasovne poruke
  socket.on('pubVoice', payload => {
    const user = usersBySocket.get(socket.id);
    if (!user || persistent.muted.includes(user.name.toLowerCase())) return;
    if (!checkFlood(user, true)) return;
    const audio = String(payload?.audio || '');
    if (!audio.startsWith('data:audio/') || audio.length > 750000) return;

    const msgId = 'aud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio class="chat-audio" controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msg = { msgId, from: user.name, color: user.color, isAdmin: user.isAdmin, time: nowTime(), html, isVoice: true };
    mainHistory.push(msg);
    if (mainHistory.length > 100) mainHistory.shift();
    io.emit('pubMsg', msg);
  });

  socket.on('pvtVoice', payload => {
    const user = usersBySocket.get(socket.id);
    const toName = String(payload?.toName || '').trim();
    const audio = String(payload?.audio || '');
    if (!user || !toName || !audio.startsWith('data:audio/') || audio.length > 750000) return;
    if (!checkFlood(user, true)) return;

    const msgId = 'paud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio class="chat-audio" controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msg = { msgId, fromName: user.name, fromColor: user.color, fromAdmin: user.isAdmin, toName, time: nowTime(), html, isVoice: true };

    const key = pvtKey(user.name, toName);
    const arr = pvtHistory.get(key) || [];
    arr.push(msg);
    if (arr.length > 100) arr.shift();
    pvtHistory.set(key, arr);

    socket.emit('pvtMsg', msg);
    for (const u of usersBySocket.values()) {
      if (u.name.toLowerCase() === toName.toLowerCase() && u.id !== socket.id) {
        io.to(u.id).emit('pvtMsg', msg);
      }
    }
  });

  socket.on('deleteVoice', payload => {
    const user = usersBySocket.get(socket.id);
    const msgId = String(payload?.msgId || '');
    if (!user || !msgId) return;
    io.emit('voiceDeleted', { msgId });
  });

  // Admin akcije
  socket.on('deleteMsg', payload => {
    const user = usersBySocket.get(socket.id);
    if (!user || !user.isAdmin) return;
    const msgId = String(payload?.msgId || '');
    mainHistory = mainHistory.filter(m => m.msgId !== msgId);
    io.emit('msgDeleted', { msgId });
  });

  socket.on('clearMain', () => {
    const user = usersBySocket.get(socket.id);
    if (!user || !user.isAdmin) return;
    mainHistory = [];
    io.emit('clearMain', user.name);
  });

  socket.on('getAdminData', () => {
    const user = usersBySocket.get(socket.id);
    if (!user || !user.isAdmin) return;
    socket.emit('adminData', {
      muted: persistent.muted,
      banned: persistent.banned,
      kicked: persistent.kicked,
      registered: Object.values(persistent.registered).map(r => r.name)
    });
  });

  socket.on('adminAction', payload => {
    const user = usersBySocket.get(socket.id);
    if (!user || !user.isAdmin) return;
    const type = payload?.type;
    const targetName = String(payload?.name || '').trim();
    const low = targetName.toLowerCase();
    if (!low || low === 'admin') return;

    if (type === 'mute') {
      if (!persistent.muted.includes(low)) persistent.muted.push(low);
      io.emit('sys', `🔇 Admin je utišao korisnika ${targetName}.`);
    } else if (type === 'unmute') {
      persistent.muted = persistent.muted.filter(x => x !== low);
      io.emit('sys', `🔊 Admin je uklonio mute korisniku ${targetName}.`);
    } else if (type === 'kick') {
      if (!persistent.kicked.includes(low)) persistent.kicked.push(low);
      for (const [sid, u] of usersBySocket.entries()) {
        if (u.name.toLowerCase() === low) {
          io.to(sid).emit('forceLogout', 'Admin vas je izbacio iz sobe.');
          usersBySocket.delete(sid);
        }
      }
      io.emit('sys', `👢 Admin je izbacio korisnika ${targetName}.`);
    } else if (type === 'unkick') {
      persistent.kicked = persistent.kicked.filter(x => x !== low);
    } else if (type === 'ban') {
      if (!persistent.banned.includes(low)) persistent.banned.push(low);
      for (const [sid, u] of usersBySocket.entries()) {
        if (u.name.toLowerCase() === low) {
          io.to(sid).emit('forceLogout', 'Admin vas je banovao iz chata.');
          usersBySocket.delete(sid);
        }
      }
      io.emit('sys', `⛔ Admin je banovao korisnika ${targetName}.`);
    } else if (type === 'unban') {
      persistent.banned = persistent.banned.filter(x => x !== low);
    } else if (type === 'delReg') {
      delete persistent.registered[low];
    }

    scheduleSave();
    broadcastUsers();
    socket.emit('adminData', {
      muted: persistent.muted,
      banned: persistent.banned,
      kicked: persistent.kicked,
      registered: Object.values(persistent.registered).map(r => r.name)
    });
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Balkanci Chat v7.1.3 running on port ${PORT}`);
});
