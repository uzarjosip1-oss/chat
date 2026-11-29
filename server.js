const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*" },
    transports: ['websocket', 'polling'],
    allowEIO3: true,
    pingInterval: 25000,
    pingTimeout: 60000,
    perMessageDeflate: false
});

const ADMIN_LOZINKA = "tajna123"; // <-- OVDJE PROMIJENI ADMIN LOZINKU
const GRACE_PERIOD_MS = 60000; // 60 sekundi odgode za mobitele prije objave izlaska

const users = {};          // socket.id -> userObj
const sessions = {};       // token -> userObj
const disconnectTimers = new Map(); // token -> timeoutId
const regUsers = {};
const banned = new Map();
const kicked = new Map();
const colors = ['#f38ba8','#fab387','#f9e2af','#a6e3a1','#89dceb','#89b4fa','#cba6f7'];

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/ping', (req, res) => {
    res.status(200).send('OK');
});

const esc = s => String(s || '').replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

const YT_REGEX = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^&\s<]+&)*v=|embed\/|v\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/gi;

const fmt = t => esc(t).replace(
    YT_REGEX,
    (match, videoId) => `<br><div class="yt"><iframe src="https://www.youtube.com/embed/${videoId}?rel=0&playsinline=1" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" frameborder="0" allowfullscreen></iframe><button type="button" class="yt-pin-btn" onclick="openMiniPlayer('${videoId}')">📌 Pusti u mini-playeru (radi i u PVT)</button></div><br>`
);

const getIp = s => (s.handshake.headers['x-forwarded-for'] || s.handshake.address).split(',')[0].trim();

let userListTimer = null;
function updateUsers() {
    if (userListTimer) return;
    userListTimer = setTimeout(() => {
        userListTimer = null;
        const unique = new Map();
        for (const u of Object.values(users)) {
            unique.set(u.token, {
                id: u.id,
                name: u.name,
                isAdmin: u.isAdmin,
                isReg: u.isReg,
                color: u.color
            });
        }
        const list = Array.from(unique.values())
            .sort((a,b) => (b.isAdmin - a.isAdmin) || (b.isReg - a.isReg) || a.name.localeCompare(b.name));
        io.emit('userList', list);
    }, 80);
}

function sendAdmin(socket) {
    const now = Date.now();
    for (const [ip, d] of kicked) {
        if (d.exp <= now) kicked.delete(ip);
    }
    socket.emit('adminData', {
        banned: Array.from(banned.values()),
        kicked: Array.from(kicked.values()),
        reg: Object.entries(regUsers).map(([k, v]) => ({ key: k, name: v.name, time: v.time }))
    });
}

function removeUserCompletely(token, announce = true) {
    const u = sessions[token];
    if (!u) return;
    if (disconnectTimers.has(token)) {
        clearTimeout(disconnectTimers.get(token));
        disconnectTimers.delete(token);
    }
    delete sessions[token];
    for (const [sid, usr] of Object.entries(users)) {
        if (usr.token === token) delete users[sid];
    }
    updateUsers();
    if (announce) {
        io.emit('sys', `${u.name} je napustio/la sobu.`);
    }
}

