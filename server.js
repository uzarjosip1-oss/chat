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
    pingTimeout: 60000
});

const ADMIN_LOZINKA = "tajna123"; // <-- OVDJE PROMIJENI ADMIN LOZINKU
const GRACE_PERIOD_MS = 60000; // 60 sekundi odgode za mobitele prije objave izlaska

const users = {};          // socket.id -> user obj
const sessions = {};       // sessionToken -> user obj
const regUsers = {};
const banned = new Map();
const kicked = new Map();
const disconnectTimers = new Map(); // sessionToken -> timeoutId
const colors = ['#f38ba8','#fab387','#f9e2af','#a6e3a1','#89dceb','#89b4fa','#cba6f7'];

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const esc = s => String(s || '').replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const fmt = t => esc(t).replace(
    /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g,
    '<br><div class="yt"><iframe src="https://www.youtube.com/embed/$1" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" frameborder="0" allowfullscreen></iframe></div><br>'
);
const getIp = s => (s.handshake.headers['x-forwarded-for'] || s.handshake.address || '').split(',')[0].trim();

function updateUsers() {
    const list = Object.values(sessions).map(u => ({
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

function findUserBySocketOrToken(socket, token) {
    if (users[socket.id]) return users[socket.id];
    if (token && sessions[token]) {
        const u = sessions[token];
        if (disconnectTimers.has(token)) {
            clearTimeout(disconnectTimers.get(token));
            disconnectTimers.delete(token);
        }
        if (u.id && u.id !== socket.id) {
            delete users[u.id];
        }
        u.id = socket.id;
        users[socket.id] = u;
        updateUsers();
        return u;
    }
    return null;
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
            delete sessions[token];
            updateUsers();
            if (typeof cb === 'function') cb({ ok: false, reason: 'Trajno ste banani.' });
            return;
        }
        if (disconnectTimers.has(token)) {
            clearTimeout(disconnectTimers.get(token));
            disconnectTimers.delete(token);
        }
        if (u.id && u.id !== socket.id) {
            delete users[u.id];
        }
        u.id = socket.id;
        u.ip = ip;
        users[socket.id] = u;
        socket.emit('loginSuccess', { id: socket.id, isAdmin: u.isAdmin, name: u.name, token, silent: true });
        updateUsers();
        if (typeof cb === 'function') cb({ ok: true, id: socket.id, isAdmin: u.isAdmin, name: u.name });
    });

    socket.on('auth', ({ mode, username, password, adminPass, silent, token }) => {
        if (token && sessions[token]) {
            const existing = sessions[token];
            if (disconnectTimers.has(token)) {
                clearTimeout(disconnectTimers.get(token));
                disconnectTimers.delete(token);
            }
            if (existing.id && existing.id !== socket.id) delete users[existing.id];
            existing.id = socket.id;
            existing.ip = ip;
            users[socket.id] = existing;
            socket.emit('loginSuccess', { id: socket.id, isAdmin: existing.isAdmin, name: existing.name, token, silent: true });
            updateUsers();
            return;
        }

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

        // Provjeri postoji li već aktivna sesija s tim imenom (npr. tihi reconnect nakon isteka tajmera)
        const existingEntry = Object.entries(sessions).find(([, u]) => u.name.toLowerCase() === key);
        if (existingEntry) {
            const [oldToken, oldUser] = existingEntry;
            if (disconnectTimers.has(oldToken)) {
                clearTimeout(disconnectTimers.get(oldToken));
                disconnectTimers.delete(oldToken);
                if (oldUser.id) delete users[oldUser.id];
                oldUser.id = socket.id;
                oldUser.ip = ip;
                users[socket.id] = oldUser;
                socket.emit('loginSuccess', { id: socket.id, isAdmin: oldUser.isAdmin, name: oldUser.name, token: oldToken, silent: true });
                updateUsers();
                return;
            }
            if (!silent) {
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

        const newToken = crypto.randomBytes(16).toString('hex');
        const userObj = {
            id: socket.id,
            token: newToken,
            name,
            isAdmin,
            isReg,
            ip,
            color: isAdmin ? '#f38ba8' : colors[Math.floor(Math.random()*colors.length)]
        };

        users[socket.id] = userObj;
        sessions[newToken] = userObj;

        socket.emit('loginSuccess', { id: socket.id, isAdmin, name, token: newToken, silent: !!silent });
        updateUsers();
        if (!silent) {
            io.emit('sys', `${name} (${isAdmin ? 'Admin' : isReg ? 'Član' : 'Gost'}) je ušao/la u sobu.`);
        }
    });

    socket.on('pubMsg', (payload, cb) => {
        const m = typeof payload === 'string' ? payload : payload?.m;
        const token = typeof payload === 'object' ? payload?.token : null;
        const u = findUserBySocketOrToken(socket, token);

        if (!u) {
            if (typeof cb === 'function') cb({ ok: false, reason: 'not_auth' });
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

    socket.on('prvMsg', ({ to, toName, m, token }, cb) => {
        const s = findUserBySocketOrToken(socket, token);
        if (!s) {
            if (typeof cb === 'function') cb({ ok: false, reason: 'not_auth' });
            return;
        }
        // Pronađi primatelja po trenutnom socket.id ili po nadimku (ako je mobitel promijenio socket.id)
        let r = users[to];
        if (!r && toName) {
            r = Object.values(sessions).find(u => u.name.toLowerCase() === String(toName).toLowerCase());
        }
        if (!r) {
            if (typeof cb === 'function') cb({ ok: false, reason: 'recipient_offline' });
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
            if (typeof cb === 'function') cb({ ok: true, targetId: r.id });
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
            if (t.token) {
                if (disconnectTimers.has(t.token)) { clearTimeout(disconnectTimers.get(t.token)); disconnectTimers.delete(t.token); }
                delete sessions[t.token];
            }
            delete users[id];
            updateUsers();
            const ts = io.sockets.sockets.get(id);
            if (ts) { ts.emit('kicked', 'Kickani ste na 10 minuta.'); ts.disconnect(); }
            io.emit('sys', `Admin je kickao korisnika ${t.name}.`);
        } else if (act === 'ban' && t && !t.isAdmin) {
            banned.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', time });
            if (t.token) {
                if (disconnectTimers.has(t.token)) { clearTimeout(disconnectTimers.get(t.token)); disconnectTimers.delete(t.token); }
                delete sessions[t.token];
            }
            delete users[id];
            updateUsers();
            const ts = io.sockets.sockets.get(id);
            if (ts) { ts.emit('kicked', 'Trajno ste banani s chata.'); ts.disconnect(); }
            io.emit('sys', `Admin je trajno banao korisnika ${t.name}.`);
        } else if (act === 'unban' && targetIp) {
            banned.delete(targetIp);
        } else if (act === 'unkick' && targetIp) {
            kicked.delete(targetIp);
        } else if (act === 'delReg' && key) {
            delete regUsers[key];
            for (const [sid, u] of Object.entries(users)) {
                if (u.name.toLowerCase() === key && !u.isAdmin) {
                    if (u.token) delete sessions[u.token];
                    delete users[sid];
                    const ts = io.sockets.sockets.get(sid);
                    if (ts) { ts.emit('kicked', 'Vaš račun je obrisan od strane admina.'); ts.disconnect(); }
                }
            }
            updateUsers();
        }
        sendAdmin(socket);
    });

    socket.on('disconnect', () => {
        const user = users[socket.id];
        if (!user) return;

        delete users[socket.id];
        const token = user.token;

        if (disconnectTimers.has(token)) {
            clearTimeout(disconnectTimers.get(token));
        }

        const timer = setTimeout(() => {
            disconnectTimers.delete(token);
            const stillHere = Object.values(users).some(u => u.token === token);
            if (!stillHere && sessions[token]) {
                delete sessions[token];
                updateUsers();
                io.emit('sys', `${user.name} je napustio/la sobu.`);
            }
        }, GRACE_PERIOD_MS);

        disconnectTimers.set(token, timer);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat radi na portu ${PORT}`));
