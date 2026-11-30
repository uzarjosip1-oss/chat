const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e6,
  pingTimeout: 60000,
  pingInterval: 25000
});

const ADMIN_PASS = 'Carter15';
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GIST_TOKEN = process.env.GIST_TOKEN || '';
const GIST_ID = process.env.GIST_ID || '';

let store = {
  registered: {}, // nameLower -> { name, pass, color }
  banned: [],
  muted: [],
  kicked: [],
  pinnedNotice: ''
};

function loadLocalStore() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      store = { ...store, ...raw };
    }
  } catch (e) {}
}

async function syncFromGist() {
  if (!GIST_TOKEN || !GIST_ID) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: { Authorization: `token ${GIST_TOKEN}`, 'User-Agent': 'BalkanciChat' }
    });
    if (res.ok) {
      const data = await res.json();
      const content = data.files?.['chat-data.json']?.content;
      if (content) {
        store = { ...store, ...JSON.parse(content) };
        fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
      }
    }
  } catch (e) {}
}

async function saveStore() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
  } catch (e) {}
  if (!GIST_TOKEN || !GIST_ID) return;
  try {
    await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      method: 'PATCH',
      headers: {
        Authorization: `token ${GIST_TOKEN}`,
        'Content-Type': 'application/json',
        'User-Agent': 'BalkanciChat'
      },
      body: JSON.stringify({
        files: { 'chat-data.json': { content: JSON.stringify(store, null, 2) } }
      })
    });
  } catch (e) {}
}

loadLocalStore();
syncFromGist();

app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/style.css', (req, res) => res.sendFile(path.join(__dirname, 'style.css')));
app.get('/app.js', (req, res) => res.sendFile(path.join(__dirname, 'app.js')));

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
  res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#181825"/><text x="64" y="82" font-size="68" text-anchor="middle">💬</text></svg>`);
});

const users = new Map(); // socketId -> userObj
const disconnectTimers = new Map(); // nameLower -> timeout
const mainHistory = []; // max 100
const pvtHistory = new Map(); // "userA::userB" -> array max 100
const floodTracker = new Map(); // socketId -> { text: 0, media: 0 }

function pvtKey(a, b) {
  return [String(a || '').toLowerCase(), String(b || '').toLowerCase()].sort().join('::');
}

function pushHistory(arr, item) {
  arr.push(item);
  if (arr.length > 100) arr.shift();
}

function purgeGuestPvt(guestName) {
  const low = String(guestName || '').toLowerCase();
  if (!low) return;
  for (const key of Array.from(pvtHistory.keys())) {
    const parts = key.split('::');
    if (parts.includes(low)) {
      pvtHistory.delete(key);
    }
  }
}

function getTimeStr() {
  return new Date().toLocaleTimeString('hr-HR', { timeZone: 'Europe/Zagreb', hour: '2-digit', minute: '2-digit' });
}

