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
const GIST_ID = process.env.GIST_ID || '';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const DATA_FILE = path.join(__dirname, 'chat-data.json');

app.get('/ping', (req, res) => res.send('OK'));

app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'index.html'));
});

const users = {};          // socket.id -> { id, name, isAdmin, token, color, statusType, statusText }
let registered = {};       // lowercaseName -> { name, pass, color, statusType, statusText }
let banned = new Set();    // lowercaseName
const kicked = {};         // lowercaseName -> timestamp
const muted = {};          // lowercaseName -> timestamp
const graceTimers = {};    // token -> timeoutId

// Memorija zadnjih 100 poruka
let mainHistory = [];      // max 100
const pvtHistory = {};     // pairKey -> [max 100]

const ALLOWED_COLORS = [
  '#ff3b30', '#2ecc71', '#3498db', '#f1c40f', '#ff8c00', '#9b59b6',
  '#ff4da6', '#00d2d3', '#ffffff', '#27ae60', '#f38ba8', '#89b4fa',
  '#f9e2af', '#a6e3a1', '#fab387', '#cba6f7', '#94e2d5', '#bac2de'
];

const VALID_STATUS_TYPES = ['online', 'busy', 'away'];

function cleanColor(c) {
  return ALLOWED_COLORS.includes(c) ? c : '#89b4fa';
}

function cleanStatusType(t) {
  return VALID_STATUS_TYPES.includes(t) ? t : 'online';
}

function cleanStatusText(txt) {
  return String(txt || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
}

function getPairKey(a, b) {
  return [String(a || '').toLowerCase(), String(b || '').toLowerCase()].sort().join('__');
}

// Ucitavanje trajnih podataka
async function loadPersistentData() {
  try {
    if (GIST_ID && GITHUB_TOKEN) {
      const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        headers: {
          'Authorization': `Bearer ${GITHUB_TOKEN}`,
          'Accept': 'application/vnd.github+json',
          'User-Agent': 'balkanci-chat'
        }
      });
      if (res.ok) {
        const gist = await res.json();
        const content = gist.files?.['chat-data.json']?.content;
        if (content) {
          const parsed = JSON.parse(content);
          registered = parsed.registered || {};
          banned = new Set(parsed.banned || []);
          console.log('Podaci ucitani iz GitHub Gista.');
          return;
        }
      }
    }
  } catch (err) {
    console.error('Greska kod ucitavanja Gista:', err.message);
  }

  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      registered = parsed.registered || {};
      banned = new Set(parsed.banned || []);
      console.log('Podaci ucitani iz lokalnog chat-data.json.');
    }
  } catch (err) {
    console.error('Greska kod lokalnog ucitavanja:', err.message);
  }
}

let saveTimeout = null;
function scheduleSaveData() {
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(async () => {
    const payload = JSON.stringify({
      registered,
      banned: Array.from(banned)
    }, null, 2);

    try {
      fs.writeFileSync(DATA_FILE, payload, 'utf8');
    } catch (_) {}

    if (GIST_ID && GITHUB_TOKEN) {
      try {
        await fetch(`https://api.github.com/gists/${GIST_ID}`, {
          method: 'PATCH',
          headers: {
            'Authorization': `Bearer ${GITHUB_TOKEN}`,
            'Accept': 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'User-Agent': 'balkanci-chat'
          },
          body: JSON.stringify({
            files: {
              'chat-data.json': { content: payload }
            }
          })
        });
      } catch (err) {
        console.error('Greska kod spremanja Gista:', err.message);
      }
    }
  }, 800);
}

