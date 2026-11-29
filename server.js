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
    pingInterval: 25000,
    pingTimeout: 60000,
    allowEIO3: true
});

const ADMIN_LOZINKA = "tajna123"; // <-- OVDJE PROMIJENI ADMIN LOZINKU
const GRACE_PERIOD_MS = 60000;

const users = {};
const sessions = new Map();
const disconnectTimers = new Map();
const regUsers = {};
const banned = new Map();
const kicked = new Map();
const colors = ['#f38ba8','#fab387','#f9e2af','#a6e3a1','#89dceb','#89b4fa','#cba6f7'];

app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const esc = s => String(s || '').replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

const fmt = t => esc(t).replace(
    /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?[^\s<]*v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g,
    (match, vid) => `<div class="yt-card" data-vid="${vid}"><div class="yt"><iframe src="https://www.youtube.com/embed/${vid}?enablejsapi=1&playsinline=1&rel=0" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" frameborder="0" allowfullscreen></iframe></div><button type="button" class="yt-pin-btn" onclick="pinYouTube('${vid}')">📌 Pusti u mini-playeru (radi i u PVT)</button></div>`
);

const getIp = s => (s.handshake.headers['x-forwarded-for'] || s.handshake.address || '').split(',')[0].trim();

function updateUsers() {
    const list = Object.values(users).map(u => ({
        id: u.id,
        name: u.name,
        isAdmin: u.isAdmin,
        isReg: u.isReg,
        color: u.color
    })).sort((a,b) => (b.isAdmin - a.isAdmin) || (b.isReg - a.isReg));
    io.emit('userList', list);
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

function findUserByName(name) {
    const lower = String(name || '').toLowerCase();
    return Object.values(users).find(u => u.name.toLowerCase() === lower);
}

io.on('connection', (socket) => {
    const ip = getIp(socket);

    socket.on('resumeSession', ({ token }) => {
        if (!token || !sessions.has(token)) {
            return socket.emit('sessionExpired');
        }
        const sess = sessions.get(token);

        if (banned.has(ip) && !sess.isAdmin) {
            sessions.delete(token);
            return socket.emit('authError', 'Trajno ste banani.');
        }
        if (kicked.has(ip) && !sess.isAdmin) {
            if (Date.now() < kicked.get(ip).exp) {
                sessions.delete(token);
                const mins = Math.ceil((kicked.get(ip).exp - Date.now()) / 60000);
                return socket.emit('authError', `Kickani ste (još ${mins} min zabrane).`);
            }
            kicked.delete(ip);
        }

        const key = sess.name.toLowerCase();
        if (disconnectTimers.has(key)) {
            clearTimeout(disconnectTimers.get(key));
            disconnectTimers.delete(key);
        }

        for (const [oldId, u] of Object.entries(users)) {
            if (u.name.toLowerCase() === key && oldId !== socket.id) {
                delete users[oldId];
            }
        }

        sess.ip = ip;
        users[socket.id] = {
            id: socket.id,
            token,
            name: sess.name,
            isAdmin: sess.isAdmin,
            isReg: sess.isReg,
            ip,
            color: sess.color
        };

        socket.emit('loginSuccess', { id: socket.id, isAdmin: sess.isAdmin, token, silent: true });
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

        let wasGraceReconnecting = false;
        if (disconnectTimers.has(key)) {
            clearTimeout(disconnectTimers.get(key));
            disconnectTimers.delete(key);
            wasGraceReconnecting = true;
        }

        const existingUser = Object.values(users).find(u => u.name.toLowerCase() === key && u.id !== socket.id);
        if (existingUser) {
            if (silent && existingUser.ip === ip) {
                delete users[existingUser.id];
                wasGraceReconnecting = true;
            } else {
                return socket.emit('authError', 'Nadimak je trenutno zauzet.');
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

        const token = crypto.randomBytes(16).toString('hex');
        const color = isAdmin ? '#f38ba8' : colors[Math.floor(Math.random()*colors.length)];

        sessions.set(token, { name, isAdmin, isReg, color, ip });

        users[socket.id] = {
            id: socket.id,
            token,
            name,
            isAdmin,
            isReg,
            ip,
            color
        };

        socket.emit('loginSuccess', { id: socket.id, isAdmin, token, silent: Boolean(silent && wasGraceReconnecting) });
        updateUsers();

        if (!silent || !wasGraceReconnecting) {
            io.emit('sys', `${name} (${isAdmin ? 'Admin' : isReg ? 'Član' : 'Gost'}) je ušao/la u sobu.`);
        }
    });

    socket.on('pubMsg', (m, ack) => {
        const u = users[socket.id];
        if (!u) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'no_session' });
            return;
        }
        if (m && m.trim()) {
            io.emit('pubMsg', {
                id: u.id,
                name: u.name,
                color: u.color,
                isAdmin: u.isAdmin,
                isReg: u.isReg,
                text: fmt(m.substring(0, 600)),
                time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
            });
            if (typeof ack === 'function') ack({ ok: true });
        }
    });

    socket.on('prvMsg', ({ to, toName, m }, ack) => {
        const s = users[socket.id];
        if (!s) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'no_session' });
            return;
        }
        let r = users[to];
        if (!r && toName) {
            r = findUserByName(toName);
        }
        if (!r) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'offline' });
            return;
        }
        if (m && m.trim()) {
            const p = {
                fromId: s.id,
                fromName: s.name,
                color: s.color,
                toId: r.id,
                toName: r.name,
                text: fmt(m.substring(0, 600)),
                time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
            };
            socket.emit('prvMsg', p);
            if (r.id !== socket.id) io.to(r.id).emit('prvMsg', p);
            if (typeof ack === 'function') ack({ ok: true, newToId: r.id });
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
            if (t.token) sessions.delete(t.token);
            const ts = io.sockets.sockets.get(id);
            if (ts) { ts.emit('kicked', 'Kickani ste na 10 minuta.'); ts.disconnect(); }
            delete users[id];
            updateUsers();
            io.emit('sys', `Admin je kickao korisnika ${t.name}.`);
        } else if (act === 'ban' && t && !t.isAdmin) {
            banned.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', time });
            if (t.token) sessions.delete(t.token);
            const ts = io.sockets.sockets.get(id);
            if (ts) { ts.emit('kicked', 'Trajno ste banani s chata.'); ts.disconnect(); }
            delete users[id];
            updateUsers();
            io.emit('sys', `Admin je trajno banao korisnika ${t.name}.`);
        } else if (act === 'unban' && targetIp) {
            banned.delete(targetIp);
        } else if (act === 'unkick' && targetIp) {
            kicked.delete(targetIp);
        } else if (act === 'delReg' && key) {
            delete regUsers[key];
            for (const [sid, u] of Object.entries(users)) {
                if (u.name.toLowerCase() === key && !u.isAdmin) {
                    if (u.token) sessions.delete(u.token);
                    const ts = io.sockets.sockets.get(sid);
                    if (ts) { ts.emit('kicked', 'Vaš račun je obrisan od strane admina.'); ts.disconnect(); }
                    delete users[sid];
                }
            }
            updateUsers();
        }
        sendAdmin(socket);
    });

    socket.on('disconnect', () => {
        const u = users[socket.id];
        if (!u) return;

        const key = u.name.toLowerCase();
        const disconnectedSocketId = socket.id;

        if (disconnectTimers.has(key)) {
            clearTimeout(disconnectTimers.get(key));
        }

        const timer = setTimeout(() => {
            disconnectTimers.delete(key);
            if (users[disconnectedSocketId]) {
                const leftName = users[disconnectedSocketId].name;
                const tok = users[disconnectedSocketId].token;
                if (tok) sessions.delete(tok);
                delete users[disconnectedSocketId];
                updateUsers();
                io.emit('sys', `${leftName} je napustio/la sobu.`);
            }
        }, GRACE_PERIOD_MS);

        disconnectTimers.set(key, timer);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat radi na portu ${PORT}`));
