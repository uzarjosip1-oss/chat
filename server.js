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
    allowEIO3: true,
    perMessageDeflate: false
});

const ADMIN_LOZINKA = "tajna123"; // <-- OVDJE PROMIJENI ADMIN LOZINKU
const GUEST_GRACE_MS = 35000;
const AUTH_GRACE_MS = 60000;

const usersByToken = new Map();
const socketToToken = new Map();
const disconnectTimers = new Map();
const regUsers = {};
const banned = new Map();
const kicked = new Map();
const colors = ['#f38ba8','#fab387','#f9e2af','#a6e3a1','#89dceb','#89b4fa','#cba6f7'];

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.get('/ping', (req, res) => res.status(200).send('OK'));

const esc = s => String(s || '').replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^\s<]*&)?v=|embed\/|v\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[?&][^\s<]*)?/g;

const fmt = t => esc(t).replace(
    ytRegex,
    '<div class="yt-wrap"><div class="yt"><iframe src="https://www.youtube.com/embed/$1" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" frameborder="0" allowfullscreen></iframe></div><button type="button" class="yt-pin-btn" onclick="pinVideo(\'$1\')">📌 Pusti u mini-playeru (radi i u PVT)</button></div>'
);

const getIp = s => (s.handshake.headers['x-forwarded-for'] || s.handshake.address).split(',')[0].trim();

let userListTimer = null;
function scheduleUserList() {
    if (userListTimer) return;
    userListTimer = setTimeout(() => {
        userListTimer = null;
        const list = Array.from(usersByToken.values()).map(u => ({
            id: u.socketId,
            name: u.name,
            isAdmin: u.isAdmin,
            isReg: u.isReg,
            color: u.color
        })).sort((a,b) => (b.isAdmin - a.isAdmin) || (b.isReg - a.isReg));
        io.emit('userList', list);
    }, 80);
}

