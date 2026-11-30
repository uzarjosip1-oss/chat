const socket = io({
  transports: ["websocket", "polling"],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000
});

const NICK_COLORS = [
  "#60a5fa", "#34d399", "#fbbf24", "#f87171", "#a78bfa", "#f472b6",
  "#38bdf8", "#4ade80", "#facc15", "#fb923c", "#c084fc", "#fb7185",
  "#2dd4bf", "#a3e635", "#e879f9", "#818cf8", "#22d3ee", "#f59e0b"
];

const QUICK_EMOJIS = [
  "😀","😂","🤣","😊","😍","🥰","😘","😎","🤔","😅","😭","😡",
  "👍","👎","❤️","💔","🔥","🎉","🍻","🥂","☕","🎵","🎤","📷",
  "🇭🇷","🇷🇸","🇧🇦","🇸🇮","🇲🇪","🇲🇰","🙏","👏","💪","🤝","✨","💯"
];

const ALL_EMOJIS = [
  ...QUICK_EMOJIS,
  "😜","🤪","🤩","🥳","😏","😒","🙄","😬","😴","🤯","😱","🥶","🥵","🤢","😇","🤠",
  "🤡","👻","💀","👽","🤖","💩","💋","💌","💘","💝","💖","💗","💓","💞","💕","💟",
  "👌","✌️","🤞","🤟","🤘","🤙","👋","🤚","🖐️","✋","🖖","🙌","🤲","🤜","🤛","✊",
  "👑","🛡️","⚡","🌟","⭐","🌈","☀️","🌙","❄️","💧","🌊","🍀","🌹","🌻","🌴","🌵",
  "🍕","🍔","🍟","🌭","🍿","🥓","🥩","🍗","🍖","🍰","🎂","🍫","🍦","🍩","🍪","🍺",
  "🍷","🍸","🍹","🥃","🍾","⚽","🏀","🏈","⚾","🎾","🏐","🎱","🎮","🎲","🎯","🏆",
  "🚗","🚕","🚙","🏎️","🚓","🚑","🚒","✈️","🚀","🛸","⛵","🏠","🏰","🗽","🗼","⛰️"
];

let myNick = "";
let myColor = NICK_COLORS[0];
let myStatus = "online";
let myStatusText = "";
let isAdmin = false;
let isMod = false;
let isGuest = true;
let authMode = "guest";
let explicitLogout = false;
let lastJoinPayload = null;

let activeRoom = "main";
let pvtUsers = [];
let unreadPvt = {};
let onlineUsers = [];
let blockedUsers = new Set();
let replyTarget = null;
let currentPinnedNotice = "";
let lightTheme = false;
let soundEnabled = true;

let recStream = null;
let recAudioCtx = null;
let recProcessor = null;
let recSamples = [];
let recSampleRate = 16000;
let isRecordingVoice = false;
let recTimer = null;
let recSeconds = 0;

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function extractNoticeText(val) {
  if (!val) return "";
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "[object Object]" || trimmed === "null" || trimmed === "undefined") return "";
    return trimmed;
  }
  if (typeof val === "object") {
    if (typeof val.text === "string") return val.text.trim();
    if (typeof val.notice === "string") return val.notice.trim();
    if (typeof val.message === "string") return val.message.trim();
  }
  return "";
}

function initLoginScreen() {
  const colorBox = $("loginColors") || $("colorPicker") || document.querySelector(".color-grid");
  if (colorBox) {
    colorBox.innerHTML = "";
    NICK_COLORS.forEach((col, idx) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "color-dot" + (idx === 0 ? " selected" : "");
      dot.style.backgroundColor = col;
      dot.title = col;
      dot.onclick = () => {
        myColor = col;
        document.querySelectorAll("#loginColors .color-dot, #colorPicker .color-dot, .color-grid .color-dot").forEach(d => d.classList.remove("selected"));
        dot.classList.add("selected");
        const nickInp = $("inpNick") || $("loginNick");
        if (nickInp) nickInp.style.color = col;
      };
      colorBox.appendChild(dot);
    });
  }

  const headerColorBox = $("headerColorList") || $("modalColorGrid");
  if (headerColorBox) {
    headerColorBox.innerHTML = "";
    NICK_COLORS.forEach((col) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "color-dot";
      dot.style.backgroundColor = col;
      dot.onclick = () => {
        myColor = col;
        socket.emit("changeColor", col);
        closeModal("colorModal");
      };
      headerColorBox.appendChild(dot);
    });
  }

  setAuthMode("guest");
}

