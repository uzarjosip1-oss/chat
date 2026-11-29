const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    pingTimeout: 60000,
    pingInterval: 25000
});

// --- POSTAVKE ADMINISTRATORA ---
const ADMIN_USERNAME = "Admin";       // Ime administratora
const ADMIN_PASSWORD = "Carter15";    // <-- PROMIJENI OVU LOZINKU!

// Putanja za spremanje registriranih korisnika
const USERS_FILE = path.join(__dirname, 'users.json');

// Učitavanje registriranih korisnika u memoriju radi maksimalne brzine
let registeredUsers = {};
if (fs.existsSync(USERS_FILE)) {
    try {
        registeredUsers = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    } catch (e) {
        registeredUsers = {};
    }
}

function saveRegisteredUsers() {
    fs.writeFile(USERS_FILE, JSON.stringify(registeredUsers, null, 2), (err) => {
        if (err) console.error("Greška pri spremanju korisnika:", err);
    });
}

function hashPassword(password) {
    return crypto.createHash('sha256').update(password).digest('hex');
}

const activeUsers = {}; // { socketId: { id, name, role, color, ip } }
const bannedIPs = new Set();

// Paleta boja za korisničke nadimke
const USER_COLORS = [
    '#89b4fa', '#a6e3a1', '#f9e2af', '#fab387', 
    '#cba6f7', '#94e2d5', '#74c7ec', '#f5c2e7', '#eba0ac'
];

function getRandomColor() {
    return USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];
}

app.use(express.static(path.join(__dirname, 'public')));

function sanitize(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function formatMessage(text) {
    let safeText = sanitize(text);
    // Pretvara YouTube linkove (obične, kratke, shorts) u responzivni embed player
    const ytRegex = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)?/g;
    return safeText.replace(ytRegex, '<div class="yt-container"><iframe src="https://www.youtube.com/embed/$1" frameborder="0" allowfullscreen loading="lazy"></iframe></div>');
}

function broadcastUserList() {
    const list = Object.values(activeUsers).map(u => ({
        id: u.id,
        name: u.name,
        role: u.role,
        color: u.color
    }));
    // Sortiraj: Admin prvi, zatim registrirani, pa gosti
    list.sort((a, b) => {
        const order = { admin: 1, reg: 2, guest: 3 };
        return order[a.role] - order[b.role];
    });
    io.emit('userList', list);
}

