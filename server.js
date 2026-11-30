const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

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

let state = {
  registered: {}, // nameLower -> { name, pass, color }
  banned: [],     // [nameLower]
  muted: [],      // [nameLower]
  kicked: [],     // [nameLower]
  pinnedNotice: ''
};

async function loadData() {
  try {
    if (GIST_ID && GIST_TOKEN) {
      const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        headers: {
          'Authorization': `Bearer ${GIST_TOKEN}`,
          'Accept': 'application/vnd.github+json'
        }
      });
      if (res.ok) {
        const json = await res.json();
        const raw = json.files && json.files['chat-data.json'] && json.files['chat-data.json'].content;
        if (raw) {
          const parsed = JSON.parse(raw);
          state = { ...state, ...parsed };
          return;
        }
      }
    }
  } catch (e) {
    console.error('Gist load err:', e.message);
  }
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      state = { ...state, ...parsed };
    }
  } catch (e) {
    console.error('File load err:', e.message);
  }
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2), 'utf8');
    } catch (e) {}
    if (GIST_ID && GIST_TOKEN) {
      try {
        await fetch(`https://api.github.com/gists/${GIST_ID}`, {
          method: 'PATCH',
          headers: {
            'Authorization': `Bearer ${GIST_TOKEN}`,
            'Accept': 'application/vnd.github+json',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            files: {
              'chat-data.json': { content: JSON.stringify(state, null, 2) }
            }
          })
        });
      } catch (e) {
        console.error('Gist save err:', e.message);
      }
    }
  }, 800);
}

// Statičke rute bez keširanja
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
  res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#1e1e2e"/><text x="64" y="82" font-size="68" text-anchor="middle">💬</text></svg>`);
});

// Memorija chata
let mainHistory = []; // max 100
const pvtHistory = new Map(); // pairKey -> [messages] (max 100)
const users = new Map(); // socket.id -> userObj
const detachedSessions = new Map(); // token -> { userObj, timer }
const floodMap = new Map(); // nameLower -> { lastText, lastMedia }