function setAuthMode(mode) {
  authMode = mode;
  const tabs = document.querySelectorAll(".auth-tab, .tab-btn, #tabGuest, #tabLogin, #tabReg");
  tabs.forEach(t => {
    t.classList.remove("active");
    const m = t.getAttribute("data-mode") || "";
    if (m === mode ||
      (mode === "guest" && t.id === "tabGuest") ||
      (mode === "login" && t.id === "tabLogin") ||
      (mode === "register" && t.id === "tabReg")) {
      t.classList.add("active");
    }
  });

  const passWrap = $("passGroup") || $("passWrap") || $("inpPass")?.parentElement;
  const passInp = $("inpPass") || $("loginPass");
  if (passInp) {
    if (mode === "guest") {
      passInp.style.display = "none";
      if (passWrap && passWrap.id) passWrap.style.display = "none";
    } else {
      passInp.style.display = "block";
      if (passWrap && passWrap.id) passWrap.style.display = "block";
      passInp.placeholder = mode === "register" ? "Odaberi lozinku za registraciju..." : "Upiši lozinku...";
    }
  }
}

window.setAuthMode = setAuthMode;

function doJoin() {
  const nickInp = $("inpNick") || $("loginNick");
  const passInp = $("inpPass") || $("loginPass");
  const nick = (nickInp ? nickInp.value : "").trim();
  const pass = (passInp ? passInp.value : "").trim();

  if (!nick || nick.length < 2) {
    alert("Upiši nadimak (najmanje 2 znaka).");
    return;
  }

  let effectiveMode = authMode;
  if (nick.toLowerCase() === "admin" && pass) {
    effectiveMode = "login";
  }

  const payload = {
    nick,
    pass,
    mode: effectiveMode,
    color: myColor,
    status: myStatus,
    statusText: myStatusText
  };

  explicitLogout = false;
  lastJoinPayload = payload;
  socket.emit("join", payload);
}

window.doJoin = doJoin;

function doLogout() {
  explicitLogout = true;
  lastJoinPayload = null;
  socket.emit("logout");
  myNick = "";
  isAdmin = false;
  isMod = false;
  pvtUsers = [];
  unreadPvt = {};
  activeRoom = "main";
  const loginBox = $("loginScreen") || $("authScreen");
  const chatBox = $("chatScreen") || $("appScreen");
  if (loginBox) loginBox.style.display = "flex";
  if (chatBox) chatBox.style.display = "none";
}

window.doLogout = doLogout;

socket.on("joinError", (msg) => {
  alert(msg || "Greška pri ulasku u chat.");
});

socket.on("joined", (data) => {
  myNick = data.nick;
  myColor = data.color || myColor;
  isAdmin = !!data.isAdmin;
  isMod = !!data.isMod;
  isGuest = !!data.isGuest;
  myStatus = data.status || "online";
  myStatusText = data.statusText || "";

  const loginBox = $("loginScreen") || $("authScreen");
  const chatBox = $("chatScreen") || $("appScreen");
  if (loginBox) loginBox.style.display = "none";
  if (chatBox) chatBox.style.display = "flex";

  updateRoleVisibility();
  applyPinnedNotice(data.pinnedNotice);

  if (Array.isArray(data.history)) {
    const mainBox = $("room-main");
    if (mainBox) mainBox.innerHTML = "";
    data.history.forEach(m => renderMessage("main", m, false));
    scrollToBottom("main");
  }

  switchRoom("main");
});

socket.on("connect", () => {
  if (!explicitLogout && lastJoinPayload && myNick) {
    socket.emit("resume", {
      ...lastJoinPayload,
      nick: myNick,
      color: myColor,
      status: myStatus,
      statusText: myStatusText
    });
  }
});

