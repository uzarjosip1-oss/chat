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
const ADMIN_PASS = 'Carter15';
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GIST_ID = process.env.GIST_ID || '';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';

const COLORS = [
  '#ff3b30', '#2ecc71', '#3498db', '#f1c40f', '#ff8c00', '#9b59b6',
  '#ff4da6', '#00d2d3', '#ffffff', '#27ae60', '#f38ba8', '#89b4fa',
  '#f9e2af', '#a6e3a1', '#fab387', '#cba6f7', '#94e2d5', '#bac2de'
];

// Trajni podaci
let store = {
  registered: {}, // lowerName -> { name, pass, color }
  moderators: [], // [lowerName]
  banned: [],     // [lowerName]
  muted: [],      // [lowerName]
  kicked: {},     // lowerName -> expireTs
  pinnedNotice: ''
};

// Povijest poruka u memoriji (zadnjih 100 po sobi)
let mainHistory = [];
let pvtHistory = {}; // "nameA__nameB" -> [msgObj]

function normalizeNotice(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const clean = val.trim();
    return clean === '[object Object]' ? '' : clean;
  }
  if (typeof val === 'object' && typeof val.text === 'string') {
    return val.text.trim();
  }
  return '';
}

function loadLocalStore() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        store.registered = parsed.registered || {};
        store.moderators = Array.isArray(parsed.moderators) ? parsed.moderators : [];
        store.banned = Array.isArray(parsed.banned) ? parsed.banned : [];
        store.muted = Array.isArray(parsed.muted) ? parsed.muted : [];
        store.kicked = parsed.kicked || {};
        store.pinnedNotice = normalizeNotice(parsed.pinnedNotice);
      }
    }
  } catch (e) {
    console.error('Local load err:', e.message);
  }
}

