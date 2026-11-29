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
const GUEST_GRACE_MS = 35000;
const AUTH_GRACE_MS = 60000;

const users = {};          // socket.id -> userObj
const sessions = {};       // sessionToken -> userObj
const disconnectTimers = {}; // sessionToken -> timeoutId
const regUsers = {};       // lowerName -> { name, pass, time }
const banned = new Map();
const kicked = new Map();
const colors = ['#f38ba8','#fab387','#f9e2af','#a6e3a1','#89dceb','#89b4fa','#cba6f7'];

app.get('/ping', (req, res) => res.status(200).send('OK'));
app.use(express.static(path.join(__dirname, 'public')));

const esc = s => String(s || '').replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

const fmt = t => esc(t).replace(
    /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^<\s]*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g,
    '<div class="yt-wrap"><div class="yt"><iframe src="https://www.youtube.com/embed/$1?rel=0" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" frameborder="0" allowfullscreen></iframe></div><button type="button" class="yt-pin-btn" onclick="pinYt(\'$1\')">📌 Pusti u mini-playeru (radi i u PVT)</button></div>'
);

const getIp = s => (s.handshake.headers['x-forwarded-for'] || s.handshake.address || '').split(',')[0].trim();

let userListTimer = null;
function updateUsers() {
    if (userListTimer) return;
    userListTimer = setTimeout(() => {
        userListTimer = null;
        const list = Object.values(sessions).map(u => ({
            id: u.id,
            name: u.name,
            isAdmin: u.isAdmin,
            isReg: u.isReg,
            color: u.color
        })).sort((a,b) => (b.isAdmin - a.isAdmin) || (b.isReg - a.isReg));
        io.emit('userList', list);
    }, 80);
}

function forceDropSession(token, notifyMsg) {
    if (disconnectTimers[token]) {
        clearTimeout(disconnectTimers[token]);
        delete disconnectTimers[token];
    }
    const oldUser = sessions[token];
    if (!oldUser) return;
    const oldSock = io.sockets.sockets.get(oldUser.id);
    delete users[oldUser.id];
    delete sessions[token];
    if (oldSock) {
        if (notifyMsg) oldSock.emit('kicked', notifyMsg);
        oldSock.disconnect(true);
    }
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

io.on('connection', (socket) => {
    const ip = getIp(socket);

    socket.on('resumeSession', ({ token }, cb) => {
        if (!token || !sessions[token]) {
            if (typeof cb === 'function') cb({ ok: false });
            return;
        }
        const u = sessions[token];
        if (banned.has(ip) && !u.isAdmin) {
            forceDropSession(token, 'Trajno ste banani.');
            updateUsers();
            if (typeof cb === 'function') cb({ ok: false });
            return;
        }
        if (disconnectTimers[token]) {
            clearTimeout(disconnectTimers[token]);
            delete disconnectTimers[token];
        }
        if (u.id && u.id !== socket.id) {
            delete users[u.id];
        }
        u.id = socket.id;
        u.ip = ip;
        users[socket.id] = u;

        socket.emit('loginSuccess', { id: socket.id, name: u.name, isAdmin: u.isAdmin, token, resumed: true });
        updateUsers();
        if (typeof cb === 'function') cb({ ok: true });
    });

    socket.on('auth', ({ mode, username, password, adminPass }) => {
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

        const existingEntry = Object.entries(sessions).find(([, u]) => u.name.toLowerCase() === key);
        if (existingEntry) {
            const [oldToken] = existingEntry;
            const isHanging = Boolean(disconnectTimers[oldToken]);
            if (isAdmin || isReg || isHanging) {
                forceDropSession(oldToken, isHanging ? null : 'Prijavili ste se s drugog uređaja ili prozora.');
            } else {
                return socket.emit('authError', 'Nadimak je trenutno zauzet.');
            }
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

        socket.emit('loginSuccess', { id: socket.id, name, isAdmin, token, resumed: false });
        updateUsers();
        io.emit('sys', `${name} (${isAdmin ? 'Admin' : isReg ? 'Član' : 'Gost'}) je ušao/la u sobu.`);
    });

    socket.on('pubMsg', (m, cb) => {
        const u = users[socket.id];
        if (!u) {
            if (typeof cb === 'function') cb({ ok: false, reason: 'no_session' });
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
            if (typeof cb === 'function') cb({ ok: true });
        }
    });

    socket.on('prvMsg', ({ to, toName, m }, cb) => {
        const s = users[socket.id];
        if (!s) {
            if (typeof cb === 'function') cb({ ok: false, reason: 'no_session' });
            return;
        }
        let r = users[to] || Object.values(sessions).find(u => u.id === to);
        if (!r && toName) {
            r = Object.values(sessions).find(u => u.name.toLowerCase() === String(toName).toLowerCase());
        }
        if (!r) {
            if (typeof cb === 'function') cb({ ok: false, reason: 'offline' });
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
            if (typeof cb === 'function') cb({ ok: true });
        }
    });

    socket.on('getAdmin', () => {
        if (users[socket.id] && users[socket.id].isAdmin) sendAdmin(socket);
    });

    socket.on('adminCmd', ({ act, id, targetIp, key }) => {
        if (!users[socket.id] || !users[socket.id].isAdmin) return;
        const t = users[id] || Object.values(sessions).find(u => u.id === id);
        const time = new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});

        if (act === 'clear') {
            io.emit('clear');
            io.emit('sys', 'Admin je očistio glavnu sobu.');
        } else if (act === 'kick' && t && !t.isAdmin) {
            kicked.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', exp: Date.now() + 600000, time });
            forceDropSession(t.token, 'Kickani ste na 10 minuta.');
            updateUsers();
            io.emit('sys', `Admin je kickao korisnika ${t.name}.`);
        } else if (act === 'ban' && t && !t.isAdmin) {
            banned.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', time });
            forceDropSession(t.token, 'Trajno ste banani s chata.');
            updateUsers();
            io.emit('sys', `Admin je trajno banao korisnika ${t.name}.`);
        } else if (act === 'unban' && targetIp) {
            banned.delete(targetIp);
        } else if (act === 'unkick' && targetIp) {
            kicked.delete(targetIp);
        } else if (act === 'delReg' && key) {
            delete regUsers[key];
            for (const u of Object.values(sessions)) {
                if (u.name.toLowerCase() === key && !u.isAdmin) {
                    forceDropSession(u.token, 'Vaš račun je obrisan od strane admina.');
                }
            }
            updateUsers();
        }
        sendAdmin(socket);
    });

    socket.on('disconnect', () => {
        const u = users[socket.id];
        if (!u) return;
        delete users[socket.id];
        const token = u.token;
        const grace = (u.isAdmin || u.isReg) ? AUTH_GRACE_MS : GUEST_GRACE_MS;

        if (disconnectTimers[token]) clearTimeout(disconnectTimers[token]);
        disconnectTimers[token] = setTimeout(() => {
            delete disconnectTimers[token];
            if (sessions[token] && !users[sessions[token].id]) {
                const n = sessions[token].name;
                delete sessions[token];
                updateUsers();
                io.emit('sys', `${n} je napustio/la sobu.`);
            }
        }, grace);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat v3.4 radi na portu ${PORT}`));
