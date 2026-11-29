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
    perMessageDeflate: false,
    httpCompression: false
});

const ADMIN_LOZINKA = "tajna123"; // <-- OVDJE PROMIJENI ADMIN LOZINKU
const GUEST_GRACE_MS = 35000;
const AUTH_GRACE_MS = 60000;

const users = {};
const sessions = new Map();
const regUsers = {};
const banned = new Map();
const kicked = new Map();
const colors = ['#f38ba8','#fab387','#f9e2af','#a6e3a1','#89dceb','#89b4fa','#cba6f7'];

app.get('/ping', (req, res) => res.status(200).send('OK'));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

const esc = s => String(s || '').replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

const fmt = t => {
    let out = esc(t);
    const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^\s<]*&amp;)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/gi;
    out = out.replace(ytRegex, (match, videoId) => {
        return `<br><div class="yt-wrap"><div class="yt"><iframe src="https://www.youtube.com/embed/${videoId}?rel=0" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" frameborder="0" allowfullscreen></iframe></div><button type="button" class="yt-pin-btn" onclick="pinYouTube('${videoId}')">📌 Pusti u mini-playeru (radi i u PVT)</button></div><br>`;
    });
    return out;
};

const getIp = s => (s.handshake.headers['x-forwarded-for'] || s.handshake.address).split(',')[0].trim();

