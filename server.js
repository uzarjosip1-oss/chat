const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e6,
  pingTimeout: 60000,
  pingInterval: 25000
});

const PORT = process.env.PORT || 3000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'Carter15';
const DATA_FILE = path.join(__dirname, 'chat-data.json');
const GIST_ID = process.env.GIST_ID || '';
const GIST_TOKEN = process.env.GIST_TOKEN || '';

// Posluživanje statičkih datoteka bez keširanja
const noCache = (res) => res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

app.get('/', (req, res) => { noCache(res); res.sendFile(path.join(__dirname, 'index.html')); });
app.get('/style.css', (req, res) => { noCache(res); res.type('text/css').sendFile(path.join(__dirname, 'style.css')); });
app.get('/app.js', (req, res) => { noCache(res); res.type('application/javascript').sendFile(path.join(__dirname, 'app.js')); });
app.get('/ping', (req, res) => res.status(200).send('OK'));

// PWA Manifest i SVG ikona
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
  res.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#181825"/><text x="50" y="66" font-size="54" text-anchor="middle">💬</text></svg>');
});

// Trajni podaci
let store = {
  registered: {}, // nameLower: { name, pass, color }
  muted: [],
  banned: [],
  kicked: [],
  pinnedNotice: ''
};

function loadLocalStore() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      store = { ...store, ...parsed };
    }
  } catch (e) {}
}

async function loadGistStore() {
  if (!GIST_ID || !GIST_TOKEN) return;
  try {
    const r = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: { Authorization: `token ${GIST_TOKEN}`, 'User-Agent': 'BalkanciChat' }
    });
    if (r.ok) {
      const data = await r.json();
      const content = data.files?.['chat-data.json']?.content;
      if (content) {
        store = { ...store, ...JSON.parse(content) };
        fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
      }
    }
  } catch (e) {}
}

let saveTimer = null;
function persistStore() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2)); } catch (e) {}
  if (!GIST_ID || !GIST_TOKEN) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        method: 'PATCH',
        headers: {
          Authorization: `token ${GIST_TOKEN}`,
          'Content-Type': 'application/json',
          'User-Agent': 'BalkanciChat'
        },
        body: JSON.stringify({ files: { 'chat-data.json': { content: JSON.stringify(store, null, 2) } } })
      });
    } catch (e) {}
  }, 1500);
}

loadLocalStore();
loadGistStore();

// Stanje u memoriji
const users = new Map(); // socketId -> userObj
const disconnectTimers = new Map(); // nameLower -> timeoutId
const mainHistory = []; // max 100
const pvtHistory = new Map(); // key "a__b" -> array (max 100)
const polls = new Map(); // pollId -> { id, question, options: [{ text, votes: [] }], from, room, pvtKey }
const floodTracker = new Map(); // nameLower -> { lastText, lastMedia }

const MAX_HISTORY = 100;

function pvtKey(a, b) {
  return [String(a).toLowerCase(), String(b).toLowerCase()].sort().join('__');
}

function purgeGuestPvt(guestName) {
  const low = String(guestName).toLowerCase();
  for (const key of Array.from(pvtHistory.keys())) {
    const parts = key.split('__');
    if (parts.includes(low)) {
      pvtHistory.delete(key);
    }
  }
}

function pushMainHistory(item) {
  mainHistory.push(item);
  if (mainHistory.length > MAX_HISTORY) mainHistory.shift();
}

function pushPvtHistory(a, b, item) {
  const k = pvtKey(a, b);
  if (!pvtHistory.has(k)) pvtHistory.set(k, []);
  const arr = pvtHistory.get(k);
  arr.push(item);
  if (arr.length > MAX_HISTORY) arr.shift();
}

function nowTime() {
  return new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zagreb' });
}

