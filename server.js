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

const users = {};        // socket.id -> { id, name, isAdmin, token, color, statusState, statusText }
let registered = {};     // lowercaseName -> { name, pass, color }
let banned = new Set();  // lowercaseName
const kicked = {};       // lowercaseName -> timestamp
const muted = {};        // lowercaseName -> timestamp
const graceTimers = {};  // token -> timeoutId

let mainHistory = [];    // zadnjih 100 poruka u glavnoj sobi
const pvtHistory = {};   // "ime1__ime2" -> zadnjih 100 poruka

function loadLocalData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (raw.registered) registered = raw.registered;
      if (Array.isArray(raw.banned)) banned = new Set(raw.banned);
    }
  } catch (e) {
    console.error('Greška pri učitavanju lokalnih podataka:', e.message);
  }
}

async function loadGistData() {
  if (!GIST_ID || !GITHUB_TOKEN) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: {
        Authorization: `token ${GITHUB_TOKEN}`,
        Accept: 'application/vnd.github.v3+json'
      }
    });
    if (!res.ok) return;
    const json = await res.json();
    const content = json?.files?.['chat-data.json']?.content;
    if (content) {
      const parsed = JSON.parse(content);
      if (parsed.registered) registered = parsed.registered;
      if (Array.isArray(parsed.banned)) banned = new Set(parsed.banned);
      fs.writeFileSync(DATA_FILE, JSON.stringify({ registered, banned: Array.from(banned) }, null, 2));
    }
  } catch (e) {
    console.error('Greška pri učitavanju Gista:', e.message);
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
          Authorization: `token ${GITHUB_TOKEN}`,
          Accept: 'application/vnd.github.v3+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          files: { 'chat-data.json': { content: payload } }
        })
      });
    } catch (e) {
      console.error('Greška pri spremanju Gista:', e.message);
    }
  }, 1500);
}

loadLocalData();
loadGistData();

