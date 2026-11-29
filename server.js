const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*" },
    pingTimeout: 60000,
    pingInterval: 25000
});

// ==========================================
// OVDJE PROMIJENI ADMIN LOZINKU PO ŽELJI:
const ADMIN_LOZINKA = "Carter15";
// ==========================================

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

const activeUsers = {}; // { socketId: { id, name, isAdmin, isRegistered, color, ip } }
const bannedIPs = new Set();

const NICK_COLORS = [
    '#89b4fa', '#a6e3a1', '#f9e2af', '#fab387',
    '#cba6f7', '#94e2d5', '#f5c2e7', '#74c7ec', '#eba0ac'
];

function getRandomColor() {
    return NICK_COLORS[Math.floor(Math.random() * NICK_COLORS.length)];
}

function sanitize(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function formatMessage(text) {
    let safeText = sanitize(text);
    const ytRegex = /(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)/g;
    return safeText.replace(ytRegex, (match, videoId) => {
        return `<div class="yt-wrap"><iframe src="https://www.youtube.com/embed/${videoId}" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>`;
    });
}

function broadcastUserList() {
    const list = Object.values(activeUsers).map(u => ({
        id: u.id,
        name: u.name,
        isAdmin: u.isAdmin,
        isRegistered: u.isRegistered,
        color: u.color
    }));
    // Admin na vrh, zatim registrirani, zatim gosti
    list.sort((a, b) => {
        if (a.isAdmin !== b.isAdmin) return b.isAdmin - a.isAdmin;
        if (a.isRegistered !== b.isRegistered) return b.isRegistered - a.isRegistered;
        return a.name.localeCompare(b.name);
    });
    io.emit('userList', list);
}

app.use(express.static(path.join(__dirname, 'public')));

io.on('connection', (socket) => {
    const clientIp = (socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();

    if (bannedIPs.has(clientIp)) {
        socket.emit('kicked', 'Vaša IP adresa je blokirana na ovom chatu.');
        return socket.disconnect();
    }

    // 1. ULAZ KAO GOST
    socket.on('joinGuest', ({ username }) => {
        const cleanName = sanitize((username || '').trim()).substring(0, 18);
        if (!cleanName) return socket.emit('authError', 'Unesite nadimak!');
        if (registeredUsers[cleanName.toLowerCase()]) {
            return socket.emit('authError', 'Taj nadimak je registriran. Odaberite drugi ili se prijavite.');
        }
        const inUse = Object.values(activeUsers).some(u => u.name.toLowerCase() === cleanName.toLowerCase());
        if (inUse) {
            return socket.emit('authError', 'Netko s tim nadimkom je već u sobi!');
        }

        const color = getRandomColor();
        activeUsers[socket.id] = {
            id: socket.id,
            name: cleanName,
            isAdmin: false,
            isRegistered: false,
            color,
            ip: clientIp
        };

        socket.emit('loginSuccess', { id: socket.id, name: cleanName, isAdmin: false, color });
        broadcastUserList();
        io.emit('systemMsg', `${cleanName} (Gost) je ušao/la u sobu.`);
    });

    // 2. REGISTRACIJA NOVOG ČLANA
    socket.on('registerUser', ({ username, password }) => {
        const cleanName = sanitize((username || '').trim()).substring(0, 18);
        const pass = (password || '').trim();
        if (!cleanName || pass.length < 3) {
            return socket.emit('authError', 'Nadimak je obavezan, a lozinka mora imati barem 3 znaka.');
        }
        const key = cleanName.toLowerCase();
        if (registeredUsers[key]) {
            return socket.emit('authError', 'Taj nadimak je već zauzet!');
        }

        const color = getRandomColor();
        registeredUsers[key] = { name: cleanName, password: pass, color };
        saveRegisteredUsers();

        activeUsers[socket.id] = {
            id: socket.id,
            name: cleanName,
            isAdmin: false,
            isRegistered: true,
            color,
            ip: clientIp
        };

        socket.emit('loginSuccess', { id: socket.id, name: cleanName, isAdmin: false, color });
        broadcastUserList();
        io.emit('systemMsg', `${cleanName} ✓ se registrirao/la i ušao/la u sobu.`);
    });

    // 3. PRIJAVA REGISTRIRANOG ČLANA
    socket.on('loginUser', ({ username, password }) => {
        const cleanName = sanitize((username || '').trim()).substring(0, 18);
        const pass = (password || '').trim();
        const key = cleanName.toLowerCase();
        const record = registeredUsers[key];

        if (!record || record.password !== pass) {
            return socket.emit('authError', 'Pogrešan nadimak ili lozinka.');
        }
        const inUse = Object.values(activeUsers).some(u => u.name.toLowerCase() === key);
        if (inUse) {
            return socket.emit('authError', 'Taj račun je već aktivan u sobi.');
        }

        activeUsers[socket.id] = {
            id: socket.id,
            name: record.name,
            isAdmin: false,
            isRegistered: true,
            color: record.color,
            ip: clientIp
        };

        socket.emit('loginSuccess', { id: socket.id, name: record.name, isAdmin: false, color: record.color });
        broadcastUserList();
        io.emit('systemMsg', `${record.name} ✓ se pridružio/la razgovoru.`);
    });

    // 4. ADMIN PRIJAVA
    socket.on('loginAdmin', ({ username, adminPass }) => {
        const cleanName = sanitize((username || 'Admin').trim()).substring(0, 18) || 'Admin';
        if (adminPass !== ADMIN_LOZINKA) {
            return socket.emit('authError', 'Netočna administratorska lozinka!');
        }

        const adminColor = '#ff4d6d'; // Posebna admin boja
        activeUsers[socket.id] = {
            id: socket.id,
            name: cleanName,
            isAdmin: true,
            isRegistered: true,
            color: adminColor,
            ip: clientIp
        };

        socket.emit('loginSuccess', { id: socket.id, name: cleanName, isAdmin: true, color: adminColor });
        broadcastUserList();
        io.emit('systemMsg', `Administrator ${cleanName} je ušao u sobu.`);
    });

    // GLAVNA SOBA PORUKA
    socket.on('publicMsg', (msg) => {
        const user = activeUsers[socket.id];
        if (!user || typeof msg !== 'string' || !msg.trim()) return;
        io.emit('publicMsg', {
            senderId: user.id,
            senderName: user.name,
            isAdmin: user.isAdmin,
            isRegistered: user.isRegistered,
            color: user.color,
            text: formatMessage(msg.substring(0, 600)),
            time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
        });
    });

    // PRIVATNI RAZGOVOR (PVR)
    socket.on('privateMsg', ({ toId, msg }) => {
        const sender = activeUsers[socket.id];
        const receiver = activeUsers[toId];
        if (!sender || !receiver || typeof msg !== 'string' || !msg.trim()) return;

        const payload = {
            fromId: sender.id,
            fromName: sender.name,
            fromColor: sender.color,
            toId: receiver.id,
            toName: receiver.name,
            text: formatMessage(msg.substring(0, 600)),
            time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
        };

        socket.emit('privateMsg', payload);
        if (toId !== socket.id) {
            io.to(toId).emit('privateMsg', payload);
        }
    });

    // ADMIN KONTROLE
    socket.on('adminAction', ({ action, targetId }) => {
        const admin = activeUsers[socket.id];
        if (!admin || !admin.isAdmin) return;

        if (action === 'clear') {
            io.emit('clearChat');
            io.emit('systemMsg', `Admin ${admin.name} je očistio glavnu sobu.`);
        } else if (activeUsers[targetId]) {
            const targetSocket = io.sockets.sockets.get(targetId);
            const targetUser = activeUsers[targetId];
            if (targetUser.isAdmin) return; // Admin ne može banati drugog admina

            if (action === 'ban') {
                bannedIPs.add(targetUser.ip);
                io.emit('systemMsg', `Korisnik ${targetUser.name} je trajno banan.`);
            } else if (action === 'kick') {
                io.emit('systemMsg', `Korisnik ${targetUser.name} je izbačen iz sobe.`);
            }

            if (targetSocket) {
                targetSocket.emit('kicked', action === 'ban' ? 'Banani ste od strane administratora.' : 'Izbacili su vas iz sobe.');
                targetSocket.disconnect();
            }
        }
    });

    // ODJAVA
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
server.listen(PORT, () => console.log(`Balkanci Chat aktivan na portu ${PORT}`));