async function loadGistStore() {
  if (!GIST_ID || !GITHUB_TOKEN) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: {
        'Authorization': `token ${GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'BalkanciChat'
      }
    });
    if (res.ok) {
      const data = await res.json();
      const content = data?.files?.['chat-data.json']?.content;
      if (content) {
        const parsed = JSON.parse(content);
        if (parsed && typeof parsed === 'object') {
          store.registered = parsed.registered || store.registered;
          store.moderators = Array.isArray(parsed.moderators) ? parsed.moderators : store.moderators;
          store.banned = Array.isArray(parsed.banned) ? parsed.banned : store.banned;
          store.muted = Array.isArray(parsed.muted) ? parsed.muted : store.muted;
          store.kicked = parsed.kicked || store.kicked;
          if (parsed.pinnedNotice !== undefined) {
            store.pinnedNotice = normalizeNotice(parsed.pinnedNotice);
          }
          fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
        }
      }
    }
  } catch (e) {
    console.error('Gist load err:', e.message);
  }
}

let gistSaveTimer = null;
function saveStore() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
  } catch (e) {
    console.error('Local save err:', e.message);
  }
  if (!GIST_ID || !GITHUB_TOKEN) return;
  clearTimeout(gistSaveTimer);
  gistSaveTimer = setTimeout(async () => {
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
      console.error('Gist save err:', e.message);
    }
  }, 1500);
}

loadLocalStore();
loadGistStore();

// Aktivni korisnici i grace period za mobitele
const usersBySocket = new Map(); // socket.id -> userObj
const sessionsByToken = new Map(); // token -> { userObj, timer }
const floodTracker = new Map(); // lowerName -> { lastText, lastMedia }

function getPvtKey(a, b) {
  return [String(a || '').toLowerCase(), String(b || '').toLowerCase()].sort().join('__');
}

function purgeGuestPvt(name) {
  const lower = String(name || '').toLowerCase();
  if (!lower) return;
  for (const key of Object.keys(pvtHistory)) {
    const parts = key.split('__');
    if (parts.includes(lower)) {
      delete pvtHistory[key];
    }
  }
}

function isUserMod(lowerName) {
  return lowerName !== 'admin' && store.moderators.includes(lowerName);
}

function kickExistingSession(lowerName) {
  for (const [sid, u] of Array.from(usersBySocket.entries())) {
    if (u.name.toLowerCase() === lowerName) {
      if (u.token && sessionsByToken.has(u.token)) {
        const s = sessionsByToken.get(u.token);
        if (s?.timer) clearTimeout(s.timer);
        sessionsByToken.delete(u.token);
      }
      io.to(sid).emit('forceLogout', 'Prijavili ste se s drugog uređaja ili kartice.');
      usersBySocket.delete(sid);
    }
  }
  for (const [tok, s] of Array.from(sessionsByToken.entries())) {
    if (s?.userObj?.name?.toLowerCase() === lowerName) {
      if (s.timer) clearTimeout(s.timer);
      sessionsByToken.delete(tok);
    }
  }
}

function broadcastUsers() {
  const list = [];
  const seen = new Set();
  for (const u of usersBySocket.values()) {
    const key = u.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    u.isMod = !u.isAdmin && isUserMod(key);
    list.push({
      id: u.id,
      name: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      isGuest: u.isGuest,
      isMuted: store.muted.includes(key),
      statusState: u.statusState || 'online',
      statusText: u.statusText || ''
    });
  }
  list.sort((a, b) => {
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
    if (a.isMod !== b.isMod) return a.isMod ? -1 : 1;
    return a.name.localeCompare(b.name, 'hr');
  });
  io.emit('userList', list);
}

function sendAdminData(socket) {
  const u = usersBySocket.get(socket.id);
  if (!u || !u.isAdmin) return;
  const now = Date.now();
  const activeKicks = Object.keys(store.kicked).filter(k => store.kicked[k] > now);
  socket.emit('adminData', {
    muted: store.muted,
    banned: store.banned,
    kicked: activeKicks,
    moderators: store.moderators,
    registered: Object.values(store.registered).map(r => r.name)
  });
}

function nowTime() {
  return new Date().toLocaleTimeString('hr-HR', {
    timeZone: 'Europe/Zagreb',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function extractYouTubeId(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') {
        const v = u.searchParams.get('v');
        return v && /^[a-zA-Z0-9_-]{11}$/.test(v) ? v : null;
      }
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(parts[0])) {
        const id = parts[1];
        return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      }
    }
  } catch (_) {}
  return null;
}

// Automatsko pretvaranje najčešćih tekstualnih kodova u smajlije (bez diranja linkova)
function convertTextEmoticons(seg) {
  return String(seg || '')
    .replace(/(^|\s):'-?\((?=\s|$|[.,!?])/g, '$1😭')
    .replace(/(^|\s):-?\)(?=\s|$|[.,!?])/g, '$1😊')
    .replace(/(^|\s):-?D(?=\s|$|[.,!?])/g, '$1😂')
    .replace(/(^|\s)[xX]D(?=\s|$|[.,!?])/g, '$1😂')
    .replace(/(^|\s);-?\)(?=\s|$|[.,!?])/g, '$1😉')
    .replace(/(^|\s):-?\((?=\s|$|[.,!?])/g, '$1😢')
    .replace(/(^|\s):-?[Pp](?=\s|$|[.,!?])/g, '$1😛')
    .replace(/(^|\s):-?[Oo](?=\s|$|[.,!?])/g, '$1😮')
    .replace(/(^|\s):-?\*(?=\s|$|[.,!?])/g, '$1😘')
    .replace(/(^|\s)<\/3(?=\s|$|[.,!?])/g, '$1💔')
    .replace(/(^|\s)<3(?=\s|$|[.,!?])/g, '$1❤️')
    .replace(/(^|\s)[B8]-?\)(?=\s|$|[.,!?])/g, '$1😎')
    .replace(/(^|\s):-?\/(?=\s|$|[.,!?])/g, '$1😕');
}

function formatMessage(rawText) {
  const urlRegex = /(https?:\/\/[^\s<]+)/gi;
  let ytId = null;
  let out = '';
  let lastIdx = 0;
  let match;

  while ((match = urlRegex.exec(rawText)) !== null) {
    const before = rawText.slice(lastIdx, match.index);
    out += formatPlainSegment(before);
    const rawUrl = match[0];
    const foundYt = extractYouTubeId(rawUrl);
    if (foundYt && !ytId) ytId = foundYt;
    const safeHref = escHtml(rawUrl);
    out += `<a class="chat-link" href="${safeHref}" target="_blank" rel="noopener noreferrer">${safeHref}</a>`;
    lastIdx = match.index + rawUrl.length;
  }
  out += formatPlainSegment(rawText.slice(lastIdx));

  if (ytId) {
    out += `<div class="yt-box" data-ytid="${ytId}"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${ytId}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div><button class="yt-pin" onclick="pinVideo('${ytId}')">📌 Otvori u mini-playeru</button></div>`;
  }
  return out;
}

function formatPlainSegment(seg) {
  const withEmojis = convertTextEmoticons(seg);
  const escaped = escHtml(withEmojis);
  return escaped.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');
}

function sanitizeReply(rawReply) {
  if (!rawReply || typeof rawReply !== 'object' || !rawReply.author) return null;
  const author = String(rawReply.author).trim().slice(0, 25);
  if (!author) return null;
  const snippet = String(rawReply.snippet || rawReply.text || '').trim().slice(0, 120);
  const rawImg = String(rawReply.image || '').trim();
  const rawYtId = String(rawReply.ytId || '').trim();
  const ytId = /^[a-zA-Z0-9_-]{11}$/.test(rawYtId) ? rawYtId : '';
  const isDataImg = rawImg.startsWith('data:image/') && rawImg.length < 400000;
  const isYtThumb = /^https:\/\/img\.youtube\.com\/vi\/[a-zA-Z0-9_-]{11}\/(hqdefault|mqdefault|default)\.jpg$/.test(rawImg);
  const image = (isDataImg || isYtThumb) ? rawImg : (ytId ? `https://img.youtube.com/vi/${ytId}/hqdefault.jpg` : '');
  return { author, text: snippet, snippet, image, ytId };
}

function checkFlood(user, isMedia) {
  if (user.isAdmin || user.isMod) return true;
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

// Pravilo brisanja u glavnoj sobi:
// 1) Admin može obrisati SVE
// 2) Moderator može obrisati SVOJE + SVE ostale osim Adminovih
// 3) Običan korisnik / Gost može obrisati SVOJ VLASTITI post
function canUserDeleteMainMsg(user, msg) {
  if (!user || !msg) return false;
  if (user.isAdmin) return true;
  const isOwn = String(msg.from || '').toLowerCase() === user.name.toLowerCase();
  if (isOwn) return true;
  if (user.isMod && !msg.isAdmin) return true;
  return false;
}

// Rute za datoteke i PWA
app.get('/ping', (req, res) => res.status(200).send('pong'));

app.get('/manifest.json', (req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json');
  res.send(JSON.stringify({
    name: 'Balkanci Chat',
    short_name: 'Balkanci',
    start_url: '/',
    display: 'standalone',
    background_color: '#11111b',
    theme_color: '#181825',
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }
    ]
  }));
});