function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function formatMessageHtml(raw) {
  let safe = escHtml(raw);
  // YouTube
  const ytRegex = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g;
  let ytId = null;
  safe = safe.replace(ytRegex, (match, id) => {
    ytId = id;
    return `<a class="chat-link" href="${match.startsWith('http') ? match : 'https://' + match}" target="_blank" rel="noopener noreferrer">${match}</a>`;
  });

  // Ostali URL-ovi
  safe = safe.replace(/(^|\s)(https?:\/\/[^\s<]+)/g, (m, p1, url) => {
    if (url.includes('youtube.com') || url.includes('youtu.be')) return m;
    return `${p1}<a class="chat-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });

  // @spominjanje
  safe = safe.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{1,20})/g, '$1<span class="mention-tag">$2</span>');

  if (ytId) {
    safe += `<div class="yt-box"><div class="yt-frame"><iframe src="https://www.youtube.com/embed/${ytId}" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div><button class="yt-pin" onclick="pinVideo('${ytId}')">📌 Prikvači u mini-player</button></div>`;
  }
  return safe;
}

function sanitizeReply(r) {
  if (!r || typeof r !== 'object') return null;
  const from = String(r.from || '').trim().slice(0, 20);
  const text = String(r.text || '').trim().slice(0, 120);
  if (!from) return null;
  return { from, text };
}

function checkFlood(u, isMedia = false) {
  if (u.isAdmin) return true;
  const low = u.name.toLowerCase();
  const now = Date.now();
  const rec = floodTracker.get(low) || { lastText: 0, lastMedia: 0 };
  if (isMedia) {
    if (now - rec.lastMedia < 4000) return false;
    rec.lastMedia = now;
  } else {
    if (now - rec.lastText < 800) return false;
    rec.lastText = now;
  }
  floodTracker.set(low, rec);
  return true;
}

function broadcastUserList() {
  const list = Array.from(users.values()).map(u => ({
    id: u.id,
    name: u.name,
    color: u.color,
    isAdmin: u.isAdmin,
    isGuest: u.isGuest,
    isMuted: store.muted.includes(u.name.toLowerCase()),
    statusState: u.statusState || 'online',
    statusText: u.statusText || ''
  }));
  io.emit('userList', list);
}

function sendAdminData(targetSocket) {
  const data = {
    muted: store.muted,
    banned: store.banned,
    kicked: store.kicked,
    registered: Object.values(store.registered).map(r => r.name)
  };
  if (targetSocket) targetSocket.emit('adminData', data);
  else {
    for (const [sid, u] of users.entries()) {
      if (u.isAdmin) io.to(sid).emit('adminData', data);
    }
  }
}

// Igrice u chatu
const EIGHT_BALL_ANSWERS = [
  '🎱 Da, sigurno!',
  '🎱 Bez ikakve sumnje.',
  '🎱 Vrlo vjerojatno.',
  '🎱 Pitaj ponovno kasnije...',
  '🎱 Bolje da ti sada ne kažem.',
  '🎱 Moji izvori kažu NE.',
  '🎱 Vrlo sumnjivo.',
  '🎱 Apsolutno da!'
];

function handleGameCommand(u, text) {
  const cmd = text.trim().toLowerCase();
  if (cmd === '/kocka' || cmd === '/dice') {
    const n = Math.floor(Math.random() * 6) + 1;
    return `🎲 <b>${escHtml(u.name)}</b> baca kockicu i dobiva: <b>${n}</b>!`;
  }
  if (cmd === '/novcic' || cmd === '/coin') {
    const res = Math.random() < 0.5 ? '🪙 GLAVA' : '🪙 PISMO';
    return `🪙 <b>${escHtml(u.name)}</b> baca novčić: <b>${res}</b>!`;
  }
  if (cmd.startsWith('/8ball')) {
    const q = text.slice(6).trim();
    const ans = EIGHT_BALL_ANSWERS[Math.floor(Math.random() * EIGHT_BALL_ANSWERS.length)];
    return q
      ? `🎱 <b>${escHtml(u.name)}</b> pita: <i>"${escHtml(q)}"</i> → <b>${ans}</b>`
      : `🎱 <b>${escHtml(u.name)}</b> trese čarobnu kuglu: <b>${ans}</b>`;
  }
  if (cmd === '/rulet') {
    const outcomes = [
      '💥 KLIK! Prazan bubanj — preživio/la si!',
      '💥 KLIK! Sreća te prati ovaj put!',
      '💥 BANG! Ispao/la si iz runde! 😂',
      '💥 KLIK! Siguran prolaz!'
    ];
    const pick = outcomes[Math.floor(Math.random() * outcomes.length)];
    return `🔫 <b>${escHtml(u.name)}</b> vrti rulet: <b>${pick}</b>`;
  }
  return null;
}

function serializePoll(p) {
  const total = p.options.reduce((acc, o) => acc + o.votes.length, 0);
  return {
    id: p.id,
    question: p.question,
    from: p.from,
    total,
    options: p.options.map((o, idx) => ({
      idx,
      text: o.text,
      count: o.votes.length,
      pct: total > 0 ? Math.round((o.votes.length / total) * 100) : 0,
      voters: o.votes
    }))
  };
}

io.on('connection', (socket) => {
  socket.on('join', (data, cb) => {
    const mode = data?.mode || 'guest';
    const rawName = String(data?.name || '').trim();
    const pass = String(data?.pass || '').trim();
    const color = String(data?.color || '#3498db');
    const token = String(data?.token || '');

    if (!rawName || rawName.length > 20) return cb?.({ ok: false, err: 'Nadimak mora imati 1-20 znakova.' });
    const low = rawName.toLowerCase();

    if (store.banned.includes(low)) return cb?.({ ok: false, err: 'Ovaj nadimak je banovan.' });
    if (store.kicked.includes(low)) return cb?.({ ok: false, err: 'Izbačeni ste iz sobe. Pričekajte Admina.' });

    // Provjera zauzetosti imena
    for (const [sid, existing] of users.entries()) {
      if (existing.name.toLowerCase() === low && existing.token !== token) {
        return cb?.({ ok: false, err: 'Taj nadimak je trenutno zauzet.' });
      }
      if (existing.name.toLowerCase() === low && existing.token === token) {
        users.delete(sid);
      }
    }

    if (disconnectTimers.has(low)) {
      clearTimeout(disconnectTimers.get(low));
      disconnectTimers.delete(low);
    }

    let isAdmin = false;
    let isGuest = true;
    let finalName = rawName;
    let finalColor = color;

    if (mode === 'admin') {
      if (pass !== ADMIN_PASS) return cb?.({ ok: false, err: 'Pogrešna admin lozinka.' });
      isAdmin = true;
      isGuest = false;
      finalColor = color || '#f9e2af';
    } else if (mode === 'register') {
      if (low === 'admin') return cb?.({ ok: false, err: 'Nadimak Admin je rezerviran.' });
      if (pass.length < 3) return cb?.({ ok: false, err: 'Lozinka mora imati barem 3 znaka.' });
      if (store.registered[low]) return cb?.({ ok: false, err: 'Taj nadimak je već registriran.' });
      store.registered[low] = { name: rawName, pass, color };
      persistStore();
      isGuest = false;
    } else if (mode === 'login') {
      const reg = store.registered[low];
      if (!reg) return cb?.({ ok: false, err: 'Nadimak nije registriran.' });
      if (reg.pass !== pass) return cb?.({ ok: false, err: 'Pogrešna lozinka.' });
      finalName = reg.name;
      finalColor = color || reg.color;
      store.registered[low].color = finalColor;
      persistStore();
      isGuest = false;
    } else {
      if (low === 'admin' || store.registered[low]) {
        return cb?.({ ok: false, err: 'Taj nadimak je zaštićen. Odaberi drugi gost nadimak.' });
      }
    }

    const userObj = {
      id: socket.id,
      name: finalName,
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
      pinnedNotice: store.pinnedNotice || ''
    });

    io.emit('sys', `${isAdmin ? '👑 ' : ''}${finalName} je ušao/la u sobu.`);
    broadcastUserList();
    if (isAdmin) sendAdminData(socket);
  });

  socket.on('resume', (data, cb) => {
    const token = String(data?.token || '');
    const low = String(data?.name || '').toLowerCase();
    if (!token || !low) return cb?.({ ok: false });

    if (disconnectTimers.has(low)) {
      clearTimeout(disconnectTimers.get(low));
      disconnectTimers.delete(low);
    }

    let found = null;
    for (const [sid, u] of users.entries()) {
      if (u.name.toLowerCase() === low && u.token === token) {
        users.delete(sid);
        u.id = socket.id;
        users.set(socket.id, u);
        found = u;
        break;
      }
    }
    if (!found) return cb?.({ ok: false });
    broadcastUserList();
    cb?.({ ok: true, user: found, mainHistory, pinnedNotice: store.pinnedNotice || '' });
  });

  socket.on('getPvtHistory', (data, cb) => {
    const u = users.get(socket.id);
    if (!u) return cb?.({ history: [] });
    const partner = String(data?.partnerName || '').trim();
    if (!partner) return cb?.({ history: [] });
    const k = pvtKey(u.name, partner);
    cb?.({ history: pvtHistory.get(k) || [] });
  });

  socket.on('changeColor', (color) => {
    const u = users.get(socket.id);
    if (!u || typeof color !== 'string') return;
    u.color = color;
    const low = u.name.toLowerCase();
    if (store.registered[low]) {
      store.registered[low].color = color;
      persistStore();
    }
    broadcastUserList();
  });

  socket.on('updateStatus', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const allowed = ['online', 'busy', 'away'];
    u.statusState = allowed.includes(data?.state) ? data.state : 'online';
    u.statusText = String(data?.text || '').trim().slice(0, 60);
    broadcastUserList();
  });

  socket.on('setPinnedNotice', (text) => {
    const u = users.get(socket.id);
    if (!u || !u.isAdmin) return;
    store.pinnedNotice = String(text || '').trim().slice(0, 180);
    persistStore();
    io.emit('pinnedNoticeUpdated', store.pinnedNotice);
  });

  // Tekstualne poruke + igrice u glavnoj sobi
  socket.on('pubMsg', (payload) => {
    const u = users.get(socket.id);
    if (!u) return;
    if (store.muted.includes(u.name.toLowerCase())) {
      return socket.emit('sys', '🔇 Utišani ste i ne možete slati poruke.');
    }
    const rawText = typeof payload === 'string' ? payload : String(payload?.text || '');
    const text = rawText.trim().slice(0, 600);
    if (!text) return;
    if (!checkFlood(u, false)) return;

    // Provjera igrica (/kocka, /novcic, /8ball, /rulet)
    const gameHtml = handleGameCommand(u, text);
    if (gameHtml) {
      const msgObj = {
        msgId: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        from: u.name,
        color: u.color,
        isAdmin: u.isAdmin,
        time: nowTime(),
        rawText: text,
        html: `<div class="game-box">${gameHtml}</div>`,
        isGame: true
      };
      pushMainHistory(msgObj);
      io.emit('pubMsg', msgObj);
      return;
    }

    const replyTo = typeof payload === 'object' ? sanitizeReply(payload?.replyTo) : null;
    const msgObj = {
      msgId: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      from: u.name,
      color: u.color,
      isAdmin: u.isAdmin,
      time: nowTime(),
      rawText: text,
      html: formatMessageHtml(text),
      replyTo,
      ts: Date.now()
    };
    pushMainHistory(msgObj);
    io.emit('pubMsg', msgObj);
  });

  // Tekstualne poruke + igrice u PVT
  socket.on('pvtMsg', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const toName = String(data?.toName || '').trim();
    const text = String(data?.text || '').trim().slice(0, 600);
    if (!toName || !text) return;
    if (!checkFlood(u, false)) return;

    const gameHtml = handleGameCommand(u, text);
    const replyTo = sanitizeReply(data?.replyTo);

    const msgObj = {
      msgId: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      fromName: u.name,
      fromColor: u.color,
      fromAdmin: u.isAdmin,
      toName,
      time: nowTime(),
      rawText: text,
      html: gameHtml ? `<div class="game-box">${gameHtml}</div>` : formatMessageHtml(text),
      replyTo: gameHtml ? null : replyTo,
      ts: Date.now()
    };

    pushPvtHistory(u.name, toName, msgObj);
    socket.emit('pvtMsg', msgObj);

    for (const [sid, target] of users.entries()) {
      if (target.name.toLowerCase() === toName.toLowerCase() && sid !== socket.id) {
        io.to(sid).emit('pvtMsg', msgObj);
      }
    }
  });

  // Uređivanje poruke unutar 60s
  socket.on('editMsg', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const msgId = String(data?.msgId || '');
    const newText = String(data?.text || '').trim().slice(0, 600);
    if (!msgId || !newText) return;

    const target = mainHistory.find(m => m.msgId === msgId);
    if (!target || target.from.toLowerCase() !== u.name.toLowerCase()) return;
    if (Date.now() - (target.ts || 0) > 65000) return;

    target.rawText = newText;
    target.html = formatMessageHtml(newText) + ' <span class="edited-tag">(uređeno)</span>';
    io.emit('msgEdited', { msgId, html: target.html, rawText: newText });
  });

  // Brze ankete
  socket.on('createPoll', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    if (store.muted.includes(u.name.toLowerCase())) return;
    if (!checkFlood(u, true)) return;

    const question = String(data?.question || '').trim().slice(0, 120);
    const rawOpts = Array.isArray(data?.options) ? data.options : [];
    const cleanOpts = rawOpts.map(o => String(o || '').trim().slice(0, 60)).filter(Boolean).slice(0, 4);
    if (!question || cleanOpts.length < 2) return;

    const room = data?.room === 'pvt' ? 'pvt' : 'main';
    const toName = String(data?.toName || '').trim();
    const pollId = 'poll_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

    const pollObj = {
      id: pollId,
      question,
      from: u.name,
      room,
      pvtKey: room === 'pvt' ? pvtKey(u.name, toName) : 'main',
      options: cleanOpts.map(text => ({ text, votes: [] }))
    };
    polls.set(pollId, pollObj);

    const serialized = serializePoll(pollObj);
    if (room === 'main') {
      const msgObj = {
        msgId: pollId,
        from: u.name,
        color: u.color,
        isAdmin: u.isAdmin,
        time: nowTime(),
        rawText: '📊 Anketa: ' + question,
        html: '',
        poll: serialized
      };
      pushMainHistory(msgObj);
      io.emit('pubMsg', msgObj);
    } else if (toName) {
      const msgObj = {
        msgId: pollId,
        fromName: u.name,
        fromColor: u.color,
        fromAdmin: u.isAdmin,
        toName,
        time: nowTime(),
        rawText: '📊 Anketa: ' + question,
        html: '',
        poll: serialized
      };
      pushPvtHistory(u.name, toName, msgObj);
      socket.emit('pvtMsg', msgObj);
      for (const [sid, target] of users.entries()) {
        if (target.name.toLowerCase() === toName.toLowerCase() && sid !== socket.id) {
          io.to(sid).emit('pvtMsg', msgObj);
        }
      }
    }
  });

  socket.on('votePoll', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const pollId = String(data?.pollId || '');
    const optIdx = Number(data?.optIdx);
    const p = polls.get(pollId);
    if (!p || !p.options[optIdx]) return;

    // Ukloni prethodni glas istog korisnika
    p.options.forEach(o => {
      o.votes = o.votes.filter(v => v.toLowerCase() !== u.name.toLowerCase());
    });
    p.options[optIdx].votes.push(u.name);

    const serialized = serializePoll(p);
    // Ažuriraj i u povijesti
    const hMain = mainHistory.find(m => m.msgId === pollId);
    if (hMain) hMain.poll = serialized;

    if (p.room === 'main') {
      io.emit('pollUpdated', serialized);
    } else {
      const arr = pvtHistory.get(p.pvtKey);
      const hPvt = arr?.find(m => m.msgId === pollId);
      if (hPvt) hPvt.poll = serialized;
      const parts = p.pvtKey.split('__');
      for (const [sid, target] of users.entries()) {
        if (parts.includes(target.name.toLowerCase())) {
          io.to(sid).emit('pollUpdated', serialized);
        }
      }
    }
  });

  // Slike
  socket.on('pubImg', (data) => {
    const u = users.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    const img = String(data?.img || '');
    if (!img.startsWith('data:image/') || img.length > 500000) return;
    if (!checkFlood(u, true)) return;

    const msgId = 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msgObj = { msgId, from: u.name, color: u.color, isAdmin: u.isAdmin, time: nowTime(), rawText: '📷 Slika', html };
    pushMainHistory(msgObj);
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtImg', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const toName = String(data?.toName || '').trim();
    const img = String(data?.img || '');
    if (!toName || !img.startsWith('data:image/') || img.length > 500000) return;
    if (!checkFlood(u, true)) return;

    const msgId = 'pimg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="img-wrap" data-msgid="${msgId}"><img class="chat-img" src="${img}" onclick="openLightbox(this.src)" /><button class="del-img-btn" onclick="deleteImg('${msgId}')">🗑️ Obriši sliku</button></div>`;
    const msgObj = { msgId, fromName: u.name, fromColor: u.color, fromAdmin: u.isAdmin, toName, time: nowTime(), rawText: '📷 Slika', html };
    pushPvtHistory(u.name, toName, msgObj);
    socket.emit('pvtMsg', msgObj);
    for (const [sid, target] of users.entries()) {
      if (target.name.toLowerCase() === toName.toLowerCase() && sid !== socket.id) {
        io.to(sid).emit('pvtMsg', msgObj);
      }
    }
  });

  socket.on('deleteImg', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const msgId = String(data?.msgId || '');
    if (data?.room === 'main') {
      const m = mainHistory.find(x => x.msgId === msgId);
      if (m && (u.isAdmin || m.from.toLowerCase() === u.name.toLowerCase())) {
        m.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
        io.emit('imgDeleted', { msgId });
      }
    } else if (data?.toName) {
      const k = pvtKey(u.name, data.toName);
      const arr = pvtHistory.get(k) || [];
      const m = arr.find(x => x.msgId === msgId);
      if (m && (u.isAdmin || m.fromName.toLowerCase() === u.name.toLowerCase())) {
        m.html = `<div class="deleted-img-note">🗑️ Slika je obrisana.</div>`;
        socket.emit('imgDeleted', { msgId });
        for (const [sid, target] of users.entries()) {
          if (target.name.toLowerCase() === String(data.toName).toLowerCase()) io.to(sid).emit('imgDeleted', { msgId });
        }
      }
    }
  });

  // Glasovne poruke
  socket.on('pubVoice', (data) => {
    const u = users.get(socket.id);
    if (!u || store.muted.includes(u.name.toLowerCase())) return;
    const audio = String(data?.audio || '');
    if (!audio.startsWith('data:audio/') || audio.length > 650000) return;
    if (!checkFlood(u, true)) return;

    const msgId = 'voc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msgObj = { msgId, from: u.name, color: u.color, isAdmin: u.isAdmin, time: nowTime(), rawText: '🎤 Glasovna poruka', html };
    pushMainHistory(msgObj);
    io.emit('pubMsg', msgObj);
  });

  socket.on('pvtVoice', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const toName = String(data?.toName || '').trim();
    const audio = String(data?.audio || '');
    if (!toName || !audio.startsWith('data:audio/') || audio.length > 650000) return;
    if (!checkFlood(u, true)) return;

    const msgId = 'pvoc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const html = `<div class="voice-wrap" data-msgid="${msgId}"><audio controls preload="metadata" src="${audio}"></audio><button class="del-img-btn" onclick="deleteVoice('${msgId}')">🗑️ Obriši snimku</button></div>`;
    const msgObj = { msgId, fromName: u.name, fromColor: u.color, fromAdmin: u.isAdmin, toName, time: nowTime(), rawText: '🎤 Glasovna poruka', html };
    pushPvtHistory(u.name, toName, msgObj);
    socket.emit('pvtMsg', msgObj);
    for (const [sid, target] of users.entries()) {
      if (target.name.toLowerCase() === toName.toLowerCase() && sid !== socket.id) io.to(sid).emit('pvtMsg', msgObj);
    }
  });

  socket.on('deleteVoice', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const msgId = String(data?.msgId || '');
    if (data?.room === 'main') {
      const m = mainHistory.find(x => x.msgId === msgId);
      if (m && (u.isAdmin || m.from.toLowerCase() === u.name.toLowerCase())) {
        m.html = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
        io.emit('voiceDeleted', { msgId });
      }
    } else if (data?.toName) {
      const k = pvtKey(u.name, data.toName);
      const arr = pvtHistory.get(k) || [];
      const m = arr.find(x => x.msgId === msgId);
      if (m && (u.isAdmin || m.fromName.toLowerCase() === u.name.toLowerCase())) {
        m.html = `<div class="deleted-img-note">🗑️ Glasovna poruka je obrisana.</div>`;
        socket.emit('voiceDeleted', { msgId });
        for (const [sid, target] of users.entries()) {
          if (target.name.toLowerCase() === String(data.toName).toLowerCase()) io.to(sid).emit('voiceDeleted', { msgId });
        }
      }
    }
  });

  socket.on('typing', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const toName = String(data?.toName || '').toLowerCase();
    for (const [sid, target] of users.entries()) {
      if (target.name.toLowerCase() === toName) io.to(sid).emit('typing', { fromName: u.name });
    }
  });

  // Admin akcije
  socket.on('deleteMsg', (data) => {
    const u = users.get(socket.id);
    if (!u || !u.isAdmin) return;
    const msgId = String(data?.msgId || '');
    const idx = mainHistory.findIndex(m => m.msgId === msgId);
    if (idx !== -1) mainHistory.splice(idx, 1);
    io.emit('msgDeleted', { msgId });
  });

  socket.on('clearMain', () => {
    const u = users.get(socket.id);
    if (!u || !u.isAdmin) return;
    mainHistory.length = 0;
    io.emit('clearMain', u.name);
  });

  socket.on('getAdminData', () => {
    const u = users.get(socket.id);
    if (u?.isAdmin) sendAdminData(socket);
  });

  socket.on('adminAction', (data) => {
    const u = users.get(socket.id);
    if (!u || !u.isAdmin) return;
    const type = data?.type;
    const targetName = String(data?.name || '').trim();
    const low = targetName.toLowerCase();
    if (!low || low === u.name.toLowerCase()) return;

    if (type === 'mute') {
      if (!store.muted.includes(low)) store.muted.push(low);
      io.emit('sys', `🔇 Admin 👑 ${u.name} je utišao/la korisnika ${targetName}.`);
    } else if (type === 'unmute') {
      store.muted = store.muted.filter(x => x !== low);
      io.emit('sys', `🔊 Admin 👑 ${u.name} je vratio/la glas korisniku ${targetName}.`);
    } else if (type === 'kick') {
      if (!store.kicked.includes(low)) store.kicked.push(low);
      for (const [sid, tu] of users.entries()) {
        if (tu.name.toLowerCase() === low) {
          if (tu.isGuest) purgeGuestPvt(tu.name);
          users.delete(sid);
          io.to(sid).emit('forceLogout', 'Izbačeni ste iz sobe od strane Admina.');
        }
      }
      io.emit('sys', `👢 Admin 👑 ${u.name} je izbacio/la korisnika ${targetName}.`);
    } else if (type === 'unkick') {
      store.kicked = store.kicked.filter(x => x !== low);
    } else if (type === 'ban') {
      if (!store.banned.includes(low)) store.banned.push(low);
      for (const [sid, tu] of users.entries()) {
        if (tu.name.toLowerCase() === low) {
          if (tu.isGuest) purgeGuestPvt(tu.name);
          users.delete(sid);
          io.to(sid).emit('forceLogout', 'Banovani ste iz chata od strane Admina.');
        }
      }
      io.emit('sys', `⛔ Admin 👑 ${u.name} je banovao/la korisnika ${targetName}.`);
    } else if (type === 'unban') {
      store.banned = store.banned.filter(x => x !== low);
    } else if (type === 'delReg') {
      delete store.registered[low];
    }

    persistStore();
    broadcastUserList();
    sendAdminData(socket);
  });

  // Eksplicitna odjava
  socket.on('explicitLogout', () => {
    const u = users.get(socket.id);
    if (!u) return;
    const low = u.name.toLowerCase();
    if (disconnectTimers.has(low)) {
      clearTimeout(disconnectTimers.get(low));
      disconnectTimers.delete(low);
    }
    if (u.isGuest) purgeGuestPvt(u.name);
    users.delete(socket.id);
    io.emit('sys', `${u.isAdmin ? '👑 ' : ''}${u.name} se odjavio/la.`);
    broadcastUserList();
  });

  // Prekid veze (5-minutna odgoda za mobitele)
  socket.on('disconnect', () => {
    const u = users.get(socket.id);
    if (!u) return;
    const low = u.name.toLowerCase();
    if (disconnectTimers.has(low)) clearTimeout(disconnectTimers.get(low));

    const timer = setTimeout(() => {
      disconnectTimers.delete(low);
      const current = users.get(u.id);
      if (current && current.id === u.id) {
        if (current.isGuest) purgeGuestPvt(current.name);
        users.delete(u.id);
        io.emit('sys', `${current.isAdmin ? '👑 ' : ''}${current.name} je napustio/la sobu.`);
        broadcastUserList();
      }
    }, 300000);

    disconnectTimers.set(low, timer);
  });
});

server.listen(PORT, () => {
  console.log('Balkanci Chat v7.2 radi na portu ' + PORT);
});
