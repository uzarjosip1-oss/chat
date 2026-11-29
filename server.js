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

const VALID_COLORS = new Set([
  '#ff3b30', '#2ecc71', '#3498db', '#f1c40f', '#ff8c00', '#9b59b6',
  '#ff4da6', '#00d2d3', '#ffffff', '#27ae60', '#f38ba8', '#89b4fa',
  '#f9e2af', '#a6e3a1', '#fab387', '#cba6f7', '#94e2d5', '#bac2de'
]);

const cleanColor = (c, isAdmin = false) => {
  if (VALID_COLORS.has(c)) return c;
  return isAdmin ? '#f9e2af' : '#89b4fa';
};

let store = {
  registered: {}, // lowercaseName -> { name, pass, color }
  banned: [],     // array of lowercaseName
  adminColor: '#f9e2af'
};

function loadLocal() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (raw && typeof raw === 'object') {
        store.registered = raw.registered || {};
        store.banned = Array.isArray(raw.banned) ? raw.banned : [];
        if (raw.adminColor) store.adminColor = cleanColor(raw.adminColor, true);
      }
    }
  } catch (e) {
    console.error('Greska pri ucitavanju lokalnih podataka:', e.message);
  }
}

async function loadFromGist() {
  if (!GIST_ID || !GITHUB_TOKEN) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: {
        'Authorization': `token ${GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'BalkanciChat'
      }
    });
    if (!res.ok) return;
    const data = await res.json();
    const content = data?.files?.['chat-data.json']?.content;
    if (content) {
      const parsed = JSON.parse(content);
      store.registered = parsed.registered || {};
      store.banned = Array.isArray(parsed.banned) ? parsed.banned : [];
      if (parsed.adminColor) store.adminColor = cleanColor(parsed.adminColor, true);
      fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
      console.log('Podaci ucitani iz GitHub Gista.');
    }
  } catch (e) {
    console.error('Gist load greska:', e.message);
  }
}

let saveTimer = null;
function saveStore() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
  } catch (e) {
    console.error('Lokalno spremanje greska:', e.message);
  }
  if (!GIST_ID || !GITHUB_TOKEN) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          'Authorization': `token ${GITHUB_TOKEN}`,
          'Accept': 'application/vnd.github.v3+json',
          'Content-Type': 'application/json',
          'User-Agent': 'BalkanciChat'
        },
        body: JSON.stringify({
          files: {
            'chat-data.json': { content: JSON.stringify(store, null, 2) }
          }
        })
      });
    } catch (e) {
      console.error('Gist save greska:', e.message);
    }
  }, 1500);
}

loadLocal();
loadFromGist();

app.get('/ping', (req, res) => res.send('OK'));
app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'index.html'));
});

const users = {};
const kicked = {};
const muted = {};
const graceTimers = {};

const esc = s => String(s || '').replace(/[&<>"']/g, m => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[m]));

function extractYouTubeId(url) {
  try {
    const u = new URL(url.startsWith('http') ? url : 'https://' + url);
    const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '').replace(/^music\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com') {
      if (u.pathname === '/watch') {
        const v = u.searchParams.get('v');
        return v && /^[a-zA-Z0-9_-]{11}$/.test(v) ? v : null;
      }
      const parts = u.pathname.split('/').filter(Boolean);
      if (['embed', 'shorts', 'live', 'v'].includes(parts[0]) && parts[1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[1])) {
        return parts[1];
      }
    }
  } catch (_) {}
  return null;
}

function formatMsg(text, msgId) {
  const placeholders = [];
  const addPlaceholder = html => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `\x00PH${idx}\x00`;
  };

  let raw = String(text || '');

  // Pronadi sve URL-ove prije HTML escapeanja kako &v= ne bi postao &amp;v=
  const urlRegex = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
  raw = raw.replace(urlRegex, match => {
    let cleanUrl = match.replace(/[.,!?;:)]+$/, '');
    const trailing = match.slice(cleanUrl.length);
    const fullHref = cleanUrl.startsWith('http') ? cleanUrl : 'https://' + cleanUrl;

    const ytId = extractYouTubeId(fullHref);
    if (ytId) {
      return addPlaceholder(
        `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${ytId}" title="YouTube video" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen loading="lazy"></iframe></div><button class="yt-pin" onclick="pinVideo('${ytId}')">📌 Mini-player (svira i u PVT)</button></div>`
      ) + trailing;
    }

    if (/\.(?:jpg|jpeg|png|gif|webp)(?:\?.*)?$/i.test(fullHref)) {
      const safeUrl = esc(fullHref);
      return addPlaceholder(
        `<div class="img-wrap" data-msgid="${msgId}"><img src="${safeUrl}" class="chat-img" onclick="openLightbox(this.src)" loading="lazy" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`
      ) + trailing;
    }

    const safeHref = esc(fullHref);
    const safeLabel = esc(cleanUrl);
    return addPlaceholder(
      `<a href="${safeHref}" class="chat-link" target="_blank" rel="noopener noreferrer">${safeLabel}</a>`
    ) + trailing;
  });

  let safe = esc(raw);
  safe = safe.replace(/(^|\s)@([a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention">@$2</span>');

  safe = safe.replace(/\x00PH(\d+)\x00/g, (_, idx) => placeholders[Number(idx)] || '');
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
  const handleAuth = (data, cb) => {
    const reply = res => { if (typeof cb === 'function') cb(res); };
    const mode = data?.mode || 'guest';
    const rawName = (data?.name || '').trim();
    const pass = (data?.pass || '').trim();
    const token = data?.token || socket.id;
    const reqColor = data?.color || '';

    if (!rawName || rawName.length > 20) return reply({ ok: false, err: 'Nadimak mora imati 1–20 znakova.' });
    const key = rawName.toLowerCase();

    if (store.banned.includes(key)) return reply({ ok: false, err: 'Ovaj nadimak je banovan.' });
    if (kicked[key] && Date.now() < kicked[key]) return reply({ ok: false, err: 'Privremeno si izbačen (kick). Pokušaj kasnije.' });

    let isAdmin = false;
    let finalColor = cleanColor(reqColor, false);

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return reply({ ok: false, err: 'Pogrešna admin lozinka!' });
      isAdmin = true;
      finalColor = reqColor ? cleanColor(reqColor, true) : store.adminColor;
      store.adminColor = finalColor;
      saveStore();
    } else if (mode === 'register') {
      if (pass.length < 3) return reply({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      if (store.registered[key]) return reply({ ok: false, err: 'Nadimak je već registriran.' });
      store.registered[key] = { name: rawName, pass, color: finalColor };
      saveStore();
    } else if (mode === 'login') {
      if (!store.registered[key] || store.registered[key].pass !== pass) {
        return reply({ ok: false, err: 'Pogrešan nadimak ili lozinka.' });
      }
      if (reqColor && VALID_COLORS.has(reqColor)) {
        finalColor = reqColor;
        store.registered[key].color = finalColor;
        saveStore();
      } else if (store.registered[key].color) {
        finalColor = cleanColor(store.registered[key].color, false);
      }
    } else {
      if (store.registered[key]) return reply({ ok: false, err: 'Nadimak je registriran. Odaberi Prijava.' });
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

    users[socket.id] = { id: socket.id, name: rawName, isAdmin, color: finalColor, token };
    reply({ ok: true, user: users[socket.id] });
    io.emit('sys', `${isAdmin ? '👑 ' : ''}${esc(rawName)} je ušao/la u sobu.`);
    broadcastUsers();
  };

  socket.on('join', handleAuth);
  socket.on('auth', handleAuth);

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

  socket.on('changeColor', (newColor, cb) => {
    const u = users[socket.id];
    if (!u || !VALID_COLORS.has(newColor)) return;
    u.color = newColor;
    const key = u.name.toLowerCase();
    if (u.isAdmin) {
      store.adminColor = newColor;
      saveStore();
    } else if (store.registered[key]) {
      store.registered[key].color = newColor;
      saveStore();
    }
    broadcastUsers();
    if (typeof cb === 'function') cb({ ok: true, color: newColor });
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
      html: formatMsg(clean, msgId),
      hasImage: hasLinkImg,
      mentions,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    });
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('pubImg', (data, cb) => {
    const u = users[socket.id];
    const imgData = data?.img || data?.dataUrl;
    if (!u || !imgData || typeof imgData !== 'string' || !imgData.startsWith('data:image/')) return;
    if (imgData.length > 4500000) return;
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
      html: `<div class="img-wrap" data-msgid="${msgId}"><img src="${imgData}" class="chat-img" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`,
      hasImage: true,
      mentions: [],
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    });
    if (typeof cb === 'function') cb({ ok: true });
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
      html: formatMsg(clean, msgId),
      hasImage: hasLinkImg,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('pvtImg', (data, cb) => {
    const u = users[socket.id];
    const imgData = data?.img || data?.dataUrl;
    if (!u || !imgData || typeof imgData !== 'string' || !imgData.startsWith('data:image/') || imgData.length > 4500000) return;
    const target = Object.values(users).find(x => x.id === data.toId || x.name.toLowerCase() === (data.toName || '').toLowerCase());
    if (!target) return;
    const msgId = 'pmi_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const payload = {
      msgId,
      fromId: u.id, fromName: u.name, fromAdmin: u.isAdmin, fromColor: u.color,
      toId: target.id, toName: target.name,
      html: `<div class="img-wrap" data-msgid="${msgId}"><img src="${imgData}" class="chat-img" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`,
      hasImage: true,
      time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
    };
    socket.emit('pvtMsg', payload);
    if (target.id !== socket.id) io.to(target.id).emit('pvtMsg', payload);
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('deleteImg', data => {
    const u = users[socket.id];
    if (!u || !data?.msgId) return;
    io.emit('imgDeleted', { msgId: data.msgId, by: u.name });
  });

  socket.on('deleteMsg', data => {
    const u = users[socket.id];
    if (!u || !u.isAdmin || !data?.msgId) return;
    io.emit('msgDeleted', { msgId: data.msgId, by: u.name });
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
      if (!store.banned.includes(key)) {
        store.banned.push(key);
        saveStore();
      }
      const t = Object.values(users).find(x => x.name.toLowerCase() === key);
      if (t) { io.to(t.id).emit('forceLogout', 'Banovani ste sa chata.'); delete users[t.id]; }
      io.emit('sys', `Admin je banovao korisnika ${esc(targetName)}.`);
      broadcastUsers();
    } else if (data.type === 'unban') {
      store.banned = store.banned.filter(b => b !== key);
      saveStore();
    } else if (data.type === 'delReg') {
      delete store.registered[key];
      saveStore();
    }

    socket.emit('adminData', {
      banned: store.banned,
      kicked: Object.keys(kicked).filter(k => kicked[k] > Date.now()),
      muted: Object.keys(muted).filter(k => muted[k] > Date.now()),
      registered: Object.values(store.registered).map(r => r.name)
    });
  });

  socket.on('getAdminData', () => {
    const u = users[socket.id];
    if (!u || !u.isAdmin) return;
    socket.emit('adminData', {
      banned: store.banned,
      kicked: Object.keys(kicked).filter(k => kicked[k] > Date.now()),
      muted: Object.keys(muted).filter(k => muted[k] > Date.now()),
      registered: Object.values(store.registered).map(r => r.name)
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

server.listen(PORT, () => console.log(`Balkanci Chat v6.2 radi na portu ${PORT}`));