app.get('/icon.svg', (req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#181825"/><circle cx="64" cy="64" r="44" fill="#3498db"/><text x="64" y="78" font-size="52" font-family="sans-serif" font-weight="bold" fill="#ffffff" text-anchor="middle">B</text></svg>`);
});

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

io.on('connection', socket => {
  socket.emit('pinnedNotice', store.pinnedNotice);

  socket.on('join', (payload, cb) => {
    const mode = payload?.mode || 'guest';
    const rawName = String(payload?.name || '').trim();
    const pass = String(payload?.pass || '').trim();
    const reqColor = COLORS.includes(payload?.color) ? payload.color : '#3498db';
    const token = String(payload?.token || '');

    if (!rawName || rawName.length > 20 || !/^[a-zA-Z0-9čćžšđČĆŽŠĐ _-]+$/.test(rawName)) {
      return cb?.({ ok: false, err: 'Nadimak mora imati 1–20 dopuštenih znakova.' });
    }

    const lower = rawName.toLowerCase();

    if (store.banned.includes(lower)) {
      return cb?.({ ok: false, err: 'Ovaj nadimak je banovan.' });
    }
    if (store.kicked[lower] && store.kicked[lower] > Date.now()) {
      const mins = Math.ceil((store.kicked[lower] - Date.now()) / 60000);
      return cb?.({ ok: false, err: `Izbačeni ste. Pokušajte za ${mins} min.` });
    }

    let isAdmin = false;
    let isGuest = false;
    let finalName = rawName;
    let finalColor = reqColor;

    if (mode === 'admin' || lower === 'admin') {
      if (pass !== ADMIN_PASS) {
        return cb?.({ ok: false, err: 'Pogrešna admin lozinka.' });
      }
      kickExistingSession('admin');
      isAdmin = true;
      finalName = 'Admin';
      finalColor = reqColor || '#f9e2af';
    } else if (mode === 'register') {
      if (lower === 'admin' || store.registered[lower]) {
        return cb?.({ ok: false, err: 'Nadimak je već registriran.' });
      }
      if (pass.length < 3) {
        return cb?.({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      }
      for (const u of usersBySocket.values()) {
        if (u.name.toLowerCase() === lower) {
          return cb?.({ ok: false, err: 'Taj nadimak je trenutno zauzet.' });
        }
      }
      store.registered[lower] = { name: rawName, pass, color: reqColor };
      saveStore();
    } else if (mode === 'login') {
      const reg = store.registered[lower];
      if (!reg || reg.pass !== pass) {
        return cb?.({ ok: false, err: 'Pogrešan nadimak ili lozinka.' });
      }
      kickExistingSession(lower);
      finalName = reg.name;
      finalColor = reg.color || reqColor;
    } else {
      if (lower === 'admin' || store.registered[lower]) {
        return cb?.({ ok: false, err: 'Nadimak je rezerviran. Odaberite drugi ili se prijavite.' });
      }
      for (const u of usersBySocket.values()) {
        if (u.name.toLowerCase() === lower) {
          return cb?.({ ok: false, err: 'Taj nadimak je trenutno zauzet.' });
        }
      }
      isGuest = true;
    }

    const isMod = !isAdmin && isUserMod(finalName.toLowerCase());

    const userObj = {
      id: socket.id,
      token,
      name: finalName,
      color: finalColor,
      isAdmin,
      isMod,
      isGuest,
      statusState: 'online',
      statusText: ''
    };

    usersBySocket.set(socket.id, userObj);
    if (token) {
      const prev = sessionsByToken.get(token);
      if (prev?.timer) clearTimeout(prev.timer);
      sessionsByToken.set(token, { userObj, timer: null });
    }

    broadcastUsers();
    const badge = isAdmin ? '👑 ' : (isMod ? '🛡️ ' : '');
    io.emit('sys', `${badge}${finalName} je ušao/la u sobu.`);
    cb?.({ ok: true, user: userObj, mainHistory, pinnedNotice: store.pinnedNotice });
  });

  socket.on('resume', (payload, cb) => {
    const token = String(payload?.token || '');
    const sess = sessionsByToken.get(token);
    if (!sess || !sess.userObj) return cb?.({ ok: false });

    if (sess.timer) {
      clearTimeout(sess.timer);
      sess.timer = null;
    }
    for (const [sid, u] of usersBySocket.entries()) {
      if (u.token === token && sid !== socket.id) {
        usersBySocket.delete(sid);
      }
    }
    sess.userObj.id = socket.id;
    sess.userObj.isMod = !sess.userObj.isAdmin && isUserMod(sess.userObj.name.toLowerCase());
    usersBySocket.set(socket.id, sess.userObj);
    broadcastUsers();
    cb?.({ ok: true, user: sess.userObj, mainHistory, pinnedNotice: store.pinnedNotice });
  });

  socket.on('getPvtHistory', (payload, cb) => {
    const me = usersBySocket.get(socket.id);
    if (!me) return cb?.({ history: [] });
    const partner = String(payload?.partnerName || '').trim();
    if (!partner) return cb?.({ history: [] });
    const key = getPvtKey(me.name, partner);
    cb?.({ history: pvtHistory[key] || [] });
  });

  socket.on('changeColor', color => {
    const u = usersBySocket.get(socket.id);
    if (!u || !COLORS.includes(color)) return;
    u.color = color;
    const lower = u.name.toLowerCase();
    if (store.registered[lower]) {
      store.registered[lower].color = color;
      saveStore();
    }
    broadcastUsers();
  });

  socket.on('updateStatus', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u) return;
    const st = ['online', 'busy', 'away'].includes(payload?.state) ? payload.state : 'online';
    const txt = String(payload?.text || '').trim().slice(0, 60);
    u.statusState = st;
    u.statusText = txt;
    broadcastUsers();
  });

  // Prikvačena obavijest (Admin i Moderator)
  socket.on('setPinnedNotice', (rawText, cb) => {
    const u = usersBySocket.get(socket.id);
    if (!u || (!u.isAdmin && !u.isMod)) return cb?.({ ok: false });
    store.pinnedNotice = normalizeNotice(rawText).slice(0, 220);
    saveStore();
    io.emit('pinnedNotice', store.pinnedNotice);
    cb?.({ ok: true, pinnedNotice: store.pinnedNotice });
  });

  socket.on('pubMsg', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u) return;
    if (store.muted.includes(u.name.toLowerCase())) {
      return socket.emit('sys', '🔇 Utišani ste i ne možete slati poruke.');
    }
    if (!checkFlood(u, false)) return;

    const rawText = typeof payload === 'string' ? payload : String(payload?.text || '');
    const text = rawText.trim().slice(0, 800);
    if (!text) return;

    const replyTo = sanitizeReply(payload?.replyTo);

    const msgObj = {
      msgId: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      time: nowTime(),
      text,
      html: formatMessage(text),
      replyTo
    };

    mainHistory.push(msgObj);
    if (mainHistory.length > 100) mainHistory = mainHistory.slice(-100);
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtMsg', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u) return;
    if (store.muted.includes(u.name.toLowerCase())) {
      return socket.emit('sys', '🔇 Utišani ste i ne možete slati poruke.');
    }
    if (!checkFlood(u, false)) return;

    const toName = String(payload?.toName || '').trim();
    const text = String(payload?.text || '').trim().slice(0, 800);
    if (!toName || !text) return;

    const replyTo = sanitizeReply(payload?.replyTo);

    const msgObj = {
      msgId: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      fromName: u.name,
      fromColor: u.color,
      fromAdmin: u.isAdmin,
      fromMod: u.isMod,
      toName,
      time: nowTime(),
      text,
      html: formatMessage(text),
      replyTo
    };

    const key = getPvtKey(u.name, toName);
    if (!pvtHistory[key]) pvtHistory[key] = [];
    pvtHistory[key].push(msgObj);
    if (pvtHistory[key].length > 100) pvtHistory[key] = pvtHistory[key].slice(-100);

    socket.emit('pvtMsg', msgObj);
    for (const target of usersBySocket.values()) {
      if (target.name.toLowerCase() === toName.toLowerCase() && target.id !== socket.id) {
        io.to(target.id).emit('pvtMsg', msgObj);
      }
    }
  });

  socket.on('pubImg', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(u, true)) return;
    const img = String(payload?.img || '');
    if (!img.startsWith('data:image/')) return;

    const replyTo = sanitizeReply(payload?.replyTo);
    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msgObj = {
      msgId,
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      time: nowTime(),
      text: '[Slika]',
      html,
      replyTo
    };
    mainHistory.push(msgObj);
    if (mainHistory.length > 100) mainHistory = mainHistory.slice(-100);
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtImg', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(u, true)) return;
    const toName = String(payload?.toName || '').trim();
    const img = String(payload?.img || '');
    if (!toName || !img.startsWith('data:image/')) return;

    const replyTo = sanitizeReply(payload?.replyTo);
    const msgId = 'pimg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msgObj = {
      msgId,
      fromName: u.name,
      fromColor: u.color,
      fromAdmin: u.isAdmin,
      fromMod: u.isMod,
      toName,
      time: nowTime(),
      text: '[Slika]',
      html,
      replyTo
    };

    const key = getPvtKey(u.name, toName);
    if (!pvtHistory[key]) pvtHistory[key] = [];
    pvtHistory[key].push(msgObj);
    if (pvtHistory[key].length > 100) pvtHistory[key] = pvtHistory[key].slice(-100);

    socket.emit('pvtMsg', msgObj);
    for (const target of usersBySocket.values()) {
      if (target.name.toLowerCase() === toName.toLowerCase() && target.id !== socket.id) {
        io.to(target.id).emit('pvtMsg', msgObj);
      }
    }
  });

  socket.on('pubVoice', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(u, true)) return;
    const audio = String(payload?.audio || '');
    if (!audio.startsWith('data:audio/')) return;

    const replyTo = sanitizeReply(payload?.replyTo);
    const msgId = 'voc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio class="chat-audio" controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msgObj = {
      msgId,
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      isMod: u.isMod,
      time: nowTime(),
      text: '[Glasovna poruka]',
      html,
      replyTo
    };
    mainHistory.push(msgObj);
    if (mainHistory.length > 100) mainHistory = mainHistory.slice(-100);
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtVoice', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(u, true)) return;
    const toName = String(payload?.toName || '').trim();
    const audio = String(payload?.audio || '');
    if (!toName || !audio.startsWith('data:audio/')) return;

    const replyTo = sanitizeReply(payload?.replyTo);
    const msgId = 'pvoc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio class="chat-audio" controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msgObj = {
      msgId,
      fromName: u.name,
      fromColor: u.color,
      fromAdmin: u.isAdmin,
      fromMod: u.isMod,
      toName,
      time: nowTime(),
      text: '[Glasovna poruka]',
      html,
      replyTo
    };

    const key = getPvtKey(u.name, toName);
    if (!pvtHistory[key]) pvtHistory[key] = [];
    pvtHistory[key].push(msgObj);
    if (pvtHistory[key].length > 100) pvtHistory[key] = pvtHistory[key].slice(-100);

    socket.emit('pvtMsg', msgObj);
    for (const target of usersBySocket.values()) {
      if (target.name.toLowerCase() === toName.toLowerCase() && target.id !== socket.id) {
        io.to(target.id).emit('pvtMsg', msgObj);
      }
    }
  });

  // Brisanje poruke: svatko svoje; Moderator svoje + sve osim Admina; Admin sve
  socket.on('deleteMsg', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u) return;
    const msgId = String(payload?.msgId || '');
    const targetMsg = mainHistory.find(m => m.msgId === msgId);
    if (!targetMsg) return;
    if (!canUserDeleteMainMsg(u, targetMsg)) return;
    mainHistory = mainHistory.filter(m => m.msgId !== msgId);
    io.emit('msgDeleted', { msgId });
  });

  socket.on('deleteImg', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u) return;
    const msgId = String(payload?.msgId || '');
    if (payload?.room === 'main') {
      const m = mainHistory.find(x => x.msgId === msgId);
      if (m && canUserDeleteMainMsg(u, m)) {
        m.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
        io.emit('imgDeleted', { msgId });
      }
    } else {
      const toName = String(payload?.toName || '');
      const key = getPvtKey(u.name, toName);
      const m = (pvtHistory[key] || []).find(x => x.msgId === msgId);
      if (m && (u.isAdmin || m.fromName.toLowerCase() === u.name.toLowerCase())) {
        m.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
        socket.emit('imgDeleted', { msgId });
        for (const target of usersBySocket.values()) {
          if (target.name.toLowerCase() === toName.toLowerCase()) {
            io.to(target.id).emit('imgDeleted', { msgId });
          }
        }
      }
    }
  });

  socket.on('deleteVoice', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u) return;
    const msgId = String(payload?.msgId || '');
    if (payload?.room === 'main') {
      const m = mainHistory.find(x => x.msgId === msgId);
      if (m && canUserDeleteMainMsg(u, m)) {
        m.html = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
        io.emit('voiceDeleted', { msgId });
      }
    } else {
      const toName = String(payload?.toName || '');
      const key = getPvtKey(u.name, toName);
      const m = (pvtHistory[key] || []).find(x => x.msgId === msgId);
      if (m && (u.isAdmin || m.fromName.toLowerCase() === u.name.toLowerCase())) {
        m.html = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
        socket.emit('voiceDeleted', { msgId });
        for (const target of usersBySocket.values()) {
          if (target.name.toLowerCase() === toName.toLowerCase()) {
            io.to(target.id).emit('voiceDeleted', { msgId });
          }
        }
      }
    }
  });

  // Čišćenje glavne sobe (isključivo Admin)
  socket.on('clearMain', cb => {
    const u = usersBySocket.get(socket.id);
    if (!u || !u.isAdmin) return cb?.({ ok: false });
    mainHistory = [];
    io.emit('clearMain', u.name);
    cb?.({ ok: true });
  });

  socket.on('typing', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u) return;
    const toName = String(payload?.toName || '').toLowerCase();
    for (const target of usersBySocket.values()) {
      if (target.name.toLowerCase() === toName && target.id !== socket.id) {
        io.to(target.id).emit('typing', { fromName: u.name });
      }
    }
  });

  socket.on('getAdminData', () => {
    sendAdminData(socket);
  });

  // Admin i Moderator radnje (uz strogu zaštitu Admina!)
  socket.on('adminAction', payload => {
    const u = usersBySocket.get(socket.id);
    if (!u || (!u.isAdmin && !u.isMod)) return;
    const type = payload?.type;
    const targetName = String(payload?.name || '').trim();
    const lower = targetName.toLowerCase();

    if (!lower || lower === 'admin' || lower === u.name.toLowerCase()) return;
    if (!u.isAdmin && isUserMod(lower)) return;

    const actorTitle = u.isAdmin ? `Admin 👑 ${u.name}` : `Moderator 🛡️ ${u.name}`;

    if (type === 'mute') {
      if (!store.muted.includes(lower)) store.muted.push(lower);
      io.emit('sys', `🔇 ${actorTitle} je utišao/la korisnika ${targetName}.`);
    } else if (type === 'unmute') {
      store.muted = store.muted.filter(x => x !== lower);
      io.emit('sys', `🔊 ${actorTitle} je uklonio/la zabranu govora za ${targetName}.`);
    } else if (type === 'kick') {
      store.kicked[lower] = Date.now() + 10 * 60 * 1000;
      for (const [sid, tu] of usersBySocket.entries()) {
        if (tu.name.toLowerCase() === lower) {
          io.to(sid).emit('forceLogout', `Izbacio/la vas je ${actorTitle} na 10 minuta.`);
          if (tu.isGuest) purgeGuestPvt(tu.name);
          usersBySocket.delete(sid);
        }
      }
      io.emit('sys', `👢 ${actorTitle} je izbacio/la korisnika ${targetName} (10 min).`);
    } else if (type === 'unkick' && u.isAdmin) {
      delete store.kicked[lower];
    } else if (type === 'ban' && u.isAdmin) {
      if (!store.banned.includes(lower)) store.banned.push(lower);
      for (const [sid, tu] of usersBySocket.entries()) {
        if (tu.name.toLowerCase() === lower) {
          io.to(sid).emit('forceLogout', 'Banovani ste iz chata.');
          if (tu.isGuest) purgeGuestPvt(tu.name);
          usersBySocket.delete(sid);
        }
      }
      io.emit('sys', `⛔ Admin 👑 ${u.name} je banovao/la korisnika ${targetName}.`);
    } else if (type === 'unban' && u.isAdmin) {
      store.banned = store.banned.filter(x => x !== lower);
    } else if (type === 'delReg' && u.isAdmin) {
      delete store.registered[lower];
      store.moderators = store.moderators.filter(x => x !== lower);
    } else if (type === 'toggleMod' && u.isAdmin) {
      const idx = store.moderators.indexOf(lower);
      let nowMod = false;
      if (idx === -1) {
        store.moderators.push(lower);
        nowMod = true;
      } else {
        store.moderators.splice(idx, 1);
        nowMod = false;
      }
      for (const [sid, tu] of usersBySocket.entries()) {
        if (tu.name.toLowerCase() === lower) {
          tu.isMod = nowMod;
          io.to(sid).emit('roleUpdated', { isAdmin: false, isMod: nowMod });
        }
      }
      io.emit('sys', nowMod
        ? `🛡️ Admin 👑 ${u.name} je imenovao korisnika ${targetName} za Moderatora!`
        : `👑 Admin ${u.name} je uklonio status Moderatora korisniku ${targetName}.`);
    } else {
      return;
    }

    saveStore();
    broadcastUsers();
    if (u.isAdmin) sendAdminData(socket);
  });

  socket.on('explicitLogout', () => {
    const u = usersBySocket.get(socket.id);
    if (!u) return;
    if (u.token) {
      const sess = sessionsByToken.get(u.token);
      if (sess?.timer) clearTimeout(sess.timer);
      sessionsByToken.delete(u.token);
    }
    if (u.isGuest) purgeGuestPvt(u.name);
    usersBySocket.delete(socket.id);
    broadcastUsers();
    io.emit('sys', `${u.name} je napustio/la sobu.`);
  });

  socket.on('disconnect', () => {
    const u = usersBySocket.get(socket.id);
    if (!u) return;

    if (u.token && sessionsByToken.has(u.token)) {
      const sess = sessionsByToken.get(u.token);
      if (sess.timer) clearTimeout(sess.timer);
      sess.timer = setTimeout(() => {
        for (const [sid, activeU] of usersBySocket.entries()) {
          if (activeU.token === u.token) {
            usersBySocket.delete(sid);
          }
        }
        sessionsByToken.delete(u.token);
        if (u.isGuest) purgeGuestPvt(u.name);
        broadcastUsers();
        io.emit('sys', `${u.name} je napustio/la sobu.`);
      }, 300000);
    } else {
      usersBySocket.delete(socket.id);
      if (u.isGuest) purgeGuestPvt(u.name);
      broadcastUsers();
      io.emit('sys', `${u.name} je napustio/la sobu.`);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Balkanci Chat v8.1 pokrenut na portu ${PORT}`);
});