socket.on("resumed", (data) => {
  if (!data) return;
  isAdmin = !!data.isAdmin;
  isMod = !!data.isMod;
  updateRoleVisibility();
  applyPinnedNotice(data.pinnedNotice);
  if (Array.isArray(data.history)) {
    const mainBox = $("room-main");
    if (mainBox) mainBox.innerHTML = "";
    data.history.forEach(m => renderMessage("main", m, false));
    scrollToBottom("main");
  }
});

function updateRoleVisibility() {
  document.querySelectorAll(".admin-only").forEach(el => {
    el.style.display = isAdmin ? "" : "none";
  });
  document.querySelectorAll(".mod-only").forEach(el => {
    el.style.display = (isAdmin || isMod) ? "" : "none";
  });
}

function applyPinnedNotice(rawNotice) {
  const clean = extractNoticeText(rawNotice);
  currentPinnedNotice = clean;
  const bar = $("pinnedNoticeBar");
  const txt = $("pinnedNoticeText");
  if (!bar || !txt) return;
  if (!clean) {
    txt.textContent = "";
    bar.style.display = "none";
  } else {
    txt.textContent = clean;
    bar.style.display = "flex";
  }
}

function openPinModal() {
  if (!isAdmin && !isMod) return;
  const modal = $("pinModal");
  const inp = $("inpPinNotice") || (modal ? modal.querySelector("input") : null);
  if (inp) inp.value = currentPinnedNotice || "";
  if (modal) modal.style.display = "flex";
}

function savePinnedNotice() {
  if (!isAdmin && !isMod) return;
  const modal = $("pinModal");
  const inp = $("inpPinNotice") || (modal ? modal.querySelector("input") : null);
  const val = inp ? inp.value.trim() : "";
  socket.emit("setPinnedNotice", val);
  applyPinnedNotice(val);
  closeModal("pinModal");
}

function clearPinnedNotice() {
  if (!isAdmin && !isMod) return;
  const modal = $("pinModal");
  const inp = $("inpPinNotice") || (modal ? modal.querySelector("input") : null);
  if (inp) inp.value = "";
  socket.emit("setPinnedNotice", "");
  applyPinnedNotice("");
  closeModal("pinModal");
}

window.openPinModal = openPinModal;
window.savePinnedNotice = savePinnedNotice;
window.savePin = savePinnedNotice;
window.clearPinnedNotice = clearPinnedNotice;

socket.on("pinnedNotice", (notice) => {
  applyPinnedNotice(notice);
});

socket.on("users", (list) => {
  onlineUsers = Array.isArray(list) ? list : [];
  const me = onlineUsers.find(u => u.nick === myNick);
  if (me) {
    isAdmin = !!me.isAdmin;
    isMod = !!me.isMod;
    updateRoleVisibility();
  }
  renderUsers();
});

function getRoleBadge(user) {
  if (user.isAdmin) return '<span class="role-badge admin" title="Admin">👑</span>';
  if (user.isMod) return '<span class="role-badge mod" title="Moderator">🛡️</span>';
  return "";
}