const esc = s => String(s || '').replace(/[&<>"']/g, m => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[m]));

function extractYouTubeId(rawUrl) {
  const m = rawUrl.match(/(?:youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function formatMsg(rawText, msgId) {
  const urlPattern = /((?:https?:\/\/|www\.)[^\s<]+)/gi;
  let result = '';
  let lastIdx = 0;
  let match;

  while ((match = urlPattern.exec(rawText)) !== null) {
    const before = rawText.slice(lastIdx, match.index);
    result += esc(before);

    let rawUrl = match[0];
    let trailing = '';
    while (/[.,!?;:)]$/.test(rawUrl) && !rawUrl.endsWith(')')) {
      trailing = rawUrl.slice(-1) + trailing;
      rawUrl = rawUrl.slice(0, -1);
    }

    const fullHref = rawUrl.startsWith('http') ? rawUrl : 'https://' + rawUrl;
    const ytId = extractYouTubeId(fullHref);

    if (ytId) {
      result += `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${ytId}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe></div><button class="yt-pin" onclick="pinVideo('${ytId}')">📌 Mini-player (svira i u PVT)</button></div>`;
    } else if (/\.(?:jpg|jpeg|png|gif|webp)(?:\?[^\s]*)?$/i.test(fullHref)) {
      result += `<div class="img-wrap" data-msgid="${msgId}"><img src="${esc(fullHref)}" class="chat-img" onclick="openLightbox(this.src)" loading="lazy" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    } else {
      result += `<a href="${esc(fullHref)}" class="chat-link" target="_blank" rel="noopener noreferrer">${esc(rawUrl)}</a>`;
    }

    result += esc(trailing);
    lastIdx = match.index + match[0].length;
  }

  result += esc(rawText.slice(lastIdx));

  result = result.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');
  return result;
}

function broadcastUsers() {
  const list = Object.values(users).map(u => ({
    id: u.id,
    name: u.name,
    isAdmin: u.isAdmin,
    color: u.color || '#89b4fa',
    statusType: u.statusType || 'online',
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
    const token = data?.token || socket.id;
    let color = cleanColor(data?.color);
    let statusType = cleanStatusType(data?.statusType);
    let statusText = cleanStatusText(data?.statusText);

    if (!rawName || rawName.length > 20) return reply({ ok: false, err: 'Nadimak mora imati 1–20 znakova.' });
    const key = rawName.toLowerCase();

    if (banned.has(key)) return reply({ ok: false, err: 'Ovaj nadimak je banovan.' });
    if (kicked[key] && Date.now() < kicked[key]) return reply({ ok: false, err: 'Privremeno si izbačen (kick).' });

    let isAdmin = false;
    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return reply({ ok: false, err: 'Pogrešna admin lozinka!' });
      isAdmin = true;
      if (!data?.color) color = '#f9e2af';
    } else if (mode === 'register') {
      if (pass.length < 3) return reply({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      if (registered[key]) return reply({ ok: false, err: 'Nadimak je već registriran.' });
      registered[key] = { name: rawName, pass, color, statusType, statusText };
      scheduleSaveData();
    } else if (mode === 'login') {
      if (!registered[key] || registered[key].pass !== pass) return reply({ ok: false, err: 'Pogrešan nadimak ili lozinka.' });
      if (data?.color) {
        registered[key].color = color;
      } else if (registered[key].color) {
        color = cleanColor(registered[key].color);
      }
      if (data?.statusType) registered[key].statusType = statusType;
      else if (registered[key].statusType) statusType = cleanStatusType(registered[key].statusType);
      if (typeof data?.statusText === 'string' && data.statusText.trim()) registered[key].statusText = statusText;
      else if (registered[key].statusText) statusText = cleanStatusText(registered[key].statusText);
      scheduleSaveData();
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

    users[socket.id] = { id: socket.id, name: rawName, isAdmin, token, color, statusType, statusText };

    // Prikupi PVT povijest ovog korisnika (zadnjih 100 po razgovoru)
    const userPvtHistories = {};
    const prefix1 = key + '__';
    const suffix2 = '__' + key;
    for (const [pairKey, msgs] of Object.entries(pvtHistory)) {
      if (pairKey.startsWith(prefix1) || pairKey.endsWith(suffix2)) {
        userPvtHistories[pairKey] = msgs;
      }
    }

    reply({
      ok: true,
      user: users[socket.id],
      mainHistory,
      pvtHistories: userPvtHistories
    });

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
      return reply({ ok: true, user: users[socket.id] });
    }
    reply({ ok: false });
  });

  socket.on('changeColor', newColor => {
    const u = users[socket.id];
    if (!u) return;
    const valid = cleanColor(newColor);
    u.color = valid;
    const key = u.name.toLowerCase();
    if (registered[key]) {
      registered[key].color = valid;
      scheduleSaveData();
    }
    broadcastUsers();
    socket.emit('colorUpdated', valid);
  });

  socket.on('updateStatus', data => {
    const u = users[socket.id];
    if (!u) return;
    if (data?.statusType) u.statusType = cleanStatusType(data.statusType);
    if (typeof data?.statusText === 'string') u.statusText = cleanStatusText(data.statusText);

    const key = u.name.toLowerCase();
    if (registered[key]) {
      registered[key].statusType = u.statusType;
      registered[key].statusText = u.statusText;
      scheduleSaveData();
    }
    broadcastUsers();
    socket.emit('statusUpdated', { statusType: u.statusType, statusText: u.statusText });
  });

  socket.on('pubMsg', text => {
    const u = users[socket.id];
    if (!u || !text || !text.trim()) return;
    const key = u.name.toLowerCase();
    if (muted[key] && Date.now() < muted[key]) return socket.emit('sys', '🔇 Trenutno ste utišani (Mute).');

    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      from: u.name,
      isAdmin: u.isAdmin,
      color: u.color || '#89b4fa',
      html: formatMsg(text.trim(), msgId),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };

    mainHistory.push(payload);
    if (mainHistory.length > 100) mainHistory.shift();

    io.emit('pubMsg', payload);
  });

  socket.on('pvtMsg', data => {
    const u = users[socket.id];
    if (!u || !data?.text?.trim()) return;
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
    if (!target) return;

    const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color || '#89b4fa',
      toId: target.id, toName: target.name,
      html: formatMsg(data.text.trim(), msgId),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };

    const pairKey = getPairKey(u.name, target.name);
    if (!pvtHistory[pairKey]) pvtHistory[pairKey] = [];
    pvtHistory[pairKey].push(payload);
    if (pvtHistory[pairKey].length > 100) pvtHistory[pairKey].shift();

    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
  });

  function handleIncomingImage(data, cb) {
    const reply = res => { if (typeof cb === 'function') cb(res); };
    const u = users[socket.id];
    const imgData = data?.img || data?.dataUrl;
    if (!u || !imgData || typeof imgData !== 'string' || !imgData.startsWith('data:image/')) {
      return reply({ ok: false, err: 'Neispravna slika.' });
    }
    if (imgData.length > 2500000) {
      socket.emit('sys', '⚠️ Slika je prevelika.');
      return reply({ ok: false, err: 'Slika je prevelika.' });
    }

    const key = u.name.toLowerCase();
    const isPvt = data?.room === 'pvt' || Boolean(data?.toName) || Boolean(data?.toId);

    if (!isPvt && muted[key] && Date.now() < muted[key]) {
      socket.emit('sys', '🔇 Trenutno ste utišani (Mute).');
      return reply({ ok: false, err: 'Utišani ste.' });
    }

    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img src="${imgData}" class="chat-img" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const time = new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' });

    if (!isPvt) {
      const payload = { msgId, from: u.name, isAdmin: u.isAdmin, color: u.color || '#89b4fa', html, time };
      mainHistory.push(payload);
      if (mainHistory.length > 100) mainHistory.shift();
      io.emit('pubMsg', payload);
    } else {
      const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
      if (!target) return reply({ ok: false, err: 'Korisnik nije online.' });
      const payload = { msgId, fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color || '#89b4fa', toId: target.id, toName: target.name, html, time };
      const pairKey = getPairKey(u.name, target.name);
      if (!pvtHistory[pairKey]) pvtHistory[pairKey] = [];
      pvtHistory[pairKey].push(payload);
      if (pvtHistory[pairKey].length > 100) pvtHistory[pairKey].shift();

      socket.emit('pvtMsg', payload);
      if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
    }
    reply({ ok: true });
  }

  socket.on('sendImg', handleIncomingImage);
  socket.on('pubImg', (data, cb) => handleIncomingImage({ ...data, room: 'main' }, cb));
  socket.on('pvtImg', (data, cb) => handleIncomingImage({ ...data, room: 'pvt' }, cb));

  socket.on('deleteImg', data => {
    const u = users[socket.id];
    if (!u || !data?.msgId) return;

    // Azuriraj u povijesti
    mainHistory.forEach(m => {
      if (m.msgId === data.msgId) m.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
    });
    for (const msgs of Object.values(pvtHistory)) {
      msgs.forEach(m => {
        if (m.msgId === data.msgId) m.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
      });
    }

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
    if (data.type === 'clearRoom') {
      mainHistory = [];
      io.emit('clearMain', u.name);
      return;
    }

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
      scheduleSaveData();
      const t = Object.values(users).find(x => x.name.toLowerCase() === key);
      if (t) { io.to(t.id).emit('forceLogout', 'Banovani ste sa chata.'); delete users[t.id]; }
      io.emit('sys', `Admin je banovao korisnika ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'unban') {
      banned.delete(key);
      scheduleSaveData();
    } else if (data.type === 'delReg') {
      delete registered[key];
      scheduleSaveData();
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

loadPersistentData().then(() => {
  server.listen(PORT, () => console.log(`Balkanci Chat v6.4 radi na portu ${PORT}`));
});