io.on('connection', (socket) => {
    const clientIp = (socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();
    
    if (bannedIPs.has(clientIp)) {
        socket.emit('authError', 'Pristup vam je trajno zabranjen (Ban).');
        return socket.disconnect();
    }

    // 1. ULAZ KAO GOST
    socket.on('joinGuest', ({ username }) => {
        const cleanName = sanitize(username).trim().substring(0, 18);
        if (!cleanName || cleanName.length < 2) {
            return socket.emit('authError', 'Nadimak mora imati barem 2 znaka.');
        }
        const lowerName = cleanName.toLowerCase();

        // Provjera je li ime rezervirano (Admin ili registrirani korisnik)
        if (lowerName === ADMIN_USERNAME.toLowerCase() || registeredUsers[lowerName]) {
            return socket.emit('authError', 'Ovaj nadimak je registriran i zaštićen lozinkom. Odaberite drugi ili se prijavite.');
        }

        // Provjera je li netko već online s tim imenom
        if (Object.values(activeUsers).some(u => u.name.toLowerCase() === lowerName)) {
            return socket.emit('authError', 'Netko s tim nadimkom je trenutno u sobi.');
        }

        const color = getRandomColor();
        activeUsers[socket.id] = { id: socket.id, name: cleanName, role: 'guest', color, ip: clientIp };
        
        socket.emit('loginSuccess', { id: socket.id, name: cleanName, role: 'guest', color });
        broadcastUserList();
        io.emit('systemMsg', `${cleanName} (Gost) se pridružio/la razgovoru.`);
    });

    // 2. REGISTRACIJA NOVOG KORISNIKA
    socket.on('registerUser', ({ username, password }) => {
        const cleanName = sanitize(username).trim().substring(0, 18);
        if (!cleanName || cleanName.length < 2) {
            return socket.emit('authError', 'Nadimak mora imati barem 2 znaka.');
        }
        if (!password || password.length < 4) {
            return socket.emit('authError', 'Lozinka mora imati barem 4 znaka.');
        }

        const lowerName = cleanName.toLowerCase();
        if (lowerName === ADMIN_USERNAME.toLowerCase() || registeredUsers[lowerName]) {
            return socket.emit('authError', 'Taj nadimak je već zauzet!');
        }

        const color = getRandomColor();
        registeredUsers[lowerName] = {
            displayName: cleanName,
            passwordHash: hashPassword(password),
            color: color
        };
        saveRegisteredUsers();

        // Automatska prijava nakon registracije
        activeUsers[socket.id] = { id: socket.id, name: cleanName, role: 'reg', color, ip: clientIp };
        socket.emit('loginSuccess', { id: socket.id, name: cleanName, role: 'reg', color });
        broadcastUserList();
        io.emit('systemMsg', `${cleanName} se registrirao/la i ušao/la u sobu.`);
    });

    // 3. PRIJAVA REGISTRIRANOG KORISNIKA
    socket.on('loginUser', ({ username, password }) => {
        const cleanName = sanitize(username).trim();
        const lowerName = cleanName.toLowerCase();
        const record = registeredUsers[lowerName];

        if (!record || record.passwordHash !== hashPassword(password || '')) {
            return socket.emit('authError', 'Pogrešan nadimak ili lozinka.');
        }

        if (Object.values(activeUsers).some(u => u.name.toLowerCase() === lowerName)) {
            return socket.emit('authError', 'Ovaj račun je već prijavljen u sobi.');
        }

        activeUsers[socket.id] = { id: socket.id, name: record.displayName, role: 'reg', color: record.color, ip: clientIp };
        socket.emit('loginSuccess', { id: socket.id, name: record.displayName, role: 'reg', color: record.color });
        broadcastUserList();
        io.emit('systemMsg', `${record.displayName} se pridružio/la razgovoru.`);
    });

    // 4. POSEBNA PRIJAVA ZA ADMINISTRATORA
    socket.on('loginAdmin', ({ username, password }) => {
        const cleanName = sanitize(username).trim();
        if (cleanName.toLowerCase() !== ADMIN_USERNAME.toLowerCase() || password !== ADMIN_PASSWORD) {
            return socket.emit('authError', 'Neispravni administratorski podaci!');
        }

        const adminColor = '#f38ba8'; // Posebna crveno-ružičasta boja za Admina
        activeUsers[socket.id] = { id: socket.id, name: ADMIN_USERNAME, role: 'admin', color: adminColor, ip: clientIp };
        
        socket.emit('loginSuccess', { id: socket.id, name: ADMIN_USERNAME, role: 'admin', color: adminColor });
        broadcastUserList();
        io.emit('systemMsg', `Administrator ${ADMIN_USERNAME} je ušao u sobu.`);
    });

    // JAVNA PORUKA (GLAVNA SOBA)
    socket.on('publicMsg', (msg) => {
        const user = activeUsers[socket.id];
        if (!user || !msg || !msg.trim()) return;

        io.emit('publicMsg', {
            senderId: user.id,
            senderName: user.name,
            role: user.role,
            color: user.color,
            text: formatMessage(msg.substring(0, 600)),
            time: new Date().toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })
        });
    });

    // PRIVATNA PORUKA (PVR)
    socket.on('privateMsg', ({ toId, msg }) => {
        const sender = activeUsers[socket.id];
        const receiver = activeUsers[toId];
        if (!sender || !receiver || !msg || !msg.trim()) return;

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

    // ADMINISTRATORSKE NAREDBE
    socket.on('adminAction', ({ action, targetId }) => {
        const admin = activeUsers[socket.id];
        if (!admin || admin.role !== 'admin') return;

        if (action === 'clear') {
            io.emit('clearChat');
            io.emit('systemMsg', `Admin je očistio povijest glavne sobe.`);
        } else if (activeUsers[targetId]) {
            const targetSocket = io.sockets.sockets.get(targetId);
            const targetUser = activeUsers[targetId];
            if (action === 'ban') {
                bannedIPs.add(targetUser.ip);
            }
            if (targetSocket) {
                targetSocket.emit('kicked', action === 'ban' ? 'Administrator vas je trajno banao.' : 'Administrator vas je izbacio iz sobe.');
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
server.listen(PORT, () => console.log(`Brzi Chat Pro aktivan na portu ${PORT}`));