function renderUsers() {
  const listEl = $("userList");
  const countEl = $("onlineCount");
  if (countEl) countEl.textContent = `Online (${onlineUsers.length})`;
  if (!listEl) return;

  listEl.innerHTML = "";
  onlineUsers.forEach(u => {
    const row = document.createElement("div");
    row.className = "user-item";

    const top = document.createElement("div");
    top.className = "user-top";

    const nameBtn = document.createElement("button");
    nameBtn.type = "button";
    nameBtn.className = "user-nick-btn";
    nameBtn.style.color = u.color || "#60a5fa";
    const statusDot = u.status === "busy" ? "🔴" : (u.status === "away" ? "🟡" : "🟢");
    nameBtn.innerHTML = `<span class="st-dot">${statusDot}</span> ${getRoleBadge(u)} <span>${escapeHtml(u.nick)}</span>`;
    nameBtn.onclick = () => {
      if (u.nick !== myNick) openPvt(u.nick);
    };
    top.appendChild(nameBtn);

    if (u.nick !== myNick) {
      const blkBtn = document.createElement("button");
      blkBtn.type = "button";
      blkBtn.className = "mini-icon-btn";
      const isBlocked = blockedUsers.has(u.nick);
      blkBtn.textContent = isBlocked ? "✅" : "🚫";
      blkBtn.title = isBlocked ? "Odblokiraj korisnika" : "Blokiraj korisnika";
      blkBtn.onclick = (e) => {
        e.stopPropagation();
        toggleBlockUser(u.nick);
      };
      top.appendChild(blkBtn);
    }

    row.appendChild(top);

    if (u.statusText) {
      const stLine = document.createElement("div");
      stLine.className = "user-status-line";
      stLine.textContent = u.statusText;
      row.appendChild(stLine);
    }

    const canModerateTarget = !u.isAdmin && u.nick !== myNick && (isAdmin || (isMod && !u.isMod));
    if (canModerateTarget) {
      const tools = document.createElement("div");
      tools.className = "mod-tools";

      const btnMute = document.createElement("button");
      btnMute.type = "button";
      btnMute.className = "btn-mod mute";
      btnMute.textContent = u.muted ? "Unmute" : "Mute";
      btnMute.onclick = () => socket.emit("adminAction", { action: "mute", target: u.nick });
      tools.appendChild(btnMute);

      const btnKick = document.createElement("button");
      btnKick.type = "button";
      btnKick.className = "btn-mod kick";
      btnKick.textContent = "Kick";
      btnKick.onclick = () => socket.emit("adminAction", { action: "kick", target: u.nick });
      tools.appendChild(btnKick);

      if (isAdmin) {
        const btnBan = document.createElement("button");
        btnBan.type = "button";
        btnBan.className = "btn-mod ban";
        btnBan.textContent = "Ban";
        btnBan.onclick = () => socket.emit("adminAction", { action: "ban", target: u.nick });
        tools.appendChild(btnBan);

        const btnMod = document.createElement("button");
        btnMod.type = "button";
        btnMod.className = "btn-mod role";
        btnMod.textContent = u.isMod ? "-Mod" : "+Mod";
        btnMod.title = u.isMod ? "Ukloni moderatora" : "Imenuj moderatorom";
        btnMod.onclick = () => socket.emit("toggleMod", u.nick);
        tools.appendChild(btnMod);
      }

      row.appendChild(tools);
    }

    listEl.appendChild(row);
  });
}

function toggleBlockUser(nick) {
  if (blockedUsers.has(nick)) {
    blockedUsers.delete(nick);
  } else {
    blockedUsers.add(nick);
  }
  renderUsers();
}

function openPvt(nick) {
  if (!nick || nick === myNick) return;
  if (!pvtUsers.includes(nick)) {
    pvtUsers.push(nick);
    ensurePvtRoomContainer(nick);
    socket.emit("getPvtHistory", nick);
  }
  unreadPvt[nick] = 0;
  renderRoomTabs();
  switchRoom("pvt:" + nick);
}

function closePvt(nick, e) {
  if (e) e.stopPropagation();
  pvtUsers = pvtUsers.filter(n => n !== nick);
  delete unreadPvt[nick];
  const box = $("room-pvt-" + nick);
  if (box) box.remove();
  renderRoomTabs();
  if (activeRoom === "pvt:" + nick) {
    switchRoom("main");
  }
}

function ensurePvtRoomContainer(nick) {
  const id = "room-pvt-" + nick;
  if ($(id)) return $(id);
  const host = $("messagesWrap") || $("chatBody") || $("room-main")?.parentElement;
  if (!host) return null;
  const div = document.createElement("div");
  div.id = id;
  div.className = "messages-area";
  div.style.display = "none";
  host.appendChild(div);
  return div;
}

