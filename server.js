const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const https = require("https");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 5e6,
  pingTimeout: 60000,
  pingInterval: 25000
});

const PORT = process.env.PORT || 3000;
const ADMIN_PASS = process.env.ADMIN_PASS || "Carter15";
const DATA_FILE = path.join(__dirname, "chat-data.json");
const GIST_ID = process.env.GIST_ID || "";
const GIST_TOKEN = process.env.GIST_TOKEN || "";

const ALLOWED_COLORS = [
  "#38bdf8", "#f472b6", "#34d399", "#fbbf24", "#a78bfa", "#fb7185",
  "#22d3ee", "#f97316", "#4ade80", "#e879f9", "#facc15", "#60a5fa",
  "#f87171", "#2dd4bf", "#c084fc", "#fb923c", "#a3e635", "#f43f5e"
];

let store = {
  users: {},       // lowerName -> { name, pass, color, isMod }
  bans: {},        // lowerName -> true
  ipBans: {},      // ip -> true
  moderators: {},  // lowerName -> true
  pinnedNotice: "" // čisti string, nikad objekt
};

function normalizeNotice(val) {
  if (!val) return "";
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "[object Object]") return "";
    return trimmed.slice(0, 300);
  }
  if (typeof val === "object") {
    if (typeof val.text === "string") return normalizeNotice(val.text);
    if (typeof val.notice === "string") return normalizeNotice(val.notice);
    return "";
  }
  return "";
}

function loadLocalStore() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      if (raw && typeof raw === "object") {
        store.users = raw.users || {};
        store.bans = raw.bans || {};
        store.ipBans = raw.ipBans || {};
        store.moderators = raw.moderators || {};
        store.pinnedNotice = normalizeNotice(raw.pinnedNotice);
      }
    }
  } catch (e) {
    console.error("Greška pri učitavanju chat-data.json:", e.message);
  }
}

function saveLocalStore() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), "utf8");
  } catch (e) {
    console.error("Greška pri spremanju chat-data.json:", e.message);
  }
}

function loadFromGist() {
  if (!GIST_ID || !GIST_TOKEN) return;
  const opts = {
    hostname: "api.github.com",
    path: `/gists/${GIST_ID}`,
    method: "GET",
    headers: {
      "User-Agent": "BalkanciChat",
      "Authorization": `token ${GIST_TOKEN}`,
      "Accept": "application/vnd.github.v3+json"
    }
  };
  const req = https.request(opts, (res) => {
    let body = "";
    res.on("data", (chunk) => (body += chunk));
    res.on("end", () => {
      try {
        const parsed = JSON.parse(body);
        const fileObj = parsed.files && parsed.files["chat-data.json"];
        if (fileObj && fileObj.content) {
          const data = JSON.parse(fileObj.content);
          store.users = data.users || {};
          store.bans = data.bans || {};
          store.ipBans = data.ipBans || {};
          store.moderators = data.moderators || {};
          store.pinnedNotice = normalizeNotice(data.pinnedNotice);
          saveLocalStore();
          console.log("Podaci učitani iz GitHub Gista.");
        }
      } catch (e) {
        console.error("Gist parse error:", e.message);
      }
    });
  });
  req.on("error", (e) => console.error("Gist load error:", e.message));
  req.end();
}

let gistSaveTimer = null;
function scheduleSave() {
  saveLocalStore();
  if (!GIST_ID || !GIST_TOKEN) return;
  clearTimeout(gistSaveTimer);
  gistSaveTimer = setTimeout(() => {
    const payload = JSON.stringify({
      files: {
        "chat-data.json": {
          content: JSON.stringify(store, null, 2)
        }
      }
    });
    const opts = {
      hostname: "api.github.com",
      path: `/gists/${GIST_ID}`,
      method: "PATCH",
      headers: {
        "User-Agent": "BalkanciChat",
        "Authorization": `token ${GIST_TOKEN}`,
        "Accept": "application/vnd.github.v3+json",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload)
      }
    };
    const req = https.request(opts, (res) => {
      res.on("data", () => {});
    });
    req.on("error", (e) => console.error("Gist save error:", e.message));
    req.write(payload);
    req.end();
  }, 1500);
}

loadLocalStore();
loadFromGist();

// No-cache static files
app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  next();
});

