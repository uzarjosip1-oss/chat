const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*" },
    transports: ['websocket', 'polling']
});

const ADMIN_LOZINKA = "tajna123"; // <-- OVDJE PROMIJENI ADMIN LOZINKU
const users = {};
const regUsers = {};
const banned = new Map();
const kicked = new Map();
const colors = ['#f38ba8', '#fab387', '#f9e2af', '#a6e3a1', '#89dceb', '#89b4fa', '#cba6f7'];

app.use(express.static(path.join(__dirname, 'public')));

function esc(s) {
    return String(s || '').replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmt(t) {
    const safe = esc(t);
    const yt = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g;
    return safe.replace(yt, '<br><iframe width="250" height="140" src="https://www.youtube.com/embed/$1" frameborder="0" allowfullscreen></iframe><br>');
}

function getIp(s) {
    const fwd = s.handshake.headers['x-forwarded-for'];
    return fwd ? fwd.split(',')[0].trim() : s.handshake.address;
}

function updateUsers() {
    const list = Object.values(users).sort((a, b) => (b.isAdmin - a.isAdmin) || (b.isReg - a.isReg));
    io.emit('userList', list);
}

function sendAdmin(socket) {
    const now = Date.now();
    for (const [ip, d] of kicked.entries()) {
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

    socket.on('auth', ({ mode, username, password, adminPass }) => {
        if (banned.has(ip) && mode !== 'admin') {
            return socket.emit('authError', 'Trajno ste banani.');
        }
        if (kicked.has(ip) && mode !== 'admin') {
            if (Date.now() < kicked.get(ip).exp) {
                return socket.emit('authError', 'Kickani ste (10 min zabrane).');
            }
            kicked.delete(ip);
        }

        const name = esc((username || '').trim()).substring(0, 16);
        const key = name.toLowerCase();
        if (name.length < 2) return socket.emit('authError', 'Nadimak mora imati min. 2 znaka.');
        if (Object.values(users).some(u => u.name.toLowerCase() === key)) {
            return socket.emit('authError', 'Nadimak je trenutno zauzet.');
        }

        let isAdmin = false;
        let isReg = false;

        if (mode === 'admin') {
            if (adminPass !== ADMIN_LOZINKA) return socket.emit('authError', 'Kriva admin lozinka!');
            isAdmin = true;
            isReg = true;
        } else if (mode === 'register') {
            if (!password || password.length < 4) return socket.emit('authError', 'Lozinka min. 4 znaka.');
            if (regUsers[key]) return socket.emit('authError', 'Nadimak je već registriran.');
            regUsers[key] = {
                name,
                pass: password,
                time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            };
            isReg = true;
        } else if (mode === 'login') {
            if (!regUsers[key] || regUsers[key].pass !== password) {
                return socket.emit('authError', 'Krivi podaci za prijavu.');
            }
            isReg = true;
        } else if (regUsers[key]) {
            return socket.emit('authError', 'Taj nadimak je rezerviran.');
        }

        const color = isAdmin ? '#f38ba8' : colors[Math.floor(Math.random() * colors.length)];
        users[socket.id] = { id: socket.id, name, isAdmin, isReg, ip, color };

        socket.emit('loginSuccess', { id: socket.id, isAdmin });
        updateUsers();
        io.emit('sys', `${name} (${isAdmin ? 'Admin' : isReg ? 'Član' : 'Gost'}) je ušao/la.`);
    });

    socket.on('pubMsg', (m) => {
        const u = users[socket.id];
        if (!u || !m || !String(m).trim()) return;
        io.emit('pubMsg', {
            id: u.id,
            name: u.name,
            color: u.color,
            isAdmin: u.isAdmin,
            isReg: u.isReg,
            text: fmt(String(m).substring(0, 500)),
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        });
    });

    socket.on('prvMsg', ({ to, m }) => {
        const s = users[socket.id];
        const r = users[to];
        if (!s || !r || !m || !String(m).trim()) return;
        const p = {
            fromId: s.id,
            fromName: s.name,
            color: s.color,
            toId: r.id,
            toName: r.name,
            text: fmt(String(m).substring(0, 500)),
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        };
        socket.emit('prvMsg', p);
        if (to !== socket.id) io.to(to).emit('prvMsg', p);
    });

    socket.on('getAdmin', () => {
        if (users[socket.id] && users[socket.id].isAdmin) sendAdmin(socket);
    });

    socket.on('adminCmd', ({ act, id, targetIp, key }) => {
        if (!users[socket.id] || !users[socket.id].isAdmin) return;
        const t = users[id];
        const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

        if (act === 'clear') {
            io.emit('clear');
            io.emit('sys', 'Admin je očistio glavnu sobu.');
        } else if (act === 'kick' && t && !t.isAdmin) {
            kicked.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', exp: Date.now() + 600000, time });
            const ts = io.sockets.sockets.get(id);
            if (ts) { ts.emit('kicked', 'Kickani ste na 10 min.'); ts.disconnect(); }
        } else if (act === 'ban' && t && !t.isAdmin) {
            banned.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', time });
            const ts = io.sockets.sockets.get(id);
            if (ts) { ts.emit('kicked', 'Trajno ste banani.'); ts.disconnect(); }
        } else if (act === 'unban' && targetIp) {
            banned.delete(targetIp);
        } else if (act === 'unkick' && targetIp) {
            kicked.delete(targetIp);
        } else if (act === 'delReg' && key) {
            delete regUsers[key];
            for (const [sId, u] of Object.entries(users)) {
                if (u.name.toLowerCase() === key && !u.isAdmin) {
                    const ts = io.sockets.sockets.get(sId);
                    if (ts) { ts.emit('kicked', 'Vaš račun je obrisan.'); ts.disconnect(); }
                }
            }
        }
        sendAdmin(socket);
    });

    socket.on('disconnect', () => {
        if (users[socket.id]) {
            const n = users[socket.id].name;
            delete users[socket.id];
            updateUsers();
            io.emit('sys', `${n} je izašao/la.`);
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Balkanci Chat aktivan na portu ' + PORT));