function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function formatTextHtml(raw) {
  let s = escHtml(raw);
  s = s.replace(/(https?:\/\/[^\s<]+)/g, url => {
    const ytMatch = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    if (ytMatch) {
      const vid = ytMatch[1];
      return `<a class="chat-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a><div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${vid}" allowfullscreen></iframe></div><button class="yt-pin" onclick="pinVideo('${vid}')">📌 Gledaj u mini-playeru</button></div>`;
    }
    return `<a class="chat-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });
  s = s.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');
  return s;
}

function sanitizeReply(rep) {
  if (!rep || typeof rep !== 'object') return null;
  const from = String(rep.from || '').trim().slice(0, 20);
  const text = String(rep.text || '').trim().slice(0, 120);
  if (!from) return null;
  return { from, text };
}

function checkFlood(socketId, type, isAdmin) {
  if (isAdmin) return true;
  const now = Date.now();
  const rec = floodTracker.get(socketId) || { text: 0, media: 0 };
  const limit = type === 'media' ? 3500 : 700;
  if (now - rec[type] < limit) return false;
  rec[type] = now;
  floodTracker.set(socketId, rec);
  return true;
}

function broadcastUsers() {
  const list = Array.from(users.values())
    .map(u => ({
      id: u.id,
      name: u.name,
      color: u.color,
      isAdmin: !!u.isAdmin,
      isGuest: !!u.isGuest,
      isMuted: store.muted.includes(u.name.toLowerCase()),
      statusState: u.statusState || 'online',
      statusText: u.statusText || ''
    }))
    .sort((a, b) => {
      if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
      return a.name.localeCompare(b.name, 'hr');
    });
  io.emit('userList', list);
}

function removeUserSession(u, announce = true) {
  if (!u) return;
  const low = u.name.toLowerCase();
  if (disconnectTimers.has(low)) {
    clearTimeout(disconnectTimers.get(low));
    disconnectTimers.delete(low);
  }
  for (const [sid, obj] of users.entries()) {
    if (obj.name.toLowerCase() === low) {
      users.delete(sid);
    }
  }
  if (u.isGuest) {
    purgeGuestPvt(u.name);
  }
  broadcastUsers();
  if (announce) {
    io.emit('sys', `${u.isAdmin ? '👑 ' : ''}${u.name} je izašao/la iz sobe.`);
  }
}

io.on('connection', socket => {
  socket.on('join', (payload, cb) => {
    const mode = payload?.mode || 'guest';
    const rawName = String(payload?.name || '').trim();
    const pass = String(payload?.pass || '').trim();
    const color = String(payload?.color || '#3498db');
    const token = String(payload?.token || '');

    if (!rawName || rawName.length > 20) return cb?.({ ok: false, err: 'Nadimak mora imati 1–20 znakova.' });
    if (!/^[a-zA-Z0-9čćžšđČĆŽŠĐ _-]+$/.test(rawName)) return cb?.({ ok: false, err: 'Nedozvoljeni znakovi u nadimku.' });

    const low = rawName.toLowerCase();
    if (store.banned.includes(low)) return cb?.({ ok: false, err: 'Ovaj nadimak je banovan.' });

    if (disconnectTimers.has(low)) {
      clearTimeout(disconnectTimers.get(low));
      disconnectTimers.delete(low);
    }

    for (const [sid, existing] of users.entries()) {
      if (existing.name.toLowerCase() === low) {
        if (existing.token === token) {
          users.delete(sid);
        } else {
          return cb?.({ ok: false, err: 'Taj nadimak je trenutno zauzet.' });
        }
      }
    }

    let isAdmin = false;
    let isGuest = false;
    let finalColor = color;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return cb?.({ ok: false, err: 'Pogrešna admin lozinka.' });
      isAdmin = true;
    } else if (mode === 'register') {
      if (low === 'admin') return cb?.({ ok: false, err: 'Nadimak Admin je rezerviran.' });
      if (pass.length < 3) return cb?.({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      if (store.registered[low]) return cb?.({ ok: false, err: 'Nadimak je već registriran.' });
      store.registered[low] = { name: rawName, pass, color };
      saveStore();
    } else if (mode === 'login') {
      if (low === 'admin') return cb?.({ ok: false, err: 'Za Admin prijavu odaberi tab Admin.' });
      const reg = store.registered[low];
      if (!reg) return cb?.({ ok: false, err: 'Nadimak nije registriran.' });
      if (reg.pass !== pass) return cb?.({ ok: false, err: 'Pogrešna lozinka.' });
      finalColor = color || reg.color;
      reg.color = finalColor;
      saveStore();
    } else {
      if (low === 'admin' || store.registered[low]) {
        return cb?.({ ok: false, err: 'Ovaj nadimak je registriran — odaberi Prijava.' });
      }
      isGuest = true;
    }

    const userObj = {
      id: socket.id,
      name: rawName,
      color: finalColor,
      isAdmin,
      isGuest,
      token,
      statusState: 'online',
      statusText: ''
    };
    users.set(socket.id, userObj);
    broadcastUsers();
    io.emit('sys', `${isAdmin ? '👑 ' : ''}${rawName} je ušao/la u sobu.`);

    cb?.({
      ok: true,
      user: userObj,
      mainHistory,
      pinnedNotice: store.pinnedNotice || ''
    });
  });

  socket.on('resume', (payload, cb) => {
    const token = String(payload?.token || '');
    const name = String(payload?.name || '').trim();
    const low = name.toLowerCase();
    if (!token || !low) return cb?.({ ok: false });

    if (disconnectTimers.has(low)) {
      clearTimeout(disconnectTimers.get(low));
      disconnectTimers.delete(low);
    }

    let found = null;
    for (const [sid, u] of users.entries()) {
      if (u.name.toLowerCase() === low && u.token === token) {
        found = u;
        users.delete(sid);
        break;
      }
    }

    if (!found) return cb?.({ ok: false });
    found.id = socket.id;
    users.set(socket.id, found);
    broadcastUsers();
    cb?.({ ok: true, user: found, mainHistory, pinnedNotice: store.pinnedNotice || '' });
  });

  socket.on('explicitLogout', () => {
    const u = users.get(socket.id);
    if (u) removeUserSession(u, true);
  });

  socket.on('disconnect', () => {
    const u = users.get(socket.id);
    if (!u) return;
    const low = u.name.toLowerCase();
    if (disconnectTimers.has(low)) clearTimeout(disconnectTimers.get(low));
    const timer = setTimeout(() => {
      const current = Array.from(users.values()).find(x => x.name.toLowerCase() === low);
      if (current && current.id === u.id) {
        removeUserSession(current, true);
      }
    }, 300000); // 5 minuta zaštite za prebacivanje tabova na mobitelu
    disconnectTimers.set(low, timer);
  });

  socket.on('changeColor', color => {
    const u = users.get(socket.id);
    if (!u || typeof color !== 'string') return;
    u.color = color.slice(0, 20);
    const low = u.name.toLowerCase();
    if (store.registered[low]) {
      store.registered[low].color = u.color;
      saveStore();
    }
    broadcastUsers();
  });

  socket.on('updateStatus', data => {
    const u = users.get(socket.id);
    if (!u) return;
    const allowed = ['online', 'busy', 'away'];
    u.statusState = allowed.includes(data?.state) ? data.state : 'online';
    u.statusText = String(data?.text || '').trim().slice(0, 60);
    broadcastUsers();
  });

  socket.on('setPinnedNotice', text => {
    const u = users.get(socket.id);
    if (!u?.isAdmin) return;
    store.pinnedNotice = String(text || '').trim().slice(0, 220);
    saveStore();
    io.emit('pinnedNotice', store.pinnedNotice);
  });

  socket.on('pubMsg', payload => {
    const u = users.get(socket.id);
    if (!u) return;
    if (store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(socket.id, 'text', u.isAdmin)) return;

    const rawText = typeof payload === 'string' ? payload : String(payload?.text || '');
    const clean = rawText.trim().slice(0, 600);
    if (!clean) return;

    const replyTo = typeof payload === 'object' ? sanitizeReply(payload?.replyTo) : null;
    const msg = {
      msgId: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      time: getTimeStr(),
      ts: Date.now(),
      rawText: clean,
      html: formatTextHtml(clean),
      replyTo
    };
    pushHistory(mainHistory, msg);
    io.emit('pubMsg', msg);
  });

  socket.on('editMsg', data => {
    const u = users.get(socket.id);
    if (!u) return;
    const msgId = String(data?.msgId || '');
    const newText = String(data?.text || '').trim().slice(0, 600);
    if (!msgId || !newText) return;

    const target = mainHistory.find(m => m.msgId === msgId);
    if (!target || target.isMedia) return;
    if (target.from.toLowerCase() !== u.name.toLowerCase() && !u.isAdmin) return;
    if (!u.isAdmin && Date.now() - (target.ts || 0) > 65000) return;

    target.rawText = newText;
    target.html = formatTextHtml(newText) + ' <span class="edited-tag">(uređeno)</span>';
    io.emit('msgEdited', { msgId, html: target.html, rawText: newText });
  });

  socket.on('deleteMsg', data => {
    const u = users.get(socket.id);
    if (!u?.isAdmin) return;
    const msgId = String(data?.msgId || '');
    const idx = mainHistory.findIndex(m => m.msgId === msgId);
    if (idx !== -1) mainHistory.splice(idx, 1);
    io.emit('msgDeleted', { msgId });
  });

  socket.on('clearMain', () => {
    const u = users.get(socket.id);
    if (!u?.isAdmin) return;
    mainHistory.length = 0;
    io.emit('clearMain', u.name);
  });

  socket.on('getPvtHistory', (data, cb) => {
    const u = users.get(socket.id);
    if (!u) return cb?.({ history: [] });
    const partner = String(data?.partnerName || '').trim();
    if (!partner) return cb?.({ history: [] });
    const key = pvtKey(u.name, partner);
    cb?.({ history: pvtHistory.get(key) || [] });
  });

  socket.on('pvtMsg', payload => {
    const u = users.get(socket.id);
    if (!u) return;
    if (store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(socket.id, 'text', u.isAdmin)) return;

    const toName = String(payload?.toName || '').trim();
    const clean = String(payload?.text || '').trim().slice(0, 600);
    if (!toName || !clean) return;

    const replyTo = sanitizeReply(payload?.replyTo);
    const msg = {
      msgId: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      fromName: u.name,
      fromColor: u.color,
      fromAdmin: u.isAdmin,
      toName,
      time: getTimeStr(),
      rawText: clean,
      html: formatTextHtml(clean),
      replyTo
    };

    const key = pvtKey(u.name, toName);
    if (!pvtHistory.has(key)) pvtHistory.set(key, []);
    pushHistory(pvtHistory.get(key), msg);

    socket.emit('pvtMsg', msg);
    const target = Array.from(users.values()).find(x => x.name.toLowerCase() === toName.toLowerCase());
    if (target && target.id !== socket.id) {
      io.to(target.id).emit('pvtMsg', msg);
    }
  });

  socket.on('typing', data => {
    const u = users.get(socket.id);
    if (!u) return;
    const toName = String(data?.toName || '').trim().toLowerCase();
    const target = Array.from(users.values()).find(x => x.name.toLowerCase() === toName);
    if (target) io.to(target.id).emit('typing', { fromName: u.name });
  });

  socket.on('pubImg', data => {
    const u = users.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(socket.id, 'media', u.isAdmin)) return;
    const img = String(data?.img || '');
    if (!img.startsWith('data:image/') || img.length > 650000) return;

    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msg = { msgId, from: u.name, color: u.color, isAdmin: u.isAdmin, time: getTimeStr(), isMedia: true, rawText: '📷 Slika', html };
    pushHistory(mainHistory, msg);
    io.emit('pubMsg', msg);
  });

  socket.on('pvtImg', data => {
    const u = users.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(socket.id, 'media', u.isAdmin)) return;
    const toName = String(data?.toName || '').trim();
    const img = String(data?.img || '');
    if (!toName || !img.startsWith('data:image/') || img.length > 650000) return;

    const msgId = 'pimg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msg = { msgId, fromName: u.name, fromColor: u.color, fromAdmin: u.isAdmin, toName, time: getTimeStr(), isMedia: true, rawText: '📷 Slika', html };

    const key = pvtKey(u.name, toName);
    if (!pvtHistory.has(key)) pvtHistory.set(key, []);
    pushHistory(pvtHistory.get(key), msg);

    socket.emit('pvtMsg', msg);
    const target = Array.from(users.values()).find(x => x.name.toLowerCase() === toName.toLowerCase());
    if (target && target.id !== socket.id) io.to(target.id).emit('pvtMsg', msg);
  });

  socket.on('deleteImg', data => {
    const msgId = String(data?.msgId || '');
    if (!msgId) return;
    const targetMain = mainHistory.find(m => m.msgId === msgId);
    if (targetMain) targetMain.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
    io.emit('imgDeleted', { msgId });
  });

  socket.on('pubVoice', data => {
    const u = users.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(socket.id, 'media', u.isAdmin)) return;
    const audio = String(data?.audio || '');
    if (!audio.startsWith('data:audio/') || audio.length > 750000) return;

    const msgId = 'voc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msg = { msgId, from: u.name, color: u.color, isAdmin: u.isAdmin, time: getTimeStr(), isMedia: true, rawText: '🎤 Glasovna poruka', html };
    pushHistory(mainHistory, msg);
    io.emit('pubMsg', msg);
  });

  socket.on('pvtVoice', data => {
    const u = users.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(socket.id, 'media', u.isAdmin)) return;
    const toName = String(data?.toName || '').trim();
    const audio = String(data?.audio || '');
    if (!toName || !audio.startsWith('data:audio/') || audio.length > 750000) return;

    const msgId = 'pvoc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msg = { msgId, fromName: u.name, fromColor: u.color, fromAdmin: u.isAdmin, toName, time: getTimeStr(), isMedia: true, rawText: '🎤 Glasovna poruka', html };

    const key = pvtKey(u.name, toName);
    if (!pvtHistory.has(key)) pvtHistory.set(key, []);
    pushHistory(pvtHistory.get(key), msg);

    socket.emit('pvtMsg', msg);
    const target = Array.from(users.values()).find(x => x.name.toLowerCase() === toName.toLowerCase());
    if (target && target.id !== socket.id) io.to(target.id).emit('pvtMsg', msg);
  });

  socket.on('deleteVoice', data => {
    const msgId = String(data?.msgId || '');
    if (!msgId) return;
    const targetMain = mainHistory.find(m => m.msgId === msgId);
    if (targetMain) targetMain.html = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
    io.emit('voiceDeleted', { msgId });
  });

  socket.on('getAdminData', () => {
    const u = users.get(socket.id);
    if (!u?.isAdmin) return;
    socket.emit('adminData', {
      muted: store.muted,
      banned: store.banned,
      kicked: store.kicked,
      registered: Object.values(store.registered).map(r => r.name)
    });
  });

  socket.on('adminAction', data => {
    const u = users.get(socket.id);
    if (!u?.isAdmin) return;
    const type = data?.type;
    const name = String(data?.name || '').trim();
    const low = name.toLowerCase();
    if (!low || low === 'admin') return;

    if (type === 'mute') {
      if (!store.muted.includes(low)) store.muted.push(low);
    } else if (type === 'unmute') {
      store.muted = store.muted.filter(x => x !== low);
    } else if (type === 'ban') {
      if (!store.banned.includes(low)) store.banned.push(low);
      for (const [sid, target] of users.entries()) {
        if (target.name.toLowerCase() === low) {
          io.to(sid).emit('forceLogout', 'Admin vas je banovao iz chata.');
          users.delete(sid);
        }
      }
    } else if (type === 'unban') {
      store.banned = store.banned.filter(x => x !== low);
    } else if (type === 'kick') {
      if (!store.kicked.includes(low)) store.kicked.push(low);
      for (const [sid, target] of users.entries()) {
        if (target.name.toLowerCase() === low) {
          io.to(sid).emit('forceLogout', 'Admin vas je izbacio iz sobe.');
          users.delete(sid);
        }
      }
    } else if (type === 'unkick') {
      store.kicked = store.kicked.filter(x => x !== low);
    } else if (type === 'delReg') {
      delete store.registered[low];
    }

    saveStore();
    broadcastUsers();
    socket.emit('adminData', {
      muted: store.muted,
      banned: store.banned,
      kicked: store.kicked,
      registered: Object.values(store.registered).map(r => r.name)
    });
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Balkanci Chat v7.1.2 listening on port', PORT));