function renderRoomTabs() {
  const tabsEl = $("roomTabs");
  if (!tabsEl) return;
  tabsEl.innerHTML = "";

  const mainTab = document.createElement("button");
  mainTab.type = "button";
  mainTab.className = "room-tab" + (activeRoom === "main" ? " active" : "");
  mainTab.textContent = "Glavna soba";
  mainTab.onclick = () => switchRoom("main");
  tabsEl.appendChild(mainTab);

  pvtUsers.forEach(nick => {
    const tab = document.createElement("button");
    tab.type = "button";
    const key = "pvt:" + nick;
    const unread = unreadPvt[nick] || 0;
    tab.className = "room-tab" + (activeRoom === key ? " active" : "") + (unread > 0 ? " unread" : "");
    tab.innerHTML = `<span>PM: ${escapeHtml(nick)}${unread > 0 ? ` (${unread})` : ""}</span> <span class="close-tab" title="Zatvori">✕</span>`;
    tab.onclick = () => switchRoom(key);
    const closeBtn = tab.querySelector(".close-tab");
    if (closeBtn) closeBtn.onclick = (e) => closePvt(nick, e);
    tabsEl.appendChild(tab);
  });
}

function switchRoom(roomKey) {
  activeRoom = roomKey;
  cancelReply();

  const mainBox = $("room-main");
  if (mainBox) mainBox.style.display = roomKey === "main" ? "flex" : "none";

  pvtUsers.forEach(nick => {
    const box = ensurePvtRoomContainer(nick);
    if (box) box.style.display = roomKey === "pvt:" + nick ? "flex" : "none";
  });

  if (roomKey.startsWith("pvt:")) {
    const target = roomKey.slice(4);
    unreadPvt[target] = 0;
  }

  renderRoomTabs();
  scrollToBottom(roomKey);

  const activeTab = document.querySelector(".room-tab.active");
  if (activeTab && activeTab.scrollIntoView) {
    activeTab.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }
}

function setReply(msg) {
  if (!msg || !msg.from) return;
  let snippet = "";
  if (msg.type === "image") snippet = "📷 Slika";
  else if (msg.type === "voice") snippet = "🎤 Glasovna poruka";
  else snippet = (msg.rawText || msg.text || "").replace(/<[^>]*>/g, "").trim();

  if (snippet.length > 80) snippet = snippet.slice(0, 80) + "...";
  replyTarget = {
    id: msg.id || "",
    from: msg.from,
    text: snippet || "Poruka"
  };

  const bar = $("replyBar");
  const barTxt = $("replyBarText");
  if (bar && barTxt) {
    barTxt.textContent = `↩️ Odgovaraš prema ${replyTarget.from}: „${replyTarget.text}”`;
    bar.style.display = "flex";
  }

  const inp = $("msgInput");
  if (inp) {
    inp.placeholder = `Odgovor prema ${replyTarget.from}: napiši poruku...`;
    inp.focus();
  }
}

function cancelReply() {
  replyTarget = null;
  const bar = $("replyBar");
  if (bar) bar.style.display = "none";
  const inp = $("msgInput");
  if (inp) inp.placeholder = "Napiši poruku, @ime ili zalijepi link...";
}

window.cancelReply = cancelReply;

function sendMessage() {
  const inp = $("msgInput");
  if (!inp) return;
  const text = inp.value.trim();
  if (!text) return;

  const payload = {
    text,
    replyTo: replyTarget ? { ...replyTarget } : null
  };

  if (activeRoom === "main") {
    socket.emit("pubMsg", payload);
  } else if (activeRoom.startsWith("pvt:")) {
    const to = activeRoom.slice(4);
    socket.emit("pvtMsg", { ...payload, to });
  }

  inp.value = "";
  cancelReply();
}

window.sendMessage = sendMessage;

function getRoomContainer(roomKey) {
  if (roomKey === "main") return $("room-main");
  if (roomKey.startsWith("pvt:")) {
    return ensurePvtRoomContainer(roomKey.slice(4));
  }
  return null;
}

function scrollToBottom(roomKey) {
  const box = getRoomContainer(roomKey);
  if (box) {
    box.scrollTop = box.scrollHeight;
  }
}