function forceLogoutToken(token, reason) {
    const existing = usersByToken.get(token);
    if (!existing) return;
    if (disconnectTimers.has(token)) {
        clearTimeout(disconnectTimers.get(token));
        disconnectTimers.delete(token);
    }
    usersByToken.delete(token);
    socketToToken.delete(existing.socketId);
    const oldSock = io.sockets.sockets.get(existing.socketId);
    if (oldSock) {
        if (reason) oldSock.emit('kicked', reason);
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

    socket.on('resumeSession', ({ token }) => {
        if (!token || !usersByToken.has(token)) {
            return socket.emit('sessionInvalid');
        }
        const u = usersByToken.get(token);
        if (banned.has(ip) && !u.isAdmin) {
            forceLogoutToken(token, 'Trajno ste banani.');
            return;
        }
        if (disconnectTimers.has(token)) {
            clearTimeout(disconnectTimers.get(token));
            disconnectTimers.delete(token);
        }
        socketToToken.delete(u.socketId);
        u.socketId = socket.id;
        u.ip = ip;
        socketToToken.set(socket.id, token);

        socket.emit('loginSuccess', { id: socket.id, isAdmin: u.isAdmin, token, silent: true });
        scheduleUserList();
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

        const existingEntry = Array.from(usersByToken.entries()).find(([, u]) => u.name.toLowerCase() === key);
        if (existingEntry) {
            const [oldToken] = existingEntry;
            const isHangingGuest = !isAdmin && !isReg && disconnectTimers.has(oldToken);
            if (isAdmin || isReg || isHangingGuest) {
                forceLogoutToken(oldToken, 'Prijavili ste se s drugog prozora ili uređaja.');
            } else {
                return socket.emit('authError', 'Nadimak je trenutno zauzet.');
            }
        }

        const token = crypto.randomBytes(16).toString('hex');
        const userObj = {
            token,
            socketId: socket.id,
            name,
            isAdmin,
            isReg,
            ip,
            color: isAdmin ? '#f38ba8' : colors[Math.floor(Math.random()*colors.length)]
        };

        usersByToken.set(token, userObj);
        socketToToken.set(socket.id, token);

        socket.emit('loginSuccess', { id: socket.id, isAdmin, token, silent: false });
        scheduleUserList();
        io.emit('sys', `${name} (${isAdmin ? 'Admin' : isReg ? 'Član' : 'Gost'}) je ušao/la u sobu.`);
    });

    socket.on('pubMsg', (m, ack) => {
        const token = socketToToken.get(socket.id);
        const u = token ? usersByToken.get(token) : null;
        if (!u) {
            if (typeof ack === 'function') ack({ ok: false, err: 'not_auth' });
            return;
        }
        if (m && m.trim()) {
            io.emit('pubMsg', {
                id: u.socketId,
                name: u.name,
                color: u.color,
                isAdmin: u.isAdmin,
                isReg: u.isReg,
                text: fmt(m.substring(0, 600)),
                time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
            });
        }
        if (typeof ack === 'function') ack({ ok: true });
    });

    socket.on('prvMsg', ({ to, toName, m }, ack) => {
        const token = socketToToken.get(socket.id);
        const s = token ? usersByToken.get(token) : null;
        if (!s) {
            if (typeof ack === 'function') ack({ ok: false, err: 'not_auth' });
            return;
        }

        let rToken = to ? socketToToken.get(to) : null;
        let r = rToken ? usersByToken.get(rToken) : null;
        if (!r && toName) {
            r = Array.from(usersByToken.values()).find(u => u.name.toLowerCase() === String(toName).toLowerCase());
        }

        if (!r) {
            if (typeof ack === 'function') ack({ ok: false, err: 'user_offline' });
            return;
        }

        if (m && m.trim()) {
            const p = {
                fromId: s.socketId,
                fromName: s.name,
                color: s.color,
                toId: r.socketId,
                toName: r.name,
                text: fmt(m.substring(0, 600)),
                time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
            };
            socket.emit('prvMsg', p);
            if (r.socketId !== socket.id) io.to(r.socketId).emit('prvMsg', p);
        }
        if (typeof ack === 'function') ack({ ok: true, toId: r.socketId });
    });

    socket.on('getAdmin', () => {
        const token = socketToToken.get(socket.id);
        const u = token ? usersByToken.get(token) : null;
        if (u && u.isAdmin) sendAdmin(socket);
    });

    socket.on('adminCmd', ({ act, id, targetIp, key }) => {
        const token = socketToToken.get(socket.id);
        const adminUser = token ? usersByToken.get(token) : null;
        if (!adminUser || !adminUser.isAdmin) return;

        const targetToken = id ? socketToToken.get(id) : null;
        const t = targetToken ? usersByToken.get(targetToken) : null;
        const time = new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});

        if (act === 'clear') {
            io.emit('clear');
            io.emit('sys', 'Admin je očistio glavnu sobu.');
        } else if (act === 'kick' && t && !t.isAdmin) {
            kicked.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', exp: Date.now() + 600000, time });
            forceLogoutToken(targetToken, 'Kickani ste na 10 minuta.');
            scheduleUserList();
            io.emit('sys', `Admin je kickao korisnika ${t.name}.`);
        } else if (act === 'ban' && t && !t.isAdmin) {
            banned.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', time });
            forceLogoutToken(targetToken, 'Trajno ste banani s chata.');
            scheduleUserList();
            io.emit('sys', `Admin je trajno banao korisnika ${t.name}.`);
        } else if (act === 'unban' && targetIp) {
            banned.delete(targetIp);
        } else if (act === 'unkick' && targetIp) {
            kicked.delete(targetIp);
        } else if (act === 'delReg' && key) {
            delete regUsers[key];
            for (const [tk, u] of usersByToken.entries()) {
                if (u.name.toLowerCase() === key && !u.isAdmin) {
                    forceLogoutToken(tk, 'Vaš račun je obrisan od strane admina.');
                }
            }
            scheduleUserList();
        }
        sendAdmin(socket);
    });

    socket.on('disconnect', () => {
        const token = socketToToken.get(socket.id);
        socketToToken.delete(socket.id);
        if (!token || !usersByToken.has(token)) return;

        const u = usersByToken.get(token);
        if (u.socketId !== socket.id) return;

        const grace = (u.isAdmin || u.isReg) ? AUTH_GRACE_MS : GUEST_GRACE_MS;

        if (disconnectTimers.has(token)) clearTimeout(disconnectTimers.get(token));
        const timer = setTimeout(() => {
            disconnectTimers.delete(token);
            const current = usersByToken.get(token);
            if (current && current.socketId === socket.id) {
                usersByToken.delete(token);
                scheduleUserList();
                io.emit('sys', `${current.name} je napustio/la sobu.`);
            }
        }, grace);
        disconnectTimers.set(token, timer);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat v3.2 radi na portu ${PORT}`));