app.get("/manifest.json", (req, res) => {
  res.json({
    name: "Balkanci Chat",
    short_name: "Balkanci",
    start_url: "/",
    display: "standalone",
    background_color: "#0b0f19",
    theme_color: "#0b0f19",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml"
      }
    ]
  });
});

app.get("/icon.svg", (req, res) => {
  res.type("image/svg+xml");
  res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
    <rect width="120" height="120" rx="28" fill="#1e293b"/>
    <circle cx="60" cy="60" r="42" fill="#38bdf8" opacity="0.2"/>
    <text x="60" y="75" font-size="56" text-anchor="middle" fill="#38bdf8" font-family="sans-serif" font-weight="bold">B</text>
  </svg>`);
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});
app.get("/style.css", (req, res) => {
  res.sendFile(path.join(__dirname, "style.css"));
});
app.get("/app.js", (req, res) => {
  res.sendFile(path.join(__dirname, "app.js"));
});

// Active state
const activeUsers = new Map(); // lowerName -> userObj
const mutedUsers = new Set();  // lowerName
const disconnectTimers = new Map(); // lowerName -> timeoutId
const floodMap = new Map(); // lowerName -> { lastMsg, lastMedia }

let mainHistory = []; // max 100
const pvtHistory = new Map(); // pairKey -> array of msgs (max 100)

function getPairKey(a, b) {
  return [a.toLowerCase(), b.toLowerCase()].sort().join("::");
}

function addMainHistory(item) {
  mainHistory.push(item);
  if (mainHistory.length > 100) mainHistory = mainHistory.slice(-100);
}

function addPvtHistory(a, b, item) {
  const key = getPairKey(a, b);
  const arr = pvtHistory.get(key) || [];
  arr.push(item);
  if (arr.length > 100) arr.splice(0, arr.length - 100);
  pvtHistory.set(key, arr);
}

function purgeGuestPvt(lowerName) {
  for (const key of Array.from(pvtHistory.keys())) {
    const parts = key.split("::");
    if (parts.includes(lowerName)) {
      pvtHistory.delete(key);
    }
  }
}

function getClientIp(socket) {
  const fwd = socket.handshake.headers["x-forwarded-for"];
  if (fwd) return String(fwd).split(",")[0].trim();
  return socket.handshake.address || "";
}

function sanitizeName(raw) {
  return String(raw || "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 20);
}

function sanitizeReply(replyTo) {
  if (!replyTo || typeof replyTo !== "object") return null;
  const from = sanitizeName(replyTo.from || "");
  const text = String(replyTo.text || "").replace(/[<>]/g, "").trim().slice(0, 140);
  if (!from && !text) return null;
  return { from, text };
}

function checkFlood(lowerName, isAdmin, isMod, isMedia) {
  if (isAdmin || isMod) return true;
  const now = Date.now();
  const rec = floodMap.get(lowerName) || { lastMsg: 0, lastMedia: 0 };
  if (isMedia) {
    if (now - rec.lastMedia < 4000) return false;
    rec.lastMedia = now;
  } else {
    if (now - rec.lastMsg < 800) return false;
    rec.lastMsg = now;
  }
  floodMap.set(lowerName, rec);
  return true;
}

function isUserMod(lowerName) {
  return !!store.moderators[lowerName];
}

function broadcastUsers() {
  const list = Array.from(activeUsers.values()).map((u) => ({
    name: u.name,
    color: u.color,
    isAdmin: !!u.isAdmin,
    isMod: !!u.isMod,
    isRegistered: !!u.isRegistered,
    isMuted: mutedUsers.has(u.lowerName),
    statusType: u.statusType || "online",
    statusText: u.statusText || ""
  }));

  list.sort((a, b) => {
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
    if (a.isMod !== b.isMod) return a.isMod ? -1 : 1;
    return a.name.localeCompare(b.name, "hr");
  });

  io.emit("userList", list);
}

function broadcastAdminData() {
  const regList = Object.values(store.users).map((u) => ({
    name: u.name,
    color: u.color,
    isMod: !!store.moderators[u.name.toLowerCase()]
  }));
  const banList = Object.keys(store.bans);
  const modList = Object.keys(store.moderators);
  for (const u of activeUsers.values()) {
    if (u.isAdmin) {
      io.to(u.socketId).emit("adminData", {
        registered: regList,
        bans: banList,
        moderators: modList
      });
    }
  }
}

function makeMsgId() {
  return Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}

function getTimeStr() {
  return new Date().toLocaleTimeString("hr-HR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Zagreb"
  });
}

io.on("connection", (socket) => {
  let currentUser = null;

  socket.on("join", (payload = {}) => {
    const mode = payload.mode || "guest";
    const ip = getClientIp(socket);

    if (store.ipBans[ip]) {
      socket.emit("joinError", "Pristup s ove IP adrese je blokiran.");
      return;
    }

    let name = sanitizeName(payload.name);
    const pass = String(payload.pass || "").trim();
    let color = ALLOWED_COLORS.includes(payload.color) ? payload.color : ALLOWED_COLORS[0];
    let isAdmin = false;
    let isRegistered = false;

    if (mode === "admin") {
      if (pass !== ADMIN_PASS) {
        socket.emit("joinError", "Pogrešna Admin lozinka!");
        return;
      }
      name = "Admin";
      isAdmin = true;
      isRegistered = true;
      color = payload.color && ALLOWED_COLORS.includes(payload.color) ? payload.color : "#fbbf24";
    } else if (mode === "register") {
      if (!name || name.length < 2) {
        socket.emit("joinError", "Nadimak mora imati barem 2 znaka.");
        return;
      }
      if (name.toLowerCase() === "admin") {
        socket.emit("joinError", "Taj nadimak je rezerviran.");
        return;
      }
      if (!pass || pass.length < 3) {
        socket.emit("joinError", "Lozinka mora imati barem 3 znaka.");
        return;
      }
      const lower = name.toLowerCase();
      if (store.bans[lower]) {
        socket.emit("joinError", "Ovaj račun je baniran.");
        return;
      }
      if (store.users[lower]) {
        socket.emit("joinError", "Nadimak je već registriran. Odaberi prijavu.");
        return;
      }
      store.users[lower] = { name, pass, color };
      scheduleSave();
      isRegistered = true;
    } else if (mode === "login") {
      if (!name) {
        socket.emit("joinError", "Upiši nadimak.");
        return;
      }
      const lower = name.toLowerCase();
      if (store.bans[lower]) {
        socket.emit("joinError", "Ovaj račun je baniran.");
        return;
      }
      const rec = store.users[lower];
      if (!rec) {
        socket.emit("joinError", "Korisnik nije registriran.");
        return;
      }
      if (rec.pass !== pass) {
        socket.emit("joinError", "Pogrešna lozinka.");
        return;
      }
      name = rec.name;
      color = rec.color || color;
      isRegistered = true;
    } else {
      // guest
      if (!name || name.length < 2) {
        socket.emit("joinError", "Nadimak mora imati barem 2 znaka.");
        return;
      }
      const lower = name.toLowerCase();
      if (lower === "admin" || store.users[lower]) {
        socket.emit("joinError", "Taj nadimak je zauzet ili registriran.");
        return;
      }
      if (store.bans[lower]) {
        socket.emit("joinError", "Ovaj nadimak je baniran.");
        return;
      }
    }

    const lowerName = name.toLowerCase();

    if (disconnectTimers.has(lowerName)) {
      clearTimeout(disconnectTimers.get(lowerName));
      disconnectTimers.delete(lowerName);
    }

    const existing = activeUsers.get(lowerName);
    if (existing && existing.socketId !== socket.id) {
      io.to(existing.socketId).emit("forceLogout", "Prijavili ste se s drugog uređaja ili kartice.");
    }

    const isMod = !isAdmin && isUserMod(lowerName);

    currentUser = {
      socketId: socket.id,
      name,
      lowerName,
      color,
      isAdmin,
      isMod,
      isRegistered,
      ip,
      statusType: payload.statusType || "online",
      statusText: String(payload.statusText || "").replace(/[<>]/g, "").trim().slice(0, 40)
    };

    activeUsers.set(lowerName, currentUser);

    socket.emit("joined", {
      name: currentUser.name,
      color: currentUser.color,
      isAdmin: currentUser.isAdmin,
      isMod: currentUser.isMod,
      isRegistered: currentUser.isRegistered,
      pinnedNotice: normalizeNotice(store.pinnedNotice),
      history: mainHistory
    });

    if (!existing) {
      const sysItem = {
        id: makeMsgId(),
        type: "system",
        text: `${isAdmin ? "👑 " : isMod ? "🛡️ " : ""}${currentUser.name} je ušao/la u sobu.`,
        time: getTimeStr()
      };
      addMainHistory(sysItem);
      io.emit("sysMsg", sysItem);
    }

    broadcastUsers();
    if (isAdmin) broadcastAdminData();
  });

  socket.on("resume", (payload = {}) => {
    const name = sanitizeName(payload.name);
    if (!name) return;
    const lowerName = name.toLowerCase();

    if (disconnectTimers.has(lowerName)) {
      clearTimeout(disconnectTimers.get(lowerName));
      disconnectTimers.delete(lowerName);
    }

    const existing = activeUsers.get(lowerName);
    if (existing) {
      existing.socketId = socket.id;
      existing.isMod = !existing.isAdmin && isUserMod(lowerName);
      currentUser = existing;
      socket.emit("joined", {
        name: currentUser.name,
        color: currentUser.color,
        isAdmin: currentUser.isAdmin,
        isMod: currentUser.isMod,
        isRegistered: currentUser.isRegistered,
        pinnedNotice: normalizeNotice(store.pinnedNotice),
        history: mainHistory
      });
      broadcastUsers();
      if (currentUser.isAdmin) broadcastAdminData();
    }
  });

  socket.on("changeColor", (newColor) => {
    if (!currentUser || !ALLOWED_COLORS.includes(newColor)) return;
    currentUser.color = newColor;
    if (currentUser.isRegistered && !currentUser.isAdmin && store.users[currentUser.lowerName]) {
      store.users[currentUser.lowerName].color = newColor;
      scheduleSave();
    }
    broadcastUsers();
  });

  socket.on("updateStatus", (data = {}) => {
    if (!currentUser) return;
    const allowed = ["online", "busy", "away"];
    const st = allowed.includes(data.statusType) ? data.statusType : "online";
    const txt = String(data.statusText || "").replace(/[<>]/g, "").trim().slice(0, 40);
    currentUser.statusType = st;
    currentUser.statusText = txt;
    broadcastUsers();
  });

  socket.on("pubMsg", (payload = {}) => {
    if (!currentUser) return;
    if (mutedUsers.has(currentUser.lowerName)) {
      socket.emit("sysMsg", { text: "🔇 Utišani ste i ne možete pisati u glavnoj sobi.", time: getTimeStr() });
      return;
    }
    if (!checkFlood(currentUser.lowerName, currentUser.isAdmin, currentUser.isMod, false)) return;

    const rawText = String(payload.text || "").trim().slice(0, 600);
    if (!rawText) return;

    const item = {
      id: makeMsgId(),
      type: "msg",
      from: currentUser.name,
      color: currentUser.color,
      isAdmin: currentUser.isAdmin,
      isMod: currentUser.isMod,
      text: rawText,
      replyTo: sanitizeReply(payload.replyTo),
      time: getTimeStr(),
      ts: Date.now()
    };

    addMainHistory(item);
    io.emit("pubMsg", item);
  });

  socket.on("editMsg", (payload = {}) => {
    if (!currentUser) return;
    const id = String(payload.id || "");
    const newText = String(payload.text || "").trim().slice(0, 600);
    if (!id || !newText) return;

    if (payload.target) {
      const targetLower = String(payload.target).toLowerCase();
      const key = getPairKey(currentUser.lowerName, targetLower);
      const arr = pvtHistory.get(key) || [];
      const msg = arr.find((m) => m.id === id && m.from === currentUser.name && m.type === "msg");
      if (!msg || Date.now() - (msg.ts || 0) > 65000) return;
      msg.text = newText;
      msg.edited = true;

      socket.emit("msgEdited", { id, text: newText, target: payload.target });
      const targetUser = activeUsers.get(targetLower);
      if (targetUser) {
        io.to(targetUser.socketId).emit("msgEdited", { id, text: newText, target: currentUser.name });
      }
    } else {
      const msg = mainHistory.find((m) => m.id === id && m.from === currentUser.name && m.type === "msg");
      if (!msg || Date.now() - (msg.ts || 0) > 65000) return;
      msg.text = newText;
      msg.edited = true;
      io.emit("msgEdited", { id, text: newText, target: null });
    }
  });

  socket.on("pubImg", (payload = {}) => {
    if (!currentUser) return;
    if (mutedUsers.has(currentUser.lowerName)) return;
    if (!checkFlood(currentUser.lowerName, currentUser.isAdmin, currentUser.isMod, true)) return;

    const img = String(payload.img || "");
    if (!img.startsWith("data:image/") || img.length > 2.5e6) return;

    const item = {
      id: makeMsgId(),
      type: "img",
      from: currentUser.name,
      color: currentUser.color,
      isAdmin: currentUser.isAdmin,
      isMod: currentUser.isMod,
      img,
      replyTo: sanitizeReply(payload.replyTo),
      time: getTimeStr(),
      ts: Date.now()
    };

    addMainHistory(item);
    io.emit("pubImg", item);
  });

  socket.on("pubVoice", (payload = {}) => {
    if (!currentUser) return;
    if (mutedUsers.has(currentUser.lowerName)) return;
    if (!checkFlood(currentUser.lowerName, currentUser.isAdmin, currentUser.isMod, true)) return;

    const audio = String(payload.audio || "");
    if (!audio.startsWith("data:audio/") || audio.length > 1.2e6) return;

    const item = {
      id: makeMsgId(),
      type: "voice",
      from: currentUser.name,
      color: currentUser.color,
      isAdmin: currentUser.isAdmin,
      isMod: currentUser.isMod,
      audio,
      replyTo: sanitizeReply(payload.replyTo),
      time: getTimeStr(),
      ts: Date.now()
    };

    addMainHistory(item);
    io.emit("pubVoice", item);
  });

  socket.on("getPvtHistory", (targetName) => {
    if (!currentUser || !targetName) return;
    const key = getPairKey(currentUser.lowerName, String(targetName));
    socket.emit("pvtHistory", {
      with: String(targetName),
      history: pvtHistory.get(key) || []
    });
  });

  socket.on("pvtMsg", (payload = {}) => {
    if (!currentUser) return;
    const toName = sanitizeName(payload.to);
    if (!toName) return;
    const toLower = toName.toLowerCase();
    const targetUser = activeUsers.get(toLower);
    if (!targetUser) return;

    if (!checkFlood(currentUser.lowerName, currentUser.isAdmin, currentUser.isMod, false)) return;
    const rawText = String(payload.text || "").trim().slice(0, 600);
    if (!rawText) return;

    const item = {
      id: makeMsgId(),
      type: "msg",
      from: currentUser.name,
      to: targetUser.name,
      color: currentUser.color,
      isAdmin: currentUser.isAdmin,
      isMod: currentUser.isMod,
      text: rawText,
      replyTo: sanitizeReply(payload.replyTo),
      time: getTimeStr(),
      ts: Date.now()
    };

    addPvtHistory(currentUser.lowerName, toLower, item);
    socket.emit("pvtMsg", item);
    if (targetUser.socketId !== socket.id) {
      io.to(targetUser.socketId).emit("pvtMsg", item);
    }
  });

  socket.on("pvtImg", (payload = {}) => {
    if (!currentUser) return;
    const toName = sanitizeName(payload.to);
    const targetUser = activeUsers.get(toName.toLowerCase());
    if (!targetUser) return;
    if (!checkFlood(currentUser.lowerName, currentUser.isAdmin, currentUser.isMod, true)) return;

    const img = String(payload.img || "");
    if (!img.startsWith("data:image/") || img.length > 2.5e6) return;

    const item = {
      id: makeMsgId(),
      type: "img",
      from: currentUser.name,
      to: targetUser.name,
      color: currentUser.color,
      isAdmin: currentUser.isAdmin,
      isMod: currentUser.isMod,
      img,
      replyTo: sanitizeReply(payload.replyTo),
      time: getTimeStr(),
      ts: Date.now()
    };

    addPvtHistory(currentUser.lowerName, targetUser.lowerName, item);
    socket.emit("pvtImg", item);
    if (targetUser.socketId !== socket.id) {
      io.to(targetUser.socketId).emit("pvtImg", item);
    }
  });

  socket.on("pvtVoice", (payload = {}) => {
    if (!currentUser) return;
    const toName = sanitizeName(payload.to);
    const targetUser = activeUsers.get(toName.toLowerCase());
    if (!targetUser) return;
    if (!checkFlood(currentUser.lowerName, currentUser.isAdmin, currentUser.isMod, true)) return;

    const audio = String(payload.audio || "");
    if (!audio.startsWith("data:audio/") || audio.length > 1.2e6) return;

    const item = {
      id: makeMsgId(),
      type: "voice",
      from: currentUser.name,
      to: targetUser.name,
      color: currentUser.color,
      isAdmin: currentUser.isAdmin,
      isMod: currentUser.isMod,
      audio,
      replyTo: sanitizeReply(payload.replyTo),
      time: getTimeStr(),
      ts: Date.now()
    };

    addPvtHistory(currentUser.lowerName, targetUser.lowerName, item);
    socket.emit("pvtVoice", item);
    if (targetUser.socketId !== socket.id) {
      io.to(targetUser.socketId).emit("pvtVoice", item);
    }
  });

  socket.on("deleteMsg", (payload = {}) => {
    if (!currentUser) return;
    const id = String(payload.id || "");
    if (!id) return;

    if (payload.target) {
      const targetLower = String(payload.target).toLowerCase();
      const key = getPairKey(currentUser.lowerName, targetLower);
      const arr = pvtHistory.get(key) || [];
      const idx = arr.findIndex((m) => m.id === id);
      if (idx === -1) return;
      const msg = arr[idx];
      if (msg.from !== currentUser.name && !currentUser.isAdmin) return;
      arr.splice(idx, 1);
      socket.emit("msgDeleted", { id, target: payload.target });
      const targetUser = activeUsers.get(targetLower);
      if (targetUser) {
        io.to(targetUser.socketId).emit("msgDeleted", { id, target: currentUser.name });
      }
    } else {
      const idx = mainHistory.findIndex((m) => m.id === id);
      if (idx === -1) return;
      const msg = mainHistory[idx];
      // Moderator ne može obrisati poruku Admina
      if (msg.isAdmin && !currentUser.isAdmin) return;
      if (msg.from !== currentUser.name && !currentUser.isAdmin && !currentUser.isMod) return;
      mainHistory.splice(idx, 1);
      io.emit("msgDeleted", { id, target: null });
    }
  });

  // Prikvačena obavijest (Admin i Moderator)
  function handlePinUpdate(rawVal) {
    if (!currentUser || (!currentUser.isAdmin && !currentUser.isMod)) return;
    const cleanText = normalizeNotice(rawVal);
    store.pinnedNotice = cleanText;
    scheduleSave();
    io.emit("pinnedNotice", cleanText);
  }

  socket.on("setPinnedNotice", handlePinUpdate);
  socket.on("setPin", handlePinUpdate);
  socket.on("pinNotice", handlePinUpdate);

  // Admin: imenovanje / skidanje Moderatora
  socket.on("toggleMod", (targetName) => {
    if (!currentUser || !currentUser.isAdmin) return;
    const lower = String(targetName || "").trim().toLowerCase();
    if (!lower || lower === "admin") return;

    if (store.moderators[lower]) {
      delete store.moderators[lower];
    } else {
      store.moderators[lower] = true;
    }
    scheduleSave();

    const activeTarget = activeUsers.get(lower);
    if (activeTarget) {
      activeTarget.isMod = !!store.moderators[lower];
      io.to(activeTarget.socketId).emit("roleUpdated", {
        isAdmin: activeTarget.isAdmin,
        isMod: activeTarget.isMod
      });
      const sysItem = {
        id: makeMsgId(),
        type: "system",
        text: activeTarget.isMod
          ? `🛡️ ${activeTarget.name} je imenovan/a Moderatorom.`
          : `ℹ️ ${activeTarget.name} više nije Moderator.`,
        time: getTimeStr()
      };
      addMainHistory(sysItem);
      io.emit("sysMsg", sysItem);
    }

    broadcastUsers();
    broadcastAdminData();
  });

  // Moderacija: Mute / Kick (Admin i Moderator, ali Moderator NIKAD ne može dirati Admina ili drugog Moderatora)
  socket.on("modAction", (payload = {}) => {
    if (!currentUser || (!currentUser.isAdmin && !currentUser.isMod)) return;
    const action = payload.action;
    const targetName = sanitizeName(payload.target);
    if (!targetName) return;
    const lower = targetName.toLowerCase();
    const targetUser = activeUsers.get(lower);

    // Zaštita Admina i drugih moderatora od moderatora
    if (lower === "admin" || (targetUser && targetUser.isAdmin)) return;
    if (!currentUser.isAdmin && (isUserMod(lower) || (targetUser && targetUser.isMod))) return;

    if (action === "mute") {
      if (mutedUsers.has(lower)) {
        mutedUsers.delete(lower);
        io.emit("sysMsg", { id: makeMsgId(), type: "system", text: `🔊 ${targetName} je ponovno dobio/la glas.`, time: getTimeStr() });
      } else {
        mutedUsers.add(lower);
        io.emit("sysMsg", { id: makeMsgId(), type: "system", text: `🔇 ${targetName} je utišan/a.`, time: getTimeStr() });
      }
      broadcastUsers();
    } else if (action === "kick") {
      if (targetUser) {
        io.to(targetUser.socketId).emit("forceLogout", "Izbacili su vas iz sobe.");
        activeUsers.delete(lower);
        io.emit("sysMsg", { id: makeMsgId(), type: "system", text: `👢 ${targetUser.name} je izbačen/a iz sobe.`, time: getTimeStr() });
        broadcastUsers();
      }
    } else if (action === "ban" && currentUser.isAdmin) {
      store.bans[lower] = true;
      delete store.moderators[lower];
      if (targetUser && targetUser.ip) {
        store.ipBans[targetUser.ip] = true;
      }
      scheduleSave();
      if (targetUser) {
        io.to(targetUser.socketId).emit("forceLogout", "Trajno ste banirani s chata.");
        activeUsers.delete(lower);
      }
      io.emit("sysMsg", { id: makeMsgId(), type: "system", text: `⛔ ${targetName} je trajno baniran/a.`, time: getTimeStr() });
      broadcastUsers();
      broadcastAdminData();
    }
  });

  socket.on("adminUnban", (targetLower) => {
    if (!currentUser || !currentUser.isAdmin) return;
    const lower = String(targetLower || "").toLowerCase();
    delete store.bans[lower];
    scheduleSave();
    broadcastAdminData();
  });

  socket.on("adminDeleteUser", (targetLower) => {
    if (!currentUser || !currentUser.isAdmin) return;
    const lower = String(targetLower || "").toLowerCase();
    delete store.users[lower];
    delete store.moderators[lower];
    scheduleSave();
    broadcastAdminData();
  });

  socket.on("clearRoom", () => {
    if (!currentUser || !currentUser.isAdmin) return;
    mainHistory = [];
    io.emit("roomCleared");
  });

  socket.on("explicitLogout", () => {
    if (!currentUser) return;
    const u = currentUser;
    currentUser = null;
    if (disconnectTimers.has(u.lowerName)) {
      clearTimeout(disconnectTimers.get(u.lowerName));
      disconnectTimers.delete(u.lowerName);
    }
    activeUsers.delete(u.lowerName);
    if (!u.isRegistered && !u.isAdmin) {
      purgeGuestPvt(u.lowerName);
    }
    const sysItem = {
      id: makeMsgId(),
      type: "system",
      text: `${u.name} je napustio/la sobu.`,
      time: getTimeStr()
    };
    addMainHistory(sysItem);
    io.emit("sysMsg", sysItem);
    broadcastUsers();
  });

  socket.on("disconnect", () => {
    if (!currentUser) return;
    const u = currentUser;
    const timer = setTimeout(() => {
      const latest = activeUsers.get(u.lowerName);
      if (latest && latest.socketId === u.socketId) {
        activeUsers.delete(u.lowerName);
        if (!u.isRegistered && !u.isAdmin) {
          purgeGuestPvt(u.lowerName);
        }
        const sysItem = {
          id: makeMsgId(),
          type: "system",
          text: `${u.name} je izašao/la iz sobe.`,
          time: getTimeStr()
        };
        addMainHistory(sysItem);
        io.emit("sysMsg", sysItem);
        broadcastUsers();
      }
      disconnectTimers.delete(u.lowerName);
    }, 300000); // 5 min zaštita na mobitelu
    disconnectTimers.set(u.lowerName, timer);
  });
});

server.listen(PORT, () => {
  console.log(`Balkanci Chat v7.2 radi na portu ${PORT}`);
});