function getPairKey(a, b) {
  return [String(a).toLowerCase(), String(b).toLowerCase()].sort().join('::');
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

function nowTime() {
  return new Date().toLocaleTimeString('hr-HR', {
    timeZone: 'Europe/Zagreb',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function escHtml(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function extractYtId(url) {
  const m = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function formatMessageHtml(rawText) {
  const escaped = escHtml(rawText);
  let ytEmbed = '';
  const urlRegex = /(https?:\/\/[^\s<]+)/g;

  const linked = escaped.replace(urlRegex, url => {
    const cleanUrl = url.replace(/&amp;/g, '&');
    const ytId = extractYtId(cleanUrl);
    if (ytId && !ytEmbed) {
      ytEmbed = `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${ytId}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div><button class="yt-pin" onclick="pinVideo('${ytId}')">📌 Otvori u mini-playeru</button></div>`;
    }
    return `<a class="chat-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });

  const withMentions = linked.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');
  return withMentions + ytEmbed;
}

function sanitizeReply(reply) {
  if (!reply || typeof reply !== 'object') return null;
  const from = String(reply.from || '').trim().slice(0, 20);
  const text = String(reply.text || '').trim().slice(0, 120);
  if (!from) return null;
  return { from, text: text || 'Poruka' };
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

function broadcastUsers() {
  const list = Array.from(users.values()).map(u => ({
    id: u.id,
    name: u.name,
    color: u.color,
    isAdmin: u.isAdmin,
    isGuest: u.isGuest,
    isMuted: state.muted.includes(u.name.toLowerCase()),
    statusState: u.statusState || 'online',
    statusText: u.statusText || ''
  }));
  io.emit('userList', list);
}

function pushMainHistory(msg) {
  mainHistory.push(msg);
  if (mainHistory.length > 100) mainHistory = mainHistory.slice(-100);
}

function pushPvtHistory(a, b, msg) {
  const key = getPairKey(a, b);
  const arr = pvtHistory.get(key) || [];
  arr.push(msg);
  if (arr.length > 100) arr.splice(0, arr.length - 100);
  pvtHistory.set(key, arr);
}

io.on('connection', socket => {
  socket.on('join', (payload, cb) => {
    try {
      const mode = payload?.mode || 'guest';
      const rawName = String(payload?.name || '').trim();
      const pass = String(payload?.pass || '').trim();
      const color = String(payload?.color || '#3498db').trim();
      const token = String(payload?.token || '').trim();

      if (!rawName || rawName.length < 1 || rawName.length > 20) {
        return cb?.({ ok: false, err: 'Nadimak mora imati između 1 i 20 znakova.' });
      }
      if (!/^[a-zA-Z0-9čćžšđČĆŽŠĐ _-]+$/.test(rawName)) {
        return cb?.({ ok: false, err: 'Nadimak sadrži nedozvoljene znakove.' });
      }

      const low = rawName.toLowerCase();
      if (state.banned.includes(low)) {
        return cb?.({ ok: false, err: 'Ovaj nadimak je banovan sa chata.' });
      }
      if (state.kicked.includes(low)) {
        return cb?.({ ok: false, err: 'Privremeno ste izbačeni iz sobe.' });
      }

      // Provjeri je li netko već online pod istim imenom
      for (const [sid, u] of users.entries()) {
        if (u.name.toLowerCase() === low) {
          if (u.token && token && u.token === token) {
            users.delete(sid);
          } else {
            return cb?.({ ok: false, err: 'Korisnik s tim nadimkom je već u sobi.' });
          }
        }
      }

      if (detachedSessions.has(token)) {
        clearTimeout(detachedSessions.get(token).timer);
        detachedSessions.delete(token);
      }

      let isAdmin = false;
      let isGuest = false;
      let finalColor = color;

      if (mode === 'admin') {
        if (pass !== ADMIN_PASS) {
          return cb?.({ ok: false, err: 'Pogrešna admin lozinka.' });
        }
        isAdmin = true;
        finalColor = color || '#f9e2af';
      } else if (mode === 'register') {
        if (low === 'admin') return cb?.({ ok: false, err: 'Nadimak Admin je rezerviran.' });
        if (state.registered[low]) return cb?.({ ok: false, err: 'Nadimak je već registriran.' });
        if (pass.length < 3) return cb?.({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
        state.registered[low] = { name: rawName, pass, color: finalColor };
        scheduleSave();
      } else if (mode === 'login') {
        const reg = state.registered[low];
        if (!reg) return cb?.({ ok: false, err: 'Nadimak nije registriran.' });
        if (reg.pass !== pass) return cb?.({ ok: false, err: 'Pogrešna lozinka.' });
        finalColor = reg.color || finalColor;
      } else {
        if (low === 'admin' || state.registered[low]) {
          return cb?.({ ok: false, err: 'Taj nadimak je registriran. Odaberite drugi ili se prijavite.' });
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

      cb?.({
        ok: true,
        user: userObj,
        mainHistory,
        pinnedNotice: state.pinnedNotice || ''
      });

      io.emit('sys', `${isAdmin ? '👑 ' : ''}${rawName} je ušao/la u sobu.`);
      broadcastUsers();
    } catch (e) {
      cb?.({ ok: false, err: 'Greška na serveru.' });
    }
  });

  socket.on('resume', (payload, cb) => {
    const token = String(payload?.token || '').trim();
    const name = String(payload?.name || '').trim();
    if (!token || !name) return cb?.({ ok: false });

    const existing = Array.from(users.values()).find(u => u.token === token && u.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      users.delete(existing.id);
      existing.id = socket.id;
      users.set(socket.id, existing);
      broadcastUsers();
      return cb?.({ ok: true, user: existing, mainHistory, pinnedNotice: state.pinnedNotice || '' });
    }

    const det = detachedSessions.get(token);
    if (det && det.userObj.name.toLowerCase() === name.toLowerCase()) {
      clearTimeout(det.timer);
      detachedSessions.delete(token);
      det.userObj.id = socket.id;
      users.set(socket.id, det.userObj);
      broadcastUsers();
      return cb?.({ ok: true, user: det.userObj, mainHistory, pinnedNotice: state.pinnedNotice || '' });
    }
    cb?.({ ok: false });
  });

  socket.on('explicitLogout', () => {
    const u = users.get(socket.id);
    if (!u) return;
    users.delete(socket.id);
    if (u.token && detachedSessions.has(u.token)) {
      clearTimeout(detachedSessions.get(u.token).timer);
      detachedSessions.delete(u.token);
    }
    if (u.isGuest) purgeGuestPvt(u.name);
    io.emit('sys', `${u.name} se odjavio/la.`);
    broadcastUsers();
  });

  socket.on('disconnect', () => {
    const u = users.get(socket.id);
    if (!u) return;
    users.delete(socket.id);

    if (u.token) {
      const timer = setTimeout(() => {
        detachedSessions.delete(u.token);
        if (u.isGuest) purgeGuestPvt(u.name);
        io.emit('sys', `${u.name} je napustio/la sobu.`);
        broadcastUsers();
      }, 300000); // 5 min zaštita za tab na mobitelu
      detachedSessions.set(u.token, { userObj: u, timer });
    } else {
      if (u.isGuest) purgeGuestPvt(u.name);
      io.emit('sys', `${u.name} je napustio/la sobu.`);
      broadcastUsers();
    }
  });

  socket.on('getPvtHistory', (payload, cb) => {
    const u = users.get(socket.id);
    const partner = String(payload?.partnerName || '').trim();
    if (!u || !partner) return cb?.({ history: [] });
    const key = getPairKey(u.name, partner);
    cb?.({ history: pvtHistory.get(key) || [] });
  });

  socket.on('changeColor', color => {
    const u = users.get(socket.id);
    if (!u || typeof color !== 'string') return;
    u.color = color;
    const low = u.name.toLowerCase();
    if (state.registered[low]) {
      state.registered[low].color = color;
      scheduleSave();
    }
    broadcastUsers();
  });

  socket.on('updateStatus', payload => {
    const u = users.get(socket.id);
    if (!u) return;
    const allowed = ['online', 'busy', 'away'];
    u.statusState = allowed.includes(payload?.state) ? payload.state : 'online';
    u.statusText = String(payload?.text || '').trim().slice(0, 60);
    broadcastUsers();
  });

  socket.on('typing', payload => {
    const u = users.get(socket.id);
    const toName = String(payload?.toName || '').trim().toLowerCase();
    if (!u || !toName) return;
    for (const target of users.values()) {
      if (target.name.toLowerCase() === toName) {
        io.to(target.id).emit('typing', { fromName: u.name });
      }
    }
  });

  // JAVNE PORUKE
  socket.on('pubMsg', payload => {
    const u = users.get(socket.id);
    if (!u) return;
    if (state.muted.includes(u.name.toLowerCase())) {
      return socket.emit('sys', '🔇 Utišani ste i ne možete slati poruke.');
    }
    if (!checkFlood(u, false)) return;

    const rawText = typeof payload === 'string' ? payload : String(payload?.text || '');
    const cleanText = rawText.trim().slice(0, 1000);
    if (!cleanText) return;

    const replyTo = typeof payload === 'object' ? sanitizeReply(payload?.replyTo) : null;
    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

    const msgObj = {
      msgId,
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      time: nowTime(),
      ts: Date.now(),
      rawText: cleanText,
      html: formatMessageHtml(cleanText),
      replyTo,
      edited: false
    };

    pushMainHistory(msgObj);
    io.emit('pubMsg', msgObj);
  });

  // UREĐIVANJE VLASTITE PORUKE (do 60s)
  socket.on('editMsg', payload => {
    const u = users.get(socket.id);
    if (!u) return;
    const msgId = String(payload?.msgId || '');
    const newText = String(payload?.newText || '').trim().slice(0, 1000);
    if (!msgId || !newText) return;

    const found = mainHistory.find(m => m.msgId === msgId);
    if (!found) return;
    if (found.from.toLowerCase() !== u.name.toLowerCase() && !u.isAdmin) return;
    if (Date.now() - (found.ts || 0) > 65000 && !u.isAdmin) return;

    found.rawText = newText;
    found.html = formatMessageHtml(newText);
    found.edited = true;
    io.emit('msgEdited', { msgId, html: found.html, rawText: found.rawText });
  });

  // PRIVATNE PORUKE
  socket.on('pvtMsg', payload => {
    const u = users.get(socket.id);
    if (!u) return;
    if (state.muted.includes(u.name.toLowerCase())) {
      return socket.emit('sys', '🔇 Utišani ste i ne možete slati poruke.');
    }
    if (!checkFlood(u, false)) return;

    const toName = String(payload?.toName || '').trim();
    const cleanText = String(payload?.text || '').trim().slice(0, 1000);
    if (!toName || !cleanText) return;

    const replyTo = sanitizeReply(payload?.replyTo);
    const msgId = 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

    const msgObj = {
      msgId,
      fromName: u.name,
      fromColor: u.color,
      fromAdmin: u.isAdmin,
      toName,
      time: nowTime(),
      rawText: cleanText,
      html: formatMessageHtml(cleanText),
      replyTo
    };

    pushPvtHistory(u.name, toName, msgObj);
    socket.emit('pvtMsg', msgObj);

    for (const target of users.values()) {
      if (target.name.toLowerCase() === toName.toLowerCase() && target.id !== socket.id) {
        io.to(target.id).emit('pvtMsg', msgObj);
      }
    }
  });

  // SLIKE
  socket.on('pubImg', payload => {
    const u = users.get(socket.id);
    if (!u || state.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(u, true)) return;
    const img = String(payload?.img || '');
    if (!img.startsWith('data:image/')) return;

    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msgObj = {
      msgId,
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      time: nowTime(),
      rawText: '📷 Slika',
      html
    };
    pushMainHistory(msgObj);
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtImg', payload => {
    const u = users.get(socket.id);
    if (!u || state.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(u, true)) return;
    const toName = String(payload?.toName || '').trim();
    const img = String(payload?.img || '');
    if (!toName || !img.startsWith('data:image/')) return;

    const msgId = 'pimg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msgObj = {
      msgId,
      fromName: u.name,
      fromColor: u.color,
      fromAdmin: u.isAdmin,
      toName,
      time: nowTime(),
      rawText: '📷 Slika',
      html
    };
    pushPvtHistory(u.name, toName, msgObj);
    socket.emit('pvtMsg', msgObj);
    for (const target of users.values()) {
      if (target.name.toLowerCase() === toName.toLowerCase() && target.id !== socket.id) {
        io.to(target.id).emit('pvtMsg', msgObj);
      }
    }
  });

  // GLASOVNE PORUKE
  socket.on('pubVoice', payload => {
    const u = users.get(socket.id);
    if (!u || state.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(u, true)) return;
    const audio = String(payload?.audio || '');
    if (!audio.startsWith('data:audio/')) return;

    const msgId = 'aud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msgObj = {
      msgId,
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      time: nowTime(),
      rawText: '🎤 Glasovna poruka',
      html
    };
    pushMainHistory(msgObj);
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtVoice', payload => {
    const u = users.get(socket.id);
    if (!u || state.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(u, true)) return;
    const toName = String(payload?.toName || '').trim();
    const audio = String(payload?.audio || '');
    if (!toName || !audio.startsWith('data:audio/')) return;

    const msgId = 'paud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msgObj = {
      msgId,
      fromName: u.name,
      fromColor: u.color,
      fromAdmin: u.isAdmin,
      toName,
      time: nowTime(),
      rawText: '🎤 Glasovna poruka',
      html
    };
    pushPvtHistory(u.name, toName, msgObj);
    socket.emit('pvtMsg', msgObj);
    for (const target of users.values()) {
      if (target.name.toLowerCase() === toName.toLowerCase() && target.id !== socket.id) {
        io.to(target.id).emit('pvtMsg', msgObj);
      }
    }
  });

  // BRISANJE SLIKA, SNIMKI I PORUKA
  socket.on('deleteImg', payload => {
    const u = users.get(socket.id);
    const msgId = String(payload?.msgId || '');
    if (!u || !msgId) return;
    if (payload?.room === 'main') {
      const m = mainHistory.find(x => x.msgId === msgId);
      if (m && (u.isAdmin || m.from.toLowerCase() === u.name.toLowerCase())) {
        m.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
        io.emit('imgDeleted', { msgId });
      }
    } else {
      io.emit('imgDeleted', { msgId });
    }
  });

  socket.on('deleteVoice', payload => {
    const u = users.get(socket.id);
    const msgId = String(payload?.msgId || '');
    if (!u || !msgId) return;
    if (payload?.room === 'main') {
      const m = mainHistory.find(x => x.msgId === msgId);
      if (m && (u.isAdmin || m.from.toLowerCase() === u.name.toLowerCase())) {
        m.html = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
        io.emit('voiceDeleted', { msgId });
      }
    } else {
      io.emit('voiceDeleted', { msgId });
    }
  });

  socket.on('deleteMsg', payload => {
    const u = users.get(socket.id);
    if (!u || !u.isAdmin) return;
    const msgId = String(payload?.msgId || '');
    mainHistory = mainHistory.filter(m => m.msgId !== msgId);
    io.emit('msgDeleted', { msgId });
  });

  socket.on('clearMain', () => {
    const u = users.get(socket.id);
    if (!u || !u.isAdmin) return;
    mainHistory = [];
    io.emit('clearMain', u.name);
  });

  // PRIKVAČENA OBAVIJEST ADMINA
  socket.on('setPinnedNotice', payload => {
    const u = users.get(socket.id);
    if (!u || !u.isAdmin) return;
    const text = String(payload?.text || '').trim().slice(0, 220);
    state.pinnedNotice = text;
    scheduleSave();
    io.emit('pinnedNotice', { text, by: u.name });
  });

  // ADMIN AKCIJE
  socket.on('getAdminData', () => {
    const u = users.get(socket.id);
    if (!u || !u.isAdmin) return;
    socket.emit('adminData', {
      muted: state.muted,
      banned: state.banned,
      kicked: state.kicked,
      registered: Object.values(state.registered).map(r => r.name)
    });
  });

  socket.on('adminAction', payload => {
    const u = users.get(socket.id);
    if (!u || !u.isAdmin) return;
    const type = payload?.type;
    const name = String(payload?.name || '').trim();
    const low = name.toLowerCase();
    if (!low || low === u.name.toLowerCase()) return;

    if (type === 'mute') {
      if (!state.muted.includes(low)) state.muted.push(low);
      io.emit('sys', `🔇 Admin 👑 ${u.name} je utišao/la korisnika ${name}.`);
    } else if (type === 'unmute') {
      state.muted = state.muted.filter(x => x !== low);
      io.emit('sys', `🔊 Admin 👑 ${u.name} je uklonio/la utišavanje za ${name}.`);
    } else if (type === 'kick') {
      if (!state.kicked.includes(low)) state.kicked.push(low);
      for (const [sid, target] of users.entries()) {
        if (target.name.toLowerCase() === low) {
          io.to(sid).emit('forceLogout', `Izbačeni ste iz sobe od strane Admina (${u.name}).`);
          users.delete(sid);
        }
      }
      io.emit('sys', `👢 Admin 👑 ${u.name} je izbacio/la korisnika ${name}.`);
    } else if (type === 'unkick') {
      state.kicked = state.kicked.filter(x => x !== low);
    } else if (type === 'ban') {
      if (!state.banned.includes(low)) state.banned.push(low);
      for (const [sid, target] of users.entries()) {
        if (target.name.toLowerCase() === low) {
          io.to(sid).emit('forceLogout', `Banovani ste sa chata od strane Admina (${u.name}).`);
          users.delete(sid);
        }
      }
      io.emit('sys', `⛔ Admin 👑 ${u.name} je banovao/la korisnika ${name}.`);
    } else if (type === 'unban') {
      state.banned = state.banned.filter(x => x !== low);
    } else if (type === 'delReg') {
      delete state.registered[low];
    }

    scheduleSave();
    broadcastUsers();
    socket.emit('adminData', {
      muted: state.muted,
      banned: state.banned,
      kicked: state.kicked,
      registered: Object.values(state.registered).map(r => r.name)
    });
  });
});

loadData().then(() => {
  server.listen(PORT, () => {
    console.log(`Balkanci Chat v7.1 radi na portu ${PORT}`);
  });
});