const esc = s => String(s || '').replace(/[&<>"']/g, m => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[m]));

function extractYouTubeId(rawUrl) {
  try {
    const u = new URL(rawUrl.startsWith('http') ? rawUrl : 'https://' + rawUrl);
    const host = u.hostname.replace(/^www\.|^m\.|^music\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.slice(1).split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com') {
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      if (['embed', 'shorts', 'live'].includes(parts[0]) && /^[a-zA-Z0-9_-]{11}$/.test(parts[1])) {
        return parts[1];
      }
    }
  } catch (_) {}
  return null;
}

function formatMsg(rawText, msgId) {
  const urlPattern = /((?:https?:\/\/|www\.)[^\s<]+)/gi;
  const parts = String(rawText || '').split(urlPattern);

  const html = parts.map((part, idx) => {
    if (idx % 2 === 1) {
      const fullUrl = part.startsWith('http') ? part : 'https://' + part;
      const ytId = extractYouTubeId(fullUrl);
      if (ytId) {
        return `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${ytId}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe></div><button class="yt-pin" onclick="pinVideo('${ytId}')">📌 Mini-player (svira i u PVT)</button></div>`;
      }
      if (/\.(?:jpg|jpeg|png|gif|webp)(?:\?[^\s]*)?$/i.test(fullUrl)) {
        const safeUrl = esc(fullUrl);
        return `<div class="img-wrap" data-msgid="${msgId}"><img src="${safeUrl}" class="chat-img" onclick="openLightbox(this.src)" loading="lazy" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
      }
      const safeHref = esc(fullUrl);
      const safeLabel = esc(part);
      return `<a href="${safeHref}" class="chat-link" target="_blank" rel="noopener noreferrer">${safeLabel}</a>`;
    } else {
      let safe = esc(part);
      safe = safe.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');
      return safe;
    }
  }).join('');

  return html;
}

function pvtKey(nameA, nameB) {
  return [String(nameA || '').trim().toLowerCase(), String(nameB || '').trim().toLowerCase()].sort().join('__');
}

function pushMainHistory(msgObj) {
  mainHistory.push(msgObj);
  if (mainHistory.length > 100) mainHistory.shift();
}

function pushPvtHistory(nameA, nameB, msgObj) {
  const key = pvtKey(nameA, nameB);
  if (!pvtHistory[key]) pvtHistory[key] = [];
  pvtHistory[key].push(msgObj);
  if (pvtHistory[key].length > 100) pvtHistory[key].shift();
}

function broadcastUsers() {
  const list = Object.values(users).map(u => ({
    id: u.id,
    name: u.name,
    isAdmin: u.isAdmin,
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
    const pickedColor = (data?.color || '#3498db').trim();
    const token = data?.token || socket.id;

    if (!rawName || rawName.length > 20) return reply({ ok: false, err: 'Nadimak mora imati 1–20 znakova.' });
    const key = rawName.toLowerCase();

    if (banned.has(key)) return reply({ ok: false, err: 'Ovaj nadimak je banovan.' });
    if (kicked[key] && Date.now() < kicked[key]) return reply({ ok: false, err: 'Privremeno si izbačen (kick).' });

    let isAdmin = false;
    let finalColor = pickedColor;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return reply({ ok: false, err: 'Pogrešna admin lozinka!' });
      isAdmin = true;
    } else if (mode === 'register') {
      if (pass.length < 3) return reply({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      if (registered[key]) return reply({ ok: false, err: 'Nadimak je već registriran.' });
      registered[key] = { name: rawName, pass, color: pickedColor };
      saveData();
    } else if (mode === 'login') {
      if (!registered[key] || registered[key].pass !== pass) return reply({ ok: false, err: 'Pogrešan nadimak ili lozinka.' });
      if (data?.color) {
        registered[key].color = pickedColor;
        saveData();
      }
      finalColor = registered[key].color || pickedColor;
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

    users[socket.id] = {
      id: socket.id,
      name: rawName,
      isAdmin,
      token,
      color: finalColor,
      statusState: 'online',
      statusText: ''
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
      return reply({ ok: true, user: users[socket.id] });
    }
    reply({ ok: false });
  });

  socket.on('changeColor', color => {
    const u = users[socket.id];
    if (!u || typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) return;
    u.color = color;
    const key = u.name.toLowerCase();
    if (registered[key]) {
      registered[key].color = color;
      saveData();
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

  socket.on('getPvtHistory', (data, cb) => {
    const u = users[socket.id];
    const reply = res => { if (typeof cb === 'function') cb(res); };
    if (!u || !data?.partnerName) return reply({ history: [] });
    const key = pvtKey(u.name, data.partnerName);
    reply({ history: pvtHistory[key] || [] });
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
    pushMainHistory(msgObj);
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtMsg', data => {
    const u = users[socket.id];
    if (!u || !data?.text?.trim()) return;
    const targetName = (data.toName || '').trim();
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === targetName.toLowerCase());
    if (!target) return;

    const msgId = 'pm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color,
      toId: target.id, toName: target.name,
      html: formatMsg(data.text.trim(), msgId),
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    pushPvtHistory(u.name, target.name, payload);
    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
  });

  socket.on('pubImg', data => {
    const u = users[socket.id];
    const dataUrl = data?.img || data?.dataUrl;
    if (!u || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return;
    if (dataUrl.length > 900000) return socket.emit('sys', '⚠️ Slika je prevelika.');

    const key = u.name.toLowerCase();
    if (muted[key] && Date.now() < muted[key]) return socket.emit('sys', '🔇 Trenutno ste utišani (Mute).');

    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img src="${dataUrl}" class="chat-img" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msgObj = {
      msgId,
      from: u.name,
      isAdmin: u.isAdmin,
      color: u.color,
      html,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    pushMainHistory(msgObj);
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtImg', data => {
    const u = users[socket.id];
    const dataUrl = data?.img || data?.dataUrl;
    if (!u || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/') || dataUrl.length > 900000) return;

    const targetName = (data.toName || '').trim();
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === targetName.toLowerCase());
    if (!target) return;

    const msgId = 'pmi_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img src="${dataUrl}" class="chat-img" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color,
      toId: target.id, toName: target.name,
      html,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    pushPvtHistory(u.name, target.name, payload);
    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
  });

  socket.on('deleteImg', data => {
    const u = users[socket.id];
    if (!u || !data?.msgId) return;
    const replaceDeleted = arr => {
      if (!Array.isArray(arr)) return;
      const item = arr.find(m => m.msgId === data.msgId);
      if (item) item.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
    };

    if (data.room === 'main') {
      replaceDeleted(mainHistory);
      io.emit('imgDeleted', { msgId: data.msgId });
    } else {
      const key = pvtKey(u.name, data.toName);
      replaceDeleted(pvtHistory[key]);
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
    if (target && target.id !== socket.id) io.to(target.id).emit('typing', { fromName: u.name });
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
        delete users[current.id];
        io.emit('sys', `${esc(current.name)} je napustio/la sobu.`);
        broadcastUsers();
      }
      delete graceTimers[token];
    }, 45000);
  });
});

server.listen(PORT, () => console.log(`Balkanci Chat v6.5 radi na portu ${PORT}`));
