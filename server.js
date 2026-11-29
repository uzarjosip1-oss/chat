const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*" },
    transports: ['websocket', 'polling']
});

const ADMIN_LOZINKA = "tajna123"; // <-- OVDJE PROMIJENI ADMIN LOZINKU
const USERS_FILE = path.join(__dirname, 'users.json');

let registeredUsers = {};
try {
    if (fs.existsSync(USERS_FILE)) {
        registeredUsers = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    }
} catch (e) {
    registeredUsers = {};
}

function saveRegisteredUsers() {
    try {
        fs.writeFileSync(USERS_FILE, JSON.stringify(registeredUsers, null, 2));
    } catch (e) {}
}

const activeUsers = {};
const bannedIPs = new Set();
const colors = ['#89b4fa', '#a6e3a1', '#f9e2af', '#fab387', '#cba6f7', '#94e2d5', '#f5c2e7', '#74c7ec'];

function getRandomColor() {
    return colors[Math.floor(Math.random() * colors.length)];
}

function sanitize(str) {
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function formatMessage(text) {
    let safeText = sanitize(text);
    const ytRegex = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g;
    return safeText.replace(ytRegex, '<br><div class="yt-wrap"><iframe src="https://www.youtube.com/embed/$1" frameborder="0" allowfullscreen></iframe></div><br>');
}

function broadcastUserList() {
    const list = Object.values(activeUsers).map(u => ({
        id: u.id,
        name: u.name,
        isAdmin: u.isAdmin,
        isRegistered: u.isRegistered,
        color: u.color
    }));
    list.sort((a, b) => (b.isAdmin ? 1 : 0) - (a.isAdmin ? 1 : 0));
    io.emit('userList', list);
}

app.use(express.static(path.join(__dirname, 'public')));

io.on('connection', (socket) => {
    const clientIp = (socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();
    if (bannedIPs.has(clientIp)) {
        socket.emit('kicked', 'Banani ste s ovog chata.');
        return socket.disconnect();
    }

    socket.on('auth', ({ type, username, password }) => {
        if (!username || !username.trim()) {
            return socket.emit('authError', 'Unesite nadimak!');
        }
        const cleanName = sanitize(username.trim()).substring(0, 20);
        const lowerName = cleanName.toLowerCase();

        if (Object.values(activeUsers).some(u => u.name.toLowerCase() === lowerName)) {
            return socket.emit('authError', 'Taj nadimak je trenutno aktivan u sobi.');
        }

        if (type === 'admin') {
            if (password !== ADMIN_LOZINKA) {
                return socket.emit('authError', 'Netočna admin lozinka!');
            }
            activeUsers[socket.id] = {
                id: socket.id,
                name: cleanName,
                isAdmin: true,
                isRegistered: true,
                color: '#f38ba8',
                ip: clientIp
            };
            socket.emit('loginSuccess', activeUsers[socket.id]);
            broadcastUserList();
            io.emit('systemMsg', `Administrator ${cleanName} je ušao u sobu.`);
        } else if (type === 'register') {
            if (!password || password.length < 3) {
                return socket.emit('authError', 'Lozinka mora imati barem 3 znaka.');
            }
            if (registeredUsers[lowerName]) {
                return socket.emit('authError', 'Taj nadimak je već registriran.');
            }
            const userColor = getRandomColor();
            registeredUsers[lowerName] = { name: cleanName, password: password, color: userColor };
            saveRegisteredUsers();

            activeUsers[socket.id] = {
                id: socket.id,
                name: cleanName,
                isAdmin: false,
                isRegistered: true,
                color: userColor,
                ip: clientIp
            };
            socket.emit('loginSuccess', activeUsers[socket.id]);
            broadcastUserList();
            io.emit('systemMsg', `${cleanName} se registrirao/la i ušao/la u chat.`);
        } else if (type === 'login') {
            const reg = registeredUsers[lowerName];
            if (!reg || reg.password !== password) {
                return socket.emit('authError', 'Pogrešan nadimak ili lozinka.');
            }
            activeUsers[socket.id] = {
                id: socket.id,
                name: reg.name,
                isAdmin: false,
                isRegistered: true,
                color: reg.color || getRandomColor(),
                ip: clientIp
            };
            socket.emit('loginSuccess', activeUsers[socket.id]);
            broadcastUserList();
            io.emit('systemMsg', `${reg.name} se prijavio/la u chat.`);
        } else {
            if (registeredUsers[lowerName]) {
                return socket.emit('authError', 'Taj nadimak je registriran! Prijavite se lozinkom ili odaberite drugi.');
            }
            activeUsers[socket.id] = {
                id: socket.id,
                name: cleanName,
                isAdmin: false,
                isRegistered: false,
                color: getRandomColor(),
                ip: clientIp
            };
            socket.emit('loginSuccess', activeUsers[socket.id]);
            broadcastUserList();
            io.emit('systemMsg', `${cleanName} (Gost) se pridružio/la razgovoru.`);
        }
    });

    socket.on('publicMsg', (msg) => {
        const user = activeUsers[socket.id];
        if (!user || !msg || !String(msg).trim()) return;
        io.emit('publicMsg', {
            senderId: user.id,
            senderName: user.name,
            isAdmin: user.isAdmin,
            isRegistered: user.isRegistered,
            color: user.color,
            text: formatMessage(String(msg).substring(0, 600)),
            time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
        });
    });

    socket.on('privateMsg', ({ toId, msg }) => {
        const sender = activeUsers[socket.id];
        const receiver = activeUsers[toId];
        if (!sender || !receiver || !msg || !String(msg).trim()) return;

        const payload = {
            fromId: sender.id,
            fromName: sender.name,
            fromColor: sender.color,
            toId: receiver.id,
            toName: receiver.name,
            text: formatMessage(String(msg).substring(0, 600)),
            time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
        };

        socket.emit('privateMsg', payload);
        if (toId !== socket.id) {
            io.to(toId).emit('privateMsg', payload);
        }
    });

    socket.on('adminAction', ({ action, targetId }) => {
        const admin = activeUsers[socket.id];
        if (!admin || !admin.isAdmin) return;

        if (action === 'clear') {
            io.emit('clearChat');
            io.emit('systemMsg', `Admin ${admin.name} je očistio povijest glavne sobe.`);
        } else if (activeUsers[targetId]) {
            const targetSocket = io.sockets.sockets.get(targetId);
            const targetUser = activeUsers[targetId];
            if (action === 'ban') bannedIPs.add(targetUser.ip);
            if (targetSocket) {
                targetSocket.emit('kicked', action === 'ban' ? 'Banani ste od strane administratora.' : 'Izbacili su vas iz sobe.');
                targetSocket.disconnect();
            }
        }
    });

    socket.on('disconnect', () => {
        const user = activeUsers[socket.id];
        if (user) {
            delete activeUsers[socket.id];
            broadcastUserList();
            io.emit('systemMsg', `${user.name} je napustio/la chat.`);
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Balkanci Chat radi na portu ${PORT}`));