function formatMessageText(raw) {
  let safe = escapeHtml(raw || "");
  safe = safe.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
    const ytMatch = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    if (ytMatch) {
      const vid = ytMatch[1];
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a><div class="yt-wrap"><iframe src="https://www.youtube.com/embed/${vid}" allowfullscreen loading="lazy"></iframe></div>`;
    }
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });
  safe = safe.replace(/(@[A-Za-z0-9_čćžšđČĆŽŠĐ-]+)/g, '<span class="mention">$1</span>');
  return safe;
}

function renderMessage(roomKey, msg, playSound = true) {
  if (!msg) return;
  if (msg.from && blockedUsers.has(msg.from)) return;

  const box = getRoomContainer(roomKey);
  if (!box) return;

  if (msg.type === "system") {
    const sys = document.createElement("div");
    sys.className = "sys-msg";
    sys.textContent = msg.text || "";
    box.appendChild(sys);
    scrollToBottom(roomKey);
    return;
  }

  const row = document.createElement("div");
  row.className = "msg-row" + (msg.from === myNick ? " mine" : "");
  if (msg.id) row.setAttribute("data-msg-id", msg.id);

  if (msg.replyTo && msg.replyTo.from) {
    const q = document.createElement("div");
    q.className = "reply-quote";
    const qText = msg.replyTo.text ? `: „${escapeHtml(msg.replyTo.text)}”` : "";
    q.innerHTML = `↩️ <strong>${escapeHtml(msg.replyTo.from)}</strong>${qText}`;
    row.appendChild(q);
  }

  const head = document.createElement("div");
  head.className = "msg-head";

  const badge = msg.isAdmin ? "👑 " : (msg.isMod ? "🛡️ " : "");
  const author = document.createElement("span");
  author.className = "msg-author";
  author.style.color = msg.color || "#60a5fa";
  author.textContent = badge + (msg.from || "Korisnik");
  author.onclick = () => {
    if (msg.from && msg.from !== myNick) openPvt(msg.from);
  };
  head.appendChild(author);

  const time = document.createElement("span");
  time.className = "msg-time";
  time.textContent = msg.time || "";
  head.appendChild(time);

  const actions = document.createElement("span");
  actions.className = "msg-actions";

  const btnReply = document.createElement("button");
  btnReply.type = "button";
  btnReply.className = "msg-act-btn";
  btnReply.textContent = "↩️";
  btnReply.title = "Odgovori na poruku";
  btnReply.onclick = () => setReply(msg);
  actions.appendChild(btnReply);

  if (msg.from === myNick && msg.id && (!msg.type || msg.type === "text")) {
    const btnEdit = document.createElement("button");
    btnEdit.type = "button";
    btnEdit.className = "msg-act-btn";
    btnEdit.textContent = "✏️";
    btnEdit.title = "Uredi poruku (unutar 60s)";
    btnEdit.onclick = () => {
      const current = msg.rawText || msg.text || "";
      const next = prompt("Uredi poruku:", current);
      if (next !== null && next.trim() && next.trim() !== current) {
        socket.emit("editMsg", { id: msg.id, room: roomKey, text: next.trim() });
      }
    };
    actions.appendChild(btnEdit);
  }

  const canDelete = msg.id && (isAdmin || msg.from === myNick || (isMod && !msg.isAdmin));
  if (canDelete) {
    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "msg-act-btn del";
    btnDel.textContent = "🗑️";
    btnDel.title = "Obriši poruku";
    btnDel.onclick = () => {
      socket.emit("deleteMsg", { id: msg.id, room: roomKey });
    };
    actions.appendChild(btnDel);
  }

  head.appendChild(actions);
  row.appendChild(head);

  const body = document.createElement("div");
  body.className = "msg-body";

  if (msg.type === "image" && msg.image) {
    const img = document.createElement("img");
    img.src = msg.image;
    img.className = "chat-img";
    img.alt = "Slika";
    img.onclick = () => window.open(msg.image, "_blank");
    body.appendChild(img);
  } else if (msg.type === "voice" && msg.audio) {
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.preload = "metadata";
    audio.className = "chat-audio";
    audio.src = msg.audio;
    body.appendChild(audio);
  } else {
    body.innerHTML = formatMessageText(msg.text || "");
    if (msg.edited) {
      const ed = document.createElement("span");
      ed.className = "edited-tag";
      ed.textContent = " (uređeno)";
      body.appendChild(ed);
    }
  }

  row.appendChild(body);
  box.appendChild(row);
  scrollToBottom(roomKey);

  if (playSound && msg.from !== myNick && soundEnabled) {
    playBeep();
  }
}

socket.on("pubMsg", (msg) => {
  renderMessage("main", msg, true);
});

socket.on("pvtMsg", (msg) => {
  const partner = msg.from === myNick ? msg.to : msg.from;
  if (!partner) return;
  if (blockedUsers.has(partner)) return;

  if (!pvtUsers.includes(partner)) {
    pvtUsers.push(partner);
    ensurePvtRoomContainer(partner);
  }
  const key = "pvt:" + partner;
  renderMessage(key, msg, true);

  if (activeRoom !== key && msg.from !== myNick) {
    unreadPvt[partner] = (unreadPvt[partner] || 0) + 1;
  }
  renderRoomTabs();
});

socket.on("pvtHistory", ({ partner, history }) => {
  if (!partner || !Array.isArray(history)) return;
  const key = "pvt:" + partner;
  const box = ensurePvtRoomContainer(partner);
  if (box) box.innerHTML = "";
  history.forEach(m => renderMessage(key, m, false));
  scrollToBottom(key);
});

socket.on("msgEdited", ({ id, room, text }) => {
  const el = document.querySelector(`[data-msg-id="${id}"] .msg-body`);
  if (el) {
    el.innerHTML = formatMessageText(text) + '<span class="edited-tag"> (uređeno)</span>';
  }
});

socket.on("msgDeleted", ({ id }) => {
  const el = document.querySelector(`[data-msg-id="${id}"]`);
  if (el) el.remove();
});

socket.on("roomCleared", () => {
  const mainBox = $("room-main");
  if (mainBox) mainBox.innerHTML = "";
});

socket.on("kicked", (reason) => {
  alert(reason || "Izbacili su te iz sobe.");
  doLogout();
});

function handleImageUpload(input) {
  const file = input?.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      const maxDim = 900;
      let w = img.width;
      let h = img.height;
      if (w > maxDim || h > maxDim) {
        if (w > h) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
      }
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.78);

      if (activeRoom === "main") {
        socket.emit("pubImage", { image: dataUrl, replyTo: replyTarget });
      } else if (activeRoom.startsWith("pvt:")) {
        socket.emit("pvtImage", { to: activeRoom.slice(4), image: dataUrl, replyTo: replyTarget });
      }
      cancelReply();
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
  input.value = "";
}

window.handleImageUpload = handleImageUpload;

function encodeWavBase64(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  function writeStr(offset, str) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return "data:audio/wav;base64," + btoa(binary);
}

function downsampleBuffer(buffer, inputRate, outputRate) {
  if (outputRate === inputRate) return buffer;
  const ratio = inputRate / outputRate;
  const newLength = Math.round(buffer.length / ratio);
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

async function toggleVoiceRecord() {
  const btn = $("btnVoice");
  if (isRecordingVoice) {
    stopVoiceRecord(true);
    return;
  }

  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    recAudioCtx = new AudioCtx();
    if (recAudioCtx.state === "suspended") {
      await recAudioCtx.resume();
    }

    const source = recAudioCtx.createMediaStreamSource(recStream);
    recProcessor = recAudioCtx.createScriptProcessor(4096, 1, 1);
    recSamples = [];
    recSampleRate = recAudioCtx.sampleRate || 44100;

    recProcessor.onaudioprocess = (e) => {
      if (!isRecordingVoice) return;
      const input = e.inputBuffer.getChannelData(0);
      recSamples.push(new Float32Array(input));
    };

    source.connect(recProcessor);
    recProcessor.connect(recAudioCtx.destination);

    isRecordingVoice = true;
    recSeconds = 0;
    if (btn) {
      btn.classList.add("recording");
      btn.textContent = "⏹️ 0s";
    }

    recTimer = setInterval(() => {
      recSeconds++;
      if (btn) btn.textContent = `⏹️ ${recSeconds}s`;
      if (recSeconds >= 12) {
        stopVoiceRecord(true);
      }
    }, 1000);
  } catch (err) {
    alert("Mikrofon nije dostupan ili nije dopušten.");
  }
}

function stopVoiceRecord(sendAudio) {
  const btn = $("btnVoice");
  isRecordingVoice = false;
  if (recTimer) {
    clearInterval(recTimer);
    recTimer = null;
  }
  if (btn) {
    btn.classList.remove("recording");
    btn.textContent = "🎤";
  }

  try {
    if (recProcessor) recProcessor.disconnect();
    if (recStream) recStream.getTracks().forEach(t => t.stop());
  } catch (_) {}

  if (sendAudio && recSamples.length > 0) {
    const totalLen = recSamples.reduce((acc, arr) => acc + arr.length, 0);
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const arr of recSamples) {
      merged.set(arr, offset);
      offset += arr.length;
    }
    const downsampled = downsampleBuffer(merged, recSampleRate, 16000);
    const wavDataUrl = encodeWavBase64(downsampled, 16000);

    if (activeRoom === "main") {
      socket.emit("pubVoice", { audio: wavDataUrl, replyTo: replyTarget });
    } else if (activeRoom.startsWith("pvt:")) {
      socket.emit("pvtVoice", { to: activeRoom.slice(4), audio: wavDataUrl, replyTo: replyTarget });
    }
    cancelReply();
  }

  try {
    if (recAudioCtx) recAudioCtx.close();
  } catch (_) {}
  recSamples = [];
}

window.toggleVoiceRecord = toggleVoiceRecord;

function renderEmojiBars() {
  const quickEl = $("quickEmojis");
  if (quickEl) {
    quickEl.innerHTML = "";
    QUICK_EMOJIS.forEach(em => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "emoji-btn";
      b.textContent = em;
      b.onclick = () => insertEmoji(em);
      quickEl.appendChild(b);
    });
    const more = document.createElement("button");
    more.type = "button";
    more.className = "emoji-more-btn";
    more.textContent = "😊 Više";
    more.onclick = () => openModal("emojiModal");
    quickEl.appendChild(more);
  }

  const allEl = $("allEmojisGrid");
  if (allEl) {
    allEl.innerHTML = "";
    ALL_EMOJIS.forEach(em => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "emoji-btn";
      b.textContent = em;
      b.onclick = () => {
        insertEmoji(em);
        closeModal("emojiModal");
      };
      allEl.appendChild(b);
    });
  }
}

function insertEmoji(em) {
  const inp = $("msgInput");
  if (!inp) return;
  inp.value += em;
  inp.focus();
}

function openModal(id) {
  const el = $(id);
  if (el) el.style.display = "flex";
}

function closeModal(id) {
  const el = $(id);
  if (el) el.style.display = "none";
}

window.openModal = openModal;
window.closeModal = closeModal;

function saveStatus() {
  const sel = $("selStatus");
  const txt = $("inpStatusText");
  myStatus = sel ? sel.value : "online";
  myStatusText = txt ? txt.value.trim() : "";
  socket.emit("setStatus", { status: myStatus, statusText: myStatusText });
  closeModal("statusModal");
}

window.saveStatus = saveStatus;

function toggleTheme() {
  lightTheme = !lightTheme;
  document.body.classList.toggle("light-theme", lightTheme);
}

function toggleSound() {
  soundEnabled = !soundEnabled;
  const btn = $("btnSound");
  if (btn) btn.textContent = soundEnabled ? "🔔" : "🔕";
}

function clearMainRoom() {
  if (!isAdmin) return;
  if (confirm("Očistiti sve poruke u glavnoj sobi?")) {
    socket.emit("clearRoom");
  }
}

window.toggleTheme = toggleTheme;
window.toggleSound = toggleSound;
window.clearMainRoom = clearMainRoom;

function playBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 660;
    gain.gain.value = 0.04;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, 90);
  } catch (_) {}
}

document.addEventListener("DOMContentLoaded", () => {
  initLoginScreen();
  renderEmojiBars();

  const msgInp = $("msgInput");
  if (msgInp) {
    msgInp.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });
  }

  const nickInp = $("inpNick") || $("loginNick");
  if (nickInp) {
    nickInp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doJoin();
    });
  }
  const passInp = $("inpPass") || $("loginPass");
  if (passInp) {
    passInp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doJoin();
    });
  }
});
