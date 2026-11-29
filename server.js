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
const GUEST_GRACE_MS = 35000;     // 35s za goste
const AUTH_GRACE_MS = 60000;      // 60s za admina i registrirane članove

const usersByToken = new Map();
const socketToToken = new Map();
const disconnectTimers = new Map();
const regUsers = {};
const banned = new Map();
const kicked = new Map();
const colors = ['#f38ba8','#fab387','#f9e2af','#a6e3a1','#89dceb','#89b4fa','#cba6f7'];

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

app.get('/ping', (req, res) => {
    res.status(200).send('OK');
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const esc = s => String(s || '').replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

const fmt = t => {
    let safe = esc(t);
    const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^&\s<]*&)*v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/gi;
    return safe.replace(ytRegex, (match, videoId) => {
        return `<br><div class="yt-box"><div class="yt"><iframe src="https://www.youtube.com/embed/${videoId}?rel=0" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" frameborder="0" allowfullscreen></iframe></div><button type="button" class="yt-pin-btn" onclick="pinYoutube('${videoId}')">📌 Pusti u mini-playeru (radi i u PVT)</button></div><br>`;
    });
};

const getIp = s => (s.handshake.headers['x-forwarded-for'] || s.handshake.address || '').split(',')[0].trim();

let updateTimer = null;
function scheduleUpdateUsers() {
    if (updateTimer) return;
    updateTimer = setTimeout(() => {
        updateTimer = null;
        const list = Array.from(usersByToken.values()).map(u => ({
            id: u.token,
            name: u.name,
            isAdmin: u.isAdmin,
            isReg: u.isReg,
            color: u.color
        })).sort((a,b) => (b.isAdmin - a.isAdmin) || (b.isReg - a.isReg) || a.name.localeCompare(b.name));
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

function findUserByName(name) {
    const key = (name || '').toLowerCase();
    for (const u of usersByToken.values()) {
        if (u.name.toLowerCase() === key) return u;
    }
    return null;
}

function kickOutOldSession(oldUser, reason) {
    if (!oldUser) return;
    if (disconnectTimers.has(oldUser.token)) {
        clearTimeout(disconnectTimers.get(oldUser.token));
        disconnectTimers.delete(oldUser.token);
    }
    if (oldUser.socketId) {
        socketToToken.delete(oldUser.socketId);
        const oldSock = io.sockets.sockets.get(oldUser.socketId);
        if (oldSock) {
            oldSock.emit('kicked', reason || 'Prijavili ste se s drugog prozora ili uređaja.');
            oldSock.disconnect(true);
        }
    }
    usersByToken.delete(oldUser.token);
}

io.on('connection', (socket) => {
    const ip = getIp(socket);

    socket.on('resumeSession', ({ token }) => {
        if (!token || !usersByToken.has(token)) {
            return socket.emit('resumeFailed');
        }
        const u = usersByToken.get(token);

        if (banned.has(ip) && !u.isAdmin) {
            usersByToken.delete(token);
            scheduleUpdateUsers();
            return socket.emit('kicked', 'Trajno ste banani s chata.');
        }

        if (disconnectTimers.has(token)) {
            clearTimeout(disconnectTimers.get(token));
            disconnectTimers.delete(token);
        }

        if (u.socketId && u.socketId !== socket.id) {
            socketToToken.delete(u.socketId);
        }

        u.socketId = socket.id;
        u.ip = ip;
        socketToToken.set(socket.id, token);

        socket.emit('loginSuccess', {
            id: u.token,
            token: u.token,
            name: u.name,
            isAdmin: u.isAdmin,
            isReg: u.isReg,
            silent: true
        });
        scheduleUpdateUsers();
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

        const existingUser = findUserByName(name);
        if (existingUser) {
            if (isAdmin || mode === 'login') {
                // Admin ili registrirani korisnik s točnom lozinkom automatski preuzima staru sesiju
                kickOutOldSession(existingUser, 'Preuzeli ste sesiju u novom prozoru.');
            } else if (!disconnectTimers.has(existingUser.token)) {
                // Gost s aktivnim prozorom ne može biti izbačen dok mu traje sesija
                return socket.emit('authError', 'Nadimak je trenutno zauzet.');
            } else {
                // Gostu je prozor već zatvoren i u grace periodu je -> oslobodi odmah
                kickOutOldSession(existingUser);
            }
        }

        const token = crypto.randomBytes(16).toString('hex');
        usersByToken.set(token, {
            token,
            socketId: socket.id,
            name,
            isAdmin,
            isReg,
            ip,
            color: isAdmin ? '#f38ba8' : colors[Math.floor(Math.random()*colors.length)]
        });
        socketToToken.set(socket.id, token);

        socket.emit('loginSuccess', { id: token, token, name, isAdmin, isReg, silent: false });
        scheduleUpdateUsers();
        io.emit('sys', `${name} (${isAdmin ? 'Admin' : isReg ? 'Član' : 'Gost'}) je ušao/la u sobu.`);
    });

    socket.on('pubMsg', (payload, ack) => {
        const token = socketToToken.get(socket.id);
        const u = token ? usersByToken.get(token) : null;
        const m = typeof payload === 'string' ? payload : (payload && payload.m);

        if (!u) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'no_session' });
            return;
        }
        if (m && m.trim()) {
            io.emit('pubMsg', {
                id: u.token,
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
        const token = socketToToken.get(socket.id);
        const s = token ? usersByToken.get(token) : null;
        if (!s) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'no_session' });
            return;
        }

        let r = to ? usersByToken.get(to) : null;
        if (!r && toName) {
            r = findUserByName(toName);
        }

        if (!r) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'offline' });
            return;
        }

        if (m && m.trim()) {
            const p = {
                fromId: s.token,
                fromName: s.name,
                color: s.color,
                toId: r.token,
                toName: r.name,
                text: fmt(m.substring(0, 600)),
                time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
            };
            socket.emit('prvMsg', p);
            if (r.token !== s.token && r.socketId) {
                io.to(r.socketId).emit('prvMsg', p);
            }
            if (typeof ack === 'function') ack({ ok: true, resolvedToId: r.token });
        }
    });

    socket.on('getAdmin', () => {
        const token = socketToToken.get(socket.id);
        const u = token ? usersByToken.get(token) : null;
        if (u && u.isAdmin) sendAdmin(socket);
    });

    socket.on('adminCmd', ({ act, id, targetIp, key }) => {
        const token = socketToToken.get(socket.id);
        const admin = token ? usersByToken.get(token) : null;
        if (!admin || !admin.isAdmin) return;

        const t = id ? usersByToken.get(id) : null;
        const time = new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});

        if (act === 'clear') {
            io.emit('clear');
            io.emit('sys', 'Admin je očistio glavnu sobu.');
        } else if (act === 'kick' && t && !t.isAdmin) {
            kicked.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', exp: Date.now() + 600000, time });
            const ts = t.socketId ? io.sockets.sockets.get(t.socketId) : null;
            if (ts) { ts.emit('kicked', 'Kickani ste na 10 minuta.'); ts.disconnect(); }
            if (disconnectTimers.has(t.token)) { clearTimeout(disconnectTimers.get(t.token)); disconnectTimers.delete(t.token); }
            if (t.socketId) socketToToken.delete(t.socketId);
            usersByToken.delete(t.token);
            scheduleUpdateUsers();
            io.emit('sys', `Admin je kickao korisnika ${t.name}.`);
        } else if (act === 'ban' && t && !t.isAdmin) {
            banned.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', time });
            const ts = t.socketId ? io.sockets.sockets.get(t.socketId) : null;
            if (ts) { ts.emit('kicked', 'Trajno ste banani s chata.'); ts.disconnect(); }
            if (disconnectTimers.has(t.token)) { clearTimeout(disconnectTimers.get(t.token)); disconnectTimers.delete(t.token); }
            if (t.socketId) socketToToken.delete(t.socketId);
            usersByToken.delete(t.token);
            scheduleUpdateUsers();
            io.emit('sys', `Admin je trajno banao korisnika ${t.name}.`);
        } else if (act === 'unban' && targetIp) {
            banned.delete(targetIp);
        } else if (act === 'unkick' && targetIp) {
            kicked.delete(targetIp);
        } else if (act === 'delReg' && key) {
            delete regUsers[key];
            for (const [tok, u] of usersByToken.entries()) {
                if (u.name.toLowerCase() === key && !u.isAdmin) {
                    const ts = u.socketId ? io.sockets.sockets.get(u.socketId) : null;
                    if (ts) { ts.emit('kicked', 'Vaš račun je obrisan od strane admina.'); ts.disconnect(); }
                    if (disconnectTimers.has(tok)) { clearTimeout(disconnectTimers.get(tok)); disconnectTimers.delete(tok); }
                    if (u.socketId) socketToToken.delete(u.socketId);
                    usersByToken.delete(tok);
                    scheduleUpdateUsers();
                }
            }
        }
        sendAdmin(socket);
    });

    socket.on('disconnect', () => {
        const token = socketToToken.get(socket.id);
        socketToToken.delete(socket.id);
        if (!token || !usersByToken.has(token)) return;

        const u = usersByToken.get(token);
        if (u.socketId !== socket.id) return;
        u.socketId = null;

        if (disconnectTimers.has(token)) clearTimeout(disconnectTimers.get(token));

        const grace = (u.isAdmin || u.isReg) ? AUTH_GRACE_MS : GUEST_GRACE_MS;
        const timer = setTimeout(() => {
            disconnectTimers.delete(token);
            const current = usersByToken.get(token);
            if (current && !current.socketId) {
                const n = current.name;
                usersByToken.delete(token);
                scheduleUpdateUsers();
                io.emit('sys', `${n} je napustio/la sobu.`);
            }
        }, grace);

        disconnectTimers.set(token, timer);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat v3.1 radi na portu ${PORT}`));