let updateTimer = null;
function scheduleUpdateUsers() {
    if (updateTimer) return;
    updateTimer = setTimeout(() => {
        updateTimer = null;
        const list = Object.values(users).map(u => ({
            id: u.id,
            name: u.name,
            isAdmin: u.isAdmin,
            isReg: u.isReg,
            color: u.color
        })).sort((a,b) => (b.isAdmin - a.isAdmin) || (b.isReg - a.isReg));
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

function forceEvictOldSession(key) {
    for (const [tok, sess] of sessions.entries()) {
        if (sess.name.toLowerCase() === key) {
            if (sess.timer) {
                clearTimeout(sess.timer);
                sess.timer = null;
            }
            if (sess.socketId && users[sess.socketId]) {
                const oldSock = io.sockets.sockets.get(sess.socketId);
                if (oldSock) {
                    oldSock.emit('kicked', 'Prijavili ste se s drugog prozora ili uređaja.');
                    oldSock.disconnect(true);
                }
                delete users[sess.socketId];
            }
            sessions.delete(tok);
        }
    }
    for (const [sid, u] of Object.entries(users)) {
        if (u.name.toLowerCase() === key) {
            const oldSock = io.sockets.sockets.get(sid);
            if (oldSock) {
                oldSock.emit('kicked', 'Prijavili ste se s drugog prozora ili uređaja.');
                oldSock.disconnect(true);
            }
            delete users[sid];
        }
    }
}

io.on('connection', (socket) => {
    const ip = getIp(socket);

    socket.on('resumeSession', ({ token }) => {
        if (!token || !sessions.has(token)) {
            return socket.emit('resumeFailed');
        }
        const sess = sessions.get(token);

        if (banned.has(ip) && !sess.isAdmin) {
            sessions.delete(token);
            return socket.emit('kicked', 'Trajno ste banani s chata.');
        }
        if (kicked.has(ip) && !sess.isAdmin) {
            if (Date.now() < kicked.get(ip).exp) {
                sessions.delete(token);
                return socket.emit('kicked', 'Kickani ste s chata.');
            }
            kicked.delete(ip);
        }

        if (sess.timer) {
            clearTimeout(sess.timer);
            sess.timer = null;
        }
        if (sess.socketId && sess.socketId !== socket.id) {
            delete users[sess.socketId];
        }

        sess.socketId = socket.id;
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

        socket.emit('loginSuccess', {
            id: socket.id,
            name: sess.name,
            isAdmin: sess.isAdmin,
            token,
            resumed: true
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
            forceEvictOldSession(key);
        } else if (mode === 'register') {
            if (!password || password.length < 4) return socket.emit('authError', 'Lozinka mora imati min. 4 znaka.');
            if (regUsers[key]) return socket.emit('authError', 'Taj nadimak je već registriran.');
            if (Object.values(users).some(u => u.name.toLowerCase() === key)) return socket.emit('authError', 'Nadimak je trenutno zauzet.');
            regUsers[key] = { name, pass: password, time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) };
            isReg = true;
        } else if (mode === 'login') {
            if (!regUsers[key] || regUsers[key].pass !== password) return socket.emit('authError', 'Pogrešan nadimak ili lozinka.');
            isReg = true;
            forceEvictOldSession(key);
        } else {
            if (regUsers[key]) return socket.emit('authError', 'Nadimak je rezerviran za registriranog člana.');
            for (const [tok, sess] of sessions.entries()) {
                if (sess.name.toLowerCase() === key && sess.timer) {
                    clearTimeout(sess.timer);
                    if (sess.socketId) delete users[sess.socketId];
                    sessions.delete(tok);
                }
            }
            if (Object.values(users).some(u => u.name.toLowerCase() === key)) {
                return socket.emit('authError', 'Nadimak je trenutno zauzet.');
            }
        }

        const token = crypto.randomBytes(16).toString('hex');
        const color = isAdmin ? '#f38ba8' : colors[Math.floor(Math.random()*colors.length)];

        sessions.set(token, {
            token,
            socketId: socket.id,
            name,
            isAdmin,
            isReg,
            ip,
            color,
            timer: null
        });

        users[socket.id] = {
            id: socket.id,
            token,
            name,
            isAdmin,
            isReg,
            ip,
            color
        };

        socket.emit('loginSuccess', { id: socket.id, name, isAdmin, token, resumed: false });
        scheduleUpdateUsers();
        io.emit('sys', `${name} (${isAdmin ? 'Admin' : isReg ? 'Član' : 'Gost'}) je ušao/la u sobu.`);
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
        }
        if (typeof ack === 'function') ack({ ok: true });
    });

    socket.on('prvMsg', ({ to, toName, m }, ack) => {
        const s = users[socket.id];
        if (!s) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'no_session' });
            return;
        }
        let r = users[to];
        if (!r && toName) {
            r = Object.values(users).find(u => u.name.toLowerCase() === String(toName).toLowerCase());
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
        }
        if (typeof ack === 'function') ack({ ok: true, targetId: r.id });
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
            if (t.token && sessions.has(t.token)) {
                clearTimeout(sessions.get(t.token).timer);
                sessions.delete(t.token);
            }
            delete users[id];
            scheduleUpdateUsers();
            const ts = io.sockets.sockets.get(id);
            if (ts) { ts.emit('kicked', 'Kickani ste na 10 minuta.'); ts.disconnect(true); }
            io.emit('sys', `Admin je kickao korisnika ${t.name}.`);
        } else if (act === 'ban' && t && !t.isAdmin) {
            banned.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', time });
            if (t.token && sessions.has(t.token)) {
                clearTimeout(sessions.get(t.token).timer);
                sessions.delete(t.token);
            }
            delete users[id];
            scheduleUpdateUsers();
            const ts = io.sockets.sockets.get(id);
            if (ts) { ts.emit('kicked', 'Trajno ste banani s chata.'); ts.disconnect(true); }
            io.emit('sys', `Admin je trajno banao korisnika ${t.name}.`);
        } else if (act === 'unban' && targetIp) {
            banned.delete(targetIp);
        } else if (act === 'unkick' && targetIp) {
            kicked.delete(targetIp);
        } else if (act === 'delReg' && key) {
            delete regUsers[key];
            for (const [sid, u] of Object.entries(users)) {
                if (u.name.toLowerCase() === key && !u.isAdmin) {
                    if (u.token && sessions.has(u.token)) {
                        clearTimeout(sessions.get(u.token).timer);
                        sessions.delete(u.token);
                    }
                    delete users[sid];
                    const ts = io.sockets.sockets.get(sid);
                    if (ts) { ts.emit('kicked', 'Vaš račun je obrisan od strane admina.'); ts.disconnect(true); }
                }
            }
            scheduleUpdateUsers();
        }
        sendAdmin(socket);
    });

    socket.on('disconnect', () => {
        const u = users[socket.id];
        if (!u) return;

        const token = u.token;
        const sess = token ? sessions.get(token) : null;

        if (sess) {
            const grace = sess.isReg ? AUTH_GRACE_MS : GUEST_GRACE_MS;
            if (sess.timer) clearTimeout(sess.timer);
            sess.timer = setTimeout(() => {
                if (sess.socketId && users[sess.socketId]) {
                    delete users[sess.socketId];
                }
                sessions.delete(token);
                scheduleUpdateUsers();
                io.emit('sys', `${sess.name} je napustio/la sobu.`);
            }, grace);
        } else {
            const n = u.name;
            delete users[socket.id];
            scheduleUpdateUsers();
            io.emit('sys', `${n} je napustio/la sobu.`);
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat radi na portu ${PORT}`));
