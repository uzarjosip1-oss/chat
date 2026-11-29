const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*" },
    transports: ['websocket', 'polling'],
    pingInterval: 25000,
    pingTimeout: 60000
});

const ADMIN_LOZINKA = "tajna123"; // <-- OVDJE PROMIJENI ADMIN LOZINKU
const users = {};
const regUsers = {};
const banned = new Map();
const kicked = new Map();
const disconnectTimers = new Map();
const GRACE_PERIOD_MS = 45000; // 45 sekundi odgode za mobilne preglednike
const colors = ['#f38ba8','#fab387','#f9e2af','#a6e3a1','#89dceb','#89b4fa','#cba6f7'];

app.use(express.static(path.join(__dirname, 'public')));

const esc = s => String(s || '').replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const fmt = t => esc(t).replace(
    /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g,
    '<br><div class="yt"><iframe src="https://www.youtube.com/embed/$1" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" frameborder="0" allowfullscreen></iframe></div><br>'
);
const getIp = s => (s.handshake.headers['x-forwarded-for'] || s.handshake.address).split(',')[0].trim();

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

io.on('connection', (socket) => {
    const ip = getIp(socket);

    socket.on('auth', ({ mode, username, password, adminPass, isReconnect }) => {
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

        let wasGraceReconnected = false;
        if (disconnectTimers.has(key)) {
            clearTimeout(disconnectTimers.get(key));
            disconnectTimers.delete(key);
            wasGraceReconnected = true;
        }

        // Ako korisnik već postoji pod istim imenom (npr. tihi reconnect s mobitela)
        const existingEntry = Object.entries(users).find(([, u]) => u.name.toLowerCase() === key);
        if (existingEntry) {
            const [oldSocketId, oldUser] = existingEntry;
            if (wasGraceReconnected || isReconnect || oldUser.ip === ip) {
                delete users[oldSocketId];
                wasGraceReconnected = true;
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
            if (!wasGraceReconnected && regUsers[key]) return socket.emit('authError', 'Taj nadimak je već registriran.');
            if (!regUsers[key]) {
                regUsers[key] = { name, pass: password, time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) };
            }
            isReg = true;
        } else if (mode === 'login') {
            if (!regUsers[key] || regUsers[key].pass !== password) return socket.emit('authError', 'Pogrešan nadimak ili lozinka.');
            isReg = true;
        } else if (regUsers[key]) {
            return socket.emit('authError', 'Nadimak je rezerviran za registriranog člana.');
        }

        users[socket.id] = {
            id: socket.id,
            name,
            isAdmin,
            isReg,
            ip,
            color: isAdmin ? '#f38ba8' : colors[Math.floor(Math.random()*colors.length)]
        };

        socket.emit('loginSuccess', { id: socket.id, isAdmin, silent: wasGraceReconnected });
        updateUsers();
        if (!wasGraceReconnected) {
            io.emit('sys', `${name} (${isAdmin ? 'Admin' : isReg ? 'Član' : 'Gost'}) je ušao/la u sobu.`);
        }
    });

    socket.on('pubMsg', m => {
        const u = users[socket.id];
        if (u && m && m.trim()) {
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
    });

    socket.on('prvMsg', ({ to, m }) => {
        const s = users[socket.id], r = users[to];
        if (s && r && m && m.trim()) {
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
            if (to !== socket.id) io.to(to).emit('prvMsg', p);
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
            const tKey = t.name.toLowerCase();
            if (disconnectTimers.has(tKey)) {
                clearTimeout(disconnectTimers.get(tKey));
                disconnectTimers.delete(tKey);
            }
            kicked.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', exp: Date.now() + 600000, time });
            const ts = io.sockets.sockets.get(id);
            delete users[id];
            updateUsers();
            if (ts) { ts.emit('kicked', 'Kickani ste na 10 minuta.'); ts.disconnect(); }
            io.emit('sys', `Admin je kickao korisnika ${t.name}.`);
        } else if (act === 'ban' && t && !t.isAdmin) {
            const tKey = t.name.toLowerCase();
            if (disconnectTimers.has(tKey)) {
                clearTimeout(disconnectTimers.get(tKey));
                disconnectTimers.delete(tKey);
            }
            banned.set(t.ip, { ip: t.ip, name: t.name, type: t.isReg ? 'Član' : 'Gost', time });
            const ts = io.sockets.sockets.get(id);
            delete users[id];
            updateUsers();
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
                    const ts = io.sockets.sockets.get(sid);
                    delete users[sid];
                    updateUsers();
                    if (ts) { ts.emit('kicked', 'Vaš račun je obrisan od strane admina.'); ts.disconnect(); }
                }
            }
        }
        sendAdmin(socket);
    });

    socket.on('disconnect', () => {
        const u = users[socket.id];
        if (!u) return;

        const key = u.name.toLowerCase();
        const savedSocketId = socket.id;

        if (disconnectTimers.has(key)) {
            clearTimeout(disconnectTimers.get(key));
        }

        const timer = setTimeout(() => {
            disconnectTimers.delete(key);
            if (users[savedSocketId]) {
                const leftName = users[savedSocketId].name;
                delete users[savedSocketId];
                updateUsers();
                io.emit('sys', `${leftName} je napustio/la sobu.`);
            }
        }, GRACE_PERIOD_MS);

        disconnectTimers.set(key, timer);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat radi na portu ${PORT}`));