io.on('connection', (socket) => {
    const ip = getIp(socket);

    socket.on('resumeSession', ({ token }) => {
        if (!token || !sessions[token]) {
            return socket.emit('sessionExpired');
        }
        const existing = sessions[token];

        if (banned.has(ip) && !existing.isAdmin) {
            removeUserCompletely(token, false);
            return socket.emit('kicked', 'Trajno ste banani s chata.');
        }

        if (disconnectTimers.has(token)) {
            clearTimeout(disconnectTimers.get(token));
            disconnectTimers.delete(token);
        }

        for (const [sid, usr] of Object.entries(users)) {
            if (usr.token === token && sid !== socket.id) {
                delete users[sid];
            }
        }

        existing.id = socket.id;
        existing.ip = ip;
        users[socket.id] = existing;

        socket.emit('loginSuccess', {
            id: socket.id,
            name: existing.name,
            isAdmin: existing.isAdmin,
            token: existing.token,
            silent: true
        });
        updateUsers();
    });

    socket.on('auth', ({ mode, username, password, adminPass, silent }) => {
        if (banned.has(ip) && mode !== 'admin') return socket.emit('authError', 'Trajno ste banani.');
        if (kicked.has(ip) && mode !== 'admin') {
            if (Date.now() < kicked.get(ip).exp) {
                const mins = Math.ceil((kicked.get(ip).exp - Date.now()) / 60000);
                return socket.emit('authError', `Kickani ste (još ${mins} min zabrane).`);
            }
            kicked.delete(ip);
        }

        const name = esc((username || '').trim()).substring(0, 16);
        const key = name.toLowerCase();
        if (name.length < 2) return socket.emit('authError', 'Nadimak mora imati barem 2 znaka.');

        let existingToken = null;
        for (const [tok, u] of Object.entries(sessions)) {
            if (u.name.toLowerCase() === key) {
                if (disconnectTimers.has(tok) || silent) {
                    existingToken = tok;
                    break;
                } else {
                    return socket.emit('authError', 'Nadimak je trenutno zauzet.');
                }
            }
        }

        let isAdmin = false, isReg = false;
        if (mode === 'admin') {
            if (adminPass !== ADMIN_LOZINKA) return socket.emit('authError', 'Pogrešna admin lozinka!');
            isAdmin = isReg = true;
        } else if (mode === 'register') {
            if (!password || password.length < 4) return socket.emit('authError', 'Lozinka mora imati min. 4 znaka.');
            if (regUsers[key]) return socket.emit('authError', 'Taj nadimak je već registriran.');
            regUsers[key] = { name, pass: password, time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) };
            isReg = true;
        } else if (mode === 'login') {
            if (!regUsers[key] || regUsers[key].pass !== password) return socket.emit('authError', 'Pogrešan nadimak ili lozinka.');
            isReg = true;
        } else if (regUsers[key]) {
            return socket.emit('authError', 'Nadimak je rezerviran za registriranog člana.');
        }

        if (existingToken) {
            if (disconnectTimers.has(existingToken)) {
                clearTimeout(disconnectTimers.get(existingToken));
                disconnectTimers.delete(existingToken);
            }
            const u = sessions[existingToken];
            for (const [sid, usr] of Object.entries(users)) {
                if (usr.token === existingToken) delete users[sid];
            }
            u.id = socket.id;
            u.ip = ip;
            u.isAdmin = isAdmin;
            u.isReg = isReg;
            users[socket.id] = u;

            socket.emit('loginSuccess', { id: socket.id, name: u.name, isAdmin: u.isAdmin, token: existingToken, silent: true });
            updateUsers();
            return;
        }

        const token = crypto.randomBytes(16).toString('hex');
        const userObj = {
            id: socket.id,
            token,
            name,
            isAdmin,
            isReg,
            ip,
            color: isAdmin ? '#f38ba8' : colors[Math.floor(Math.random()*colors.length)]
        };

        users[socket.id] = userObj;
        sessions[token] = userObj;

        socket.emit('loginSuccess', { id: socket.id, name, isAdmin, token, silent: false });
        updateUsers();
        if (!silent) {
            io.emit('sys', `${name} (${isAdmin ? 'Admin' : isReg ? 'Član' : 'Gost'}) je ušao/la u sobu.`);
        }
    });

    socket.on('pubMsg', (m, ack) => {
        const u = users[socket.id];
        if (u && m && String(m).trim()) {
            io.emit('pubMsg', {
                id: u.id,
                name: u.name,
                color: u.color,
                isAdmin: u.isAdmin,
                isReg: u.isReg,
                text: fmt(String(m).substring(0, 600)),
                time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
            });
            if (typeof ack === 'function') ack({ ok: true });
        } else {
            if (typeof ack === 'function') ack({ ok: false, reason: 'not_auth' });
        }
    });

    socket.on('prvMsg', ({ to, toName, m }, ack) => {
        const s = users[socket.id];
        let r = users[to];
        if (!r && toName) {
            r = Object.values(users).find(u => u.name.toLowerCase() === String(toName).toLowerCase());
        }
        if (s && r && m && String(m).trim()) {
            const p = {
                fromId: s.id,
                fromName: s.name,
                color: s.color,
                toId: r.id,
                toName: r.name,
                text: fmt(String(m).substring(0, 600)),
                time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
            };
            socket.emit('prvMsg', p);
            if (r.id !== socket.id) io.to(r.id).emit('prvMsg', p);
            if (typeof ack === 'function') ack({ ok: true, targetId: r.id });
        } else {
            if (typeof ack === 'function') ack({ ok: false, reason: !s ? 'not_auth' : 'offline' });
        }
    });

    socket.on('getAdmin', () => {
        if (users[socket.id] && users[socket.id].isAdmin) sendAdmin(socket);
    });

    socket.on('adminCmd', ({ act, id, targetIp, key }) => {
        if (!users[socket.id] || !users[socket.id].isAdmin) return;
        const t = users[id];
        const time = new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});

        if (act === 'clear') {
            io.emit('clear');
            io.emit('sys', 'Admin je očistio glavnu sobu.');
        } else if (act === 'kick' && t && !t.isAdmin) {
            kicked.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', exp: Date.now() + 600000, time });
            const ts = io.sockets.sockets.get(t.id);
            if (ts) { ts.emit('kicked', 'Kickani ste na 10 minuta.'); ts.disconnect(); }
            removeUserCompletely(t.token, false);
            io.emit('sys', `Admin je kickao korisnika ${t.name}.`);
        } else if (act === 'ban' && t && !t.isAdmin) {
            banned.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', time });
            const ts = io.sockets.sockets.get(t.id);
            if (ts) { ts.emit('kicked', 'Trajno ste banani s chata.'); ts.disconnect(); }
            removeUserCompletely(t.token, false);
            io.emit('sys', `Admin je trajno banao korisnika ${t.name}.`);
        } else if (act === 'unban' && targetIp) {
            banned.delete(targetIp);
        } else if (act === 'unkick' && targetIp) {
            kicked.delete(targetIp);
        } else if (act === 'delReg' && key) {
            delete regUsers[key];
            for (const [tok, u] of Object.entries(sessions)) {
                if (u.name.toLowerCase() === key && !u.isAdmin) {
                    const ts = io.sockets.sockets.get(u.id);
                    if (ts) { ts.emit('kicked', 'Vaš račun je obrisan od strane admina.'); ts.disconnect(); }
                    removeUserCompletely(tok, false);
                }
            }
        }
        sendAdmin(socket);
    });

    socket.on('disconnect', () => {
        const u = users[socket.id];
        if (u) {
            delete users[socket.id];
            const stillConnected = Object.values(users).some(usr => usr.token === u.token);
            if (!stillConnected && !disconnectTimers.has(u.token)) {
                const timer = setTimeout(() => {
                    removeUserCompletely(u.token, true);
                }, GRACE_PERIOD_MS);
                disconnectTimers.set(u.token, timer);
            }
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat radi na portu ${PORT}`));
