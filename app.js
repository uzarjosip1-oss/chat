const socket = io({
  reconnection: true,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000
});

let myNick = "";
let myRole = "guest"; // 'guest' | 'user' | 'mod' | 'admin'
let isAdmin = false;
let isMod = false;
let myColor = "#e2e8f0";
let myStatus = "online";
let myStatusText = "";
let activeRoom = "main";
let onlineUsers = [];
let pvtUnread = {};
let blockedUsers = new Set(JSON.parse(localStorage.getItem("balkanci_blocked") || "[]"));
let soundEnabled = localStorage.getItem("balkanci_sound") !== "0";
let currentTheme = localStorage.getItem("balkanci_theme") || "dark";
let currentReply = null;
let currentPinnedNotice = "";
let savedSession = null;

try {
  savedSession = JSON.parse(localStorage.getItem("balkanci_session") || "null");
} catch (e) {
  savedSession = null;
}

const COLORS = [
  "#e2e8f0", "#f87171", "#fb923c", "#facc15", "#a3e635", "#4ade80",
  "#34d399", "#2dd4bf", "#38bdf8", "#60a5fa", "#818cf8", "#a78bfa",
  "#c084fc", "#e879f9", "#f472b6", "#fb7185", "#fdba74", "#fde047"
];

const QUICK_EMOJIS = [
  "😀", "😂", "🤣", "😍", "😘", "😎", "🥳", "😜", "🤔", "😢",
  "😭", "😡", "👍", "👎", "❤️", "💔", "🔥", "🎉", "🍻", "☕",
  "🇭🇷", "🇧🇦", "🇷🇸", "🇸🇮", "🇲🇪", "🇲🇰", "🎶", "🙏", "💪", "👋"
];

const EXTRA_EMOJIS = [
  "🥰", "😇", "🤩", "🤪", "🤨", "🧐", "🤓", "😏", "😒", "🙄",
  "😬", "🤥", "😌", "😔", "😪", "🤤", "😴", "😷", "🤒", "🤕",
  "🤢", "🤮", "🤧", "🥵", "🥶", "🥴", "😵", "🤯", "🤠", "🥺",
  "🤗", "🤭", "🤫", "🤥", "😈", "👿", "💀", "☠️", "💩", "🤡",
  "👻", "👽", "🤖", "💋", "💌", "💘", "💝", "💖", "💗", "💓",
  "💞", "💕", "💟", "❣️", "🧡", "💛", "💚", "💙", "💜", "🖤",
  "🤍", "🤎", "💯", "💢", "💥", "💫", "💦", "💨", "🕳️", "💣",
  "💬", "👁️‍🗨️", "🗨️", "🗯️", "💭", "💤", "👋", "🤚", "🖐️", "✋",
  "🖖", "👌", "🤌", "🤏", "✌️", "🤞", "🤟", "🤘", "🤙", "👈",
  "👉", "👆", "🖕", "👇", "☝️", "👏", "🙌", "👐", "🤲", "🤝",
  "💅", "🤳", "💪", "🦾", "🦿", "🦵", "🦶", "👂", "🦻", "👃",
  "🧠", "🫀", "🫁", "🦷", "🦴", "👀", "👁️", "👅", "👄", "👶",
  "🌹", "🥀", "🌺", "🌻", "🌼", "🌷", "🌱", "🪴", "🌲", "🌳",
  "🌴", "🌵", "🍀", "🍁", "🍂", "🍃", "🍇", "🍈", "🍉", "🍊",
  "🍋", "🍌", "🍍", "🥭", "🍎", "🍏", "🍐", "🍑", "🍒", "🍓",
  "🥝", "🍅", "🥥", "🥑", "🍆", "🥔", "🥕", "🌽", "🌶️", "🫑",
  "🥒", "🥬", "🥦", "🧄", "🧅", "🍄", "🥜", "🌰", "🍞", "🥐",
  "🥖", "🥨", "🥯", "🥞", "🧇", "🧀", "🍖", "🍗", "🥩", "🥓",
  "🍔", "🍟", "🍕", "🌭", "🥪", "🌮", "🌯", "🫔", "🥙", "🧆",
  "🥚", "🍳", "🥘", "🍲", "🫕", "🥣", "🥗", "🍿", "🧈", "🧂",
  "🥫", "🍱", "🍘", "🍙", "🍚", "🍛", "🍜", "🍝", "🍠", "🍢",
  "🍣", "🍤", "🍥", "🥮", "🍡", "🥟", "🥠", "🥡", "🦀", "🦞",
  "🦐", "🦑", "🦪", "🍦", "🍧", "🍨", "🍩", "🍪", "🎂", "🍰",
  "🧁", "🥧", "🍫", "🍬", "🍭", "🍮", "🍯", "🍼", "🥛", "🍵",
  "🍶", "🍾", "🍷", "🍸", "🍹", "🍺", "🥂", "🥃", "🥤", "🧋",
  "🧃", "🧉", "🧊", "⚽", "🏀", "🏈", "⚾", "🥎", "🎾", "🏐",
  "🏉", "🥏", "🎱", "🪀", "🏓", "🏸", "🏒", "🏑", "🥍", "🏏",
  "🪃", "🥅", "⛳", "🪁", "🏹", "🎣", "🤿", "🥊", "🥋", "🎽",
  "🛹", "🛼", "🛷", "⛸️", "🥌", "🎿", "⛷️", "🏂", "🪂", "🏋️",
  "🚗", "🚕", "🚙", "🚌", "🚎", "🏎️", "🚓", "🚑", "🚒", "🚐",
  "🛻", "🚚", "🚛", "🚜", "🏍️", "🛵", "🚲", "🛴", "🚨", "🚔",
  "✈️", "🛫", "🛬", "🚀", "🛸", "🚁", "🛶", "⛵", "🚤", "🛥️",
  "🛳️", "⛴️", "🚢", "⚓", "⛽", "🚧", "🚦", "🚥", "🗺️", "🗿",
  "🗽", "🗼", "🏰", "🏯", "🏟️", "🎡", "🎢", "🎠", "⛲", "⛱️",
  "🏖️", "🏝️", "🏜️", "🌋", "⛰️", "🏔️", "🗻", "🏕️", "⛺", "🏠"
];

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
    if (!trimmed || trimmed === "[object Object]") return "";
    return trimmed;
  }
  if (typeof val === "object") {
    if (typeof val.text === "string") {
      const t = val.text.trim();
      if (!t || t === "[object Object]") return "";
      return t;
    }
    return "";
  }
  return "";
}

function applyPinnedNotice(rawNotice) {
  const text = extractNoticeText(rawNotice);
  currentPinnedNotice = text;
  const bar = $("pinnedNoticeBar");
  const textEl = $("pinnedNoticeText");
  if (!bar || !textEl) return;

  if (!text) {
    textEl.textContent = "";
    bar.style.display = "none";
  } else {
    textEl.textContent = text;
    bar.style.display = "flex";
  }
}

function openPinModal() {
  if (!isAdmin && !isMod) return;
  const modal = $("pinModal");
  if (!modal) return;
  const inp = modal.querySelector("input");
  if (inp) {
    inp.value = extractNoticeText(currentPinnedNotice);
  }
  modal.style.display = "flex";
  if (inp) setTimeout(() => inp.focus(), 50);
}

function closePinModal() {
  const modal = $("pinModal");
  if (modal) modal.style.display = "none";
}

function savePinnedNotice() {
  if (!isAdmin && !isMod) return;
  const modal = $("pinModal");
  const inp = modal ? modal.querySelector("input") : $("inpPinNotice");
  const text = inp ? inp.value.trim() : "";
  socket.emit("setPinnedNotice", { text });
  applyPinnedNotice(text);
  closePinModal();
}

function savePin() {
  savePinnedNotice();
}

function clearPinnedNotice() {
  if (!isAdmin && !isMod) return;
  const modal = $("pinModal");
  const inp = modal ? modal.querySelector("input") : $("inpPinNotice");
  if (inp) inp.value = "";
  socket.emit("setPinnedNotice", { text: "" });
  applyPinnedNotice("");
  closePinModal();
}

function bindPinModalButtons() {
  const modal = $("pinModal");
  if (!modal) return;
  const btns = modal.querySelectorAll("button");
  btns.forEach((btn) => {
    const label = (btn.textContent || "").toLowerCase();
    if (label.includes("spremi")) {
      btn.onclick = (e) => {
        e.preventDefault();
        savePinnedNotice();
      };
    } else if (label.includes("ukloni")) {
      btn.onclick = (e) => {
        e.preventDefault();
        clearPinnedNotice();
      };
    }
  });
}

function applyTheme(theme) {
  currentTheme = theme === "light" ? "light" : "dark";
  document.body.classList.toggle("light-theme", currentTheme === "light");
  const btn = $("btnThemeToggle");
  if (btn) btn.textContent = currentTheme === "light" ? "🌙" : "☀️";
  localStorage.setItem("balkanci_theme", currentTheme);
}

function toggleTheme() {
  applyTheme(currentTheme === "light" ? "dark" : "light");
}

function updateSoundBtn() {
  const btn = $("btnSoundToggle");
  if (btn) btn.textContent = soundEnabled ? "🔔" : "🔕";
}

function toggleSound() {
  soundEnabled = !soundEnabled;
  localStorage.setItem("balkanci_sound", soundEnabled ? "1" : "0");
  updateSoundBtn();
}

function playBeep() {
  if (!soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
  } catch (e) {}
}

function switchAuthTab(tab) {
  ["guest", "login", "register", "admin"].forEach((t) => {
    const panel = $("auth-" + t);
    const btn = $("tab-" + t);
    if (panel) panel.style.display = t === tab ? "block" : "none";
    if (btn) btn.classList.toggle("active", t === tab);
  });
  const err = $("authError");
  if (err) err.textContent = "";
}

function showAuthError(msg) {
  const err = $("authError");
  if (err) err.textContent = msg || "";
}

function joinAsGuest() {
  const nick = ($("guestNick")?.value || "").trim();
  if (!nick) return showAuthError("Upiši nadimak za ulazak.");
  socket.emit("joinGuest", { nick });
}

function loginMember() {
  const nick = ($("loginNick")?.value || "").trim();
  const password = $("loginPass")?.value || "";
  if (!nick || !password) return showAuthError("Upiši nadimak i lozinku.");
  socket.emit("loginMember", { nick, password });
}

function registerMember() {
  const nick = ($("regNick")?.value || "").trim();
  const password = $("regPass")?.value || "";
  if (!nick || !password) return showAuthError("Upiši nadimak i lozinku.");
  socket.emit("registerMember", { nick, password });
}

function loginAdmin() {
  const password = $("adminPass")?.value || "";
  if (!password) return showAuthError("Upiši admin lozinku.");
  socket.emit("loginAdmin", { password });
}

function logoutChat() {
  localStorage.removeItem("balkanci_session");
  savedSession = null;
  socket.emit("explicitLogout");
  setTimeout(() => {
    location.reload();
  }, 150);
}

function updateRoleUI() {
  isAdmin = myRole === "admin";
  isMod = myRole === "mod";
  document.querySelectorAll(".admin-only").forEach((el) => {
    el.style.display = isAdmin ? "" : "none";
  });
  document.querySelectorAll(".mod-only").forEach((el) => {
    el.style.display = (isAdmin || isMod) ? "" : "none";
  });
  applyPinnedNotice(currentPinnedNotice);
}

function getRoleBadgeHtml(role) {
  if (role === "admin") return '<span class="role-badge admin" title="Admin">👑</span> ';
  if (role === "mod") return '<span class="role-badge mod" title="Moderator">🛡️</span> ';
  return "";
}

function formatMessageText(rawText) {
  let escaped = escapeHtml(rawText || "");
  const ytRegex = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[^\s<]*)?/g;
  let ytEmbeds = "";
  escaped = escaped.replace(ytRegex, (match, videoId) => {
    ytEmbeds += `<div class="yt-wrap"><iframe src="https://www.youtube.com/embed/${videoId}" allowfullscreen loading="lazy"></iframe></div>`;
    return `<a href="https://www.youtube.com/watch?v=${videoId}" target="_blank" rel="noopener noreferrer">${match}</a>`;
  });

  const urlRegex = /(^|[\s(>])(https?:\/\/[^\s<"]+)/g;
  escaped = escaped.replace(urlRegex, (m, prefix, url) => {
    if (url.includes("youtube.com/watch?v=")) return m;
    return `${prefix}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });

  escaped = escaped.replace(/(^|\s)(@[a-zA-Z0-9čćžšđČĆŽŠĐ_-]{2,20})/g, '$1<span class="mention">$2</span>');
  return escaped + ytEmbeds;
}

function buildReplyQuoteHtml(replyTo) {
  if (!replyTo || !replyTo.from) return "";
  const snippet = replyTo.text ? escapeHtml(replyTo.text) : "Poruka";
  return `<div class="reply-quote">↩️ <strong>${escapeHtml(replyTo.from)}:</strong> ${snippet}</div>`;
}

function setReply(msgObj) {
  if (!msgObj || !msgObj.from) return;
  let snippet = "";
  if (msgObj.type === "image") snippet = "📷 Slika";
  else if (msgObj.type === "voice") snippet = "🎤 Glasovna poruka";
  else snippet = String(msgObj.rawText || msgObj.text || "").slice(0, 90);

  currentReply = {
    id: msgObj.id || "",
    from: msgObj.from,
    text: snippet
  };

  const bar = $("replyBar");
  const txt = $("replyBarText");
  if (bar && txt) {
    txt.innerHTML = `↩️ Odgovaraš prema <strong>${escapeHtml(currentReply.from)}</strong>: „${escapeHtml(currentReply.text)}”`;
    bar.style.display = "flex";
  }
  const inp = $("msgInput");
  if (inp) {
    inp.placeholder = `Odgovor prema ${currentReply.from}: napiši poruku...`;
    inp.focus();
  }
}

function cancelReply() {
  currentReply = null;
  const bar = $("replyBar");
  if (bar) bar.style.display = "none";
  const inp = $("msgInput");
  if (inp) {
    inp.placeholder = activeRoom === "main"
      ? "Napiši poruku, @ime ili zalijepi link..."
      : `Privatna poruka za ${activeRoom}...`;
  }
}

function getRoomContainer(room) {
  if (room === "main") return $("room-main");
  const safeId = "room-pvt-" + encodeURIComponent(room);
  let el = document.getElementById(safeId);
  if (!el) {
    el = document.createElement("div");
    el.id = safeId;
    el.className = "messages-area";
    el.style.display = "none";
    $("chatContent")?.appendChild(el);
  }
  return el;
}

function openPvtTab(nick, switchTo = true) {
  if (!nick || nick === myNick) return;
  const tabsWrap = $("roomTabs");
  const tabId = "tab-pvt-" + encodeURIComponent(nick);
  let tab = document.getElementById(tabId);
  if (!tab && tabsWrap) {
    tab = document.createElement("div");
    tab.id = tabId;
    tab.className = "room-tab pvt-tab";
    tab.dataset.room = nick;

    const labelSpan = document.createElement("span");
    labelSpan.className = "tab-label";
    labelSpan.textContent = "💬 " + nick;

    const badgeSpan = document.createElement("span");
    badgeSpan.className = "unread-badge";
    badgeSpan.style.display = "none";

    const closeBtn = document.createElement("span");
    closeBtn.className = "close-tab";
    closeBtn.textContent = "✕";
    closeBtn.title = "Zatvori razgovor";
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      closePvtTab(nick);
    };

    tab.appendChild(labelSpan);
    tab.appendChild(badgeSpan);
    tab.appendChild(closeBtn);
    tab.onclick = () => switchRoom(nick);
    tabsWrap.appendChild(tab);
    socket.emit("getPvtHistory", { withUser: nick });
  }
  getRoomContainer(nick);
  if (switchTo) switchRoom(nick);
}

function closePvtTab(nick) {
  const tab = document.getElementById("tab-pvt-" + encodeURIComponent(nick));
  if (tab) tab.remove();
  const box = document.getElementById("room-pvt-" + encodeURIComponent(nick));
  if (box) box.remove();
  delete pvtUnread[nick];
  if (activeRoom === nick) switchRoom("main");
}

function switchRoom(room) {
  activeRoom = room;
  cancelReply();

  document.querySelectorAll(".room-tab").forEach((t) => {
    const isTarget = t.dataset.room === room;
    t.classList.toggle("active", isTarget);
    if (isTarget) {
      t.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  });

  document.querySelectorAll(".messages-area").forEach((area) => {
    area.style.display = "none";
  });

  const targetContainer = getRoomContainer(room);
  if (targetContainer) {
    targetContainer.style.display = "flex";
    targetContainer.scrollTop = targetContainer.scrollHeight;
  }

  if (room !== "main") {
    pvtUnread[room] = 0;
    const tab = document.getElementById("tab-pvt-" + encodeURIComponent(room));
    const badge = tab?.querySelector(".unread-badge");
    if (badge) badge.style.display = "none";
  }

  const inp = $("msgInput");
  if (inp) {
    inp.placeholder = room === "main"
      ? "Napiši poruku, @ime ili zalijepi link..."
      : `Privatna poruka za ${room}...`;
  }
}

function appendSystemMessage(room, text) {
  const box = getRoomContainer(room);
  if (!box) return;
  const div = document.createElement("div");
  div.className = "sys-msg";
  div.textContent = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function renderMessageElement(msg, room) {
  if (msg.from && blockedUsers.has(msg.from) && msg.from !== myNick) return;
  const box = getRoomContainer(room);
  if (!box) return;

  if (msg.id && box.querySelector(`[data-msg-id="${CSS.escape(msg.id)}"]`)) return;

  const isMine = msg.from === myNick;
  const row = document.createElement("div");
  row.className = "msg-row" + (isMine ? " mine" : "");
  if (msg.id) row.dataset.msgId = msg.id;

  const header = document.createElement("div");
  header.className = "msg-header";

  const senderSpan = document.createElement("span");
  senderSpan.className = "msg-sender";
  senderSpan.style.color = msg.color || "#e2e8f0";
  senderSpan.innerHTML = getRoleBadgeHtml(msg.role) + escapeHtml(msg.from || "Nepoznato");
  if (!isMine && msg.from) {
    senderSpan.style.cursor = "pointer";
    senderSpan.title = "Otvori privatni razgovor";
    senderSpan.onclick = () => openPvtTab(msg.from, true);
  }

  const timeSpan = document.createElement("span");
  timeSpan.className = "msg-time";
  timeSpan.textContent = msg.time || "";

  const actionsSpan = document.createElement("span");
  actionsSpan.className = "msg-actions";

  const replyBtn = document.createElement("button");
  replyBtn.type = "button";
  replyBtn.className = "msg-act-btn";
  replyBtn.textContent = "↩️";
  replyBtn.title = "Odgovori na poruku";
  replyBtn.onclick = () => setReply(msg);
  actionsSpan.appendChild(replyBtn);

  if (isMine && (!msg.type || msg.type === "text") && msg.id && msg.ts && (Date.now() - msg.ts < 60000)) {
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "msg-act-btn";
    editBtn.textContent = "✏️";
    editBtn.title = "Uredi poruku (do 60s)";
    editBtn.onclick = () => editOwnMessage(msg, room);
    actionsSpan.appendChild(editBtn);
  }

  const canDeleteContent = isMine || isAdmin || (isMod && msg.role !== "admin" && msg.role !== "mod");
  if (msg.type === "image" && msg.id && canDeleteContent) {
    const delImgBtn = document.createElement("button");
    delImgBtn.type = "button";
    delImgBtn.className = "del-media-btn";
    delImgBtn.textContent = "🗑️ Obriši sliku";
    delImgBtn.onclick = () => socket.emit("deleteImage", { id: msg.id, room });
    actionsSpan.appendChild(delImgBtn);
  }
  if (msg.type === "voice" && msg.id && canDeleteContent) {
    const delVoiceBtn = document.createElement("button");
    delVoiceBtn.type = "button";
    delVoiceBtn.className = "del-media-btn";
    delVoiceBtn.textContent = "🗑️ Obriši snimku";
    delVoiceBtn.onclick = () => socket.emit("deleteVoice", { id: msg.id, room });
    actionsSpan.appendChild(delVoiceBtn);
  }

  header.appendChild(senderSpan);
  header.appendChild(timeSpan);
  header.appendChild(actionsSpan);
  row.appendChild(header);

  if (msg.replyTo && msg.replyTo.from) {
    const qDiv = document.createElement("div");
    qDiv.innerHTML = buildReplyQuoteHtml(msg.replyTo);
    if (qDiv.firstChild) row.appendChild(qDiv.firstChild);
  }

  const body = document.createElement("div");
  body.className = "msg-body";

  if (msg.type === "image" && msg.data) {
    const img = document.createElement("img");
    img.src = msg.data;
    img.className = "chat-img";
    img.alt = "Slika";
    img.onclick = () => window.open(msg.data, "_blank");
    body.appendChild(img);
  } else if (msg.type === "voice" && msg.data) {
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.preload = "metadata";
    audio.src = msg.data;
    audio.className = "chat-audio";
    body.appendChild(audio);
  } else {
    body.innerHTML = formatMessageText(msg.rawText || msg.text || "");
    if (msg.edited) {
      const ed = document.createElement("span");
      ed.className = "edited-tag";
      ed.textContent = " (uređeno)";
      body.appendChild(ed);
    }
  }

  row.appendChild(body);
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;
}

function editOwnMessage(msg, room) {
  const current = msg.rawText || msg.text || "";
  const updated = prompt("Uredi svoju poruku:", current);
  if (updated === null) return;
  const trimmed = updated.trim();
  if (!trimmed || trimmed === current) return;
  socket.emit("editMsg", { id: msg.id, room, newText: trimmed });
}

function sendMessage() {
  const inp = $("msgInput");
  if (!inp) return;
  const text = inp.value.trim();
  if (!text) return;

  const payload = { text, replyTo: currentReply };
  if (activeRoom === "main") {
    socket.emit("pubMsg", payload);
  } else {
    socket.emit("pvtMsg", { to: activeRoom, text, replyTo: currentReply });
  }
  inp.value = "";
  cancelReply();
}

function toggleBlockUser(nick) {
  if (!nick || nick === myNick) return;
  if (blockedUsers.has(nick)) {
    blockedUsers.delete(nick);
  } else {
    blockedUsers.add(nick);
  }
  localStorage.setItem("balkanci_blocked", JSON.stringify(Array.from(blockedUsers)));
  renderUsers();
}

function renderUsers() {
  const list = $("usersList");
  const countEl = $("onlineCount");
  if (!list) return;

  const sorted = [...onlineUsers].sort((a, b) => {
    const rank = (r) => (r === "admin" ? 0 : r === "mod" ? 1 : r === "user" ? 2 : 3);
    const diff = rank(a.role) - rank(b.role);
    if (diff !== 0) return diff;
    return (a.nick || "").localeCompare(b.nick || "", "hr");
  });

  if (countEl) countEl.textContent = String(sorted.length);
  list.innerHTML = "";

  sorted.forEach((u) => {
    const item = document.createElement("div");
    item.className = "user-item";

    const topRow = document.createElement("div");
    topRow.className = "user-top-row";

    const leftInfo = document.createElement("div");
    leftInfo.className = "user-name-wrap";
    leftInfo.style.color = u.color || "#e2e8f0";

    const dot = document.createElement("span");
    dot.className = "status-dot " + (u.status || "online");
    leftInfo.appendChild(dot);

    const nameSpan = document.createElement("span");
    nameSpan.innerHTML = getRoleBadgeHtml(u.role) + escapeHtml(u.nick);
    leftInfo.appendChild(nameSpan);

    if (u.nick !== myNick) {
      leftInfo.style.cursor = "pointer";
      leftInfo.title = "Otvori privatni razgovor";
      leftInfo.onclick = () => openPvtTab(u.nick, true);
    }

    topRow.appendChild(leftInfo);

    if (u.nick !== myNick) {
      const blkBtn = document.createElement("button");
      blkBtn.type = "button";
      blkBtn.className = "block-btn";
      const isBlocked = blockedUsers.has(u.nick);
      blkBtn.textContent = isBlocked ? "✅" : "🚫";
      blkBtn.title = isBlocked ? "Odblokiraj korisnika" : "Blokiraj poruke ovog korisnika";
      blkBtn.onclick = (e) => {
        e.stopPropagation();
        toggleBlockUser(u.nick);
      };
      topRow.appendChild(blkBtn);
    }

    item.appendChild(topRow);

    if (u.statusText) {
      const stDiv = document.createElement("div");
      stDiv.className = "user-status-sub";
      stDiv.textContent = u.statusText;
      item.appendChild(stDiv);
    }

    // Kontrole za Admina i Moderatora (Moderator NE može dirati Admina niti drugog Moderatora)
    if (u.nick !== myNick) {
      const canModerateTarget = isAdmin || (isMod && u.role !== "admin" && u.role !== "mod");
      if (canModerateTarget) {
        const modRow = document.createElement("div");
        modRow.className = "mod-actions";

        const btnMute = document.createElement("button");
        btnMute.type = "button";
        btnMute.className = "mod-btn mute";
        btnMute.textContent = u.muted ? "Unmute" : "Mute";
        btnMute.onclick = (e) => {
          e.stopPropagation();
          socket.emit("adminAction", { action: "mute", target: u.nick });
        };
        modRow.appendChild(btnMute);

        const btnKick = document.createElement("button");
        btnKick.type = "button";
        btnKick.className = "mod-btn kick";
        btnKick.textContent = "Kick";
        btnKick.onclick = (e) => {
          e.stopPropagation();
          socket.emit("adminAction", { action: "kick", target: u.nick });
        };
        modRow.appendChild(btnKick);

        if (isAdmin) {
          const btnBan = document.createElement("button");
          btnBan.type = "button";
          btnBan.className = "mod-btn ban";
          btnBan.textContent = "Ban";
          btnBan.onclick = (e) => {
            e.stopPropagation();
            if (confirm(`Trajno zabraniti pristup korisniku ${u.nick}?`)) {
              socket.emit("adminAction", { action: "ban", target: u.nick });
            }
          };
          modRow.appendChild(btnBan);

          const btnMod = document.createElement("button");
          btnMod.type = "button";
          btnMod.className = "mod-btn role-mod";
          btnMod.textContent = u.role === "mod" ? "-Mod" : "+Mod";
          btnMod.title = u.role === "mod" ? "Ukloni Moderatora" : "Imenuj Moderatorom";
          btnMod.onclick = (e) => {
            e.stopPropagation();
            socket.emit("toggleMod", { target: u.nick });
          };
          modRow.appendChild(btnMod);
        }

        item.appendChild(modRow);
      }
    }

    list.appendChild(item);
  });
}

function initEmojiBars() {
  const quickBar = $("quickEmojiBar");
  const fullGrid = $("fullEmojiGrid");
  if (quickBar) {
    quickBar.innerHTML = "";
    QUICK_EMOJIS.forEach((em) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "emoji-btn";
      btn.textContent = em;
      btn.onclick = () => insertEmoji(em);
      quickBar.appendChild(btn);
    });
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "emoji-more-btn";
    moreBtn.textContent = "😀 Više (300+)";
    moreBtn.onclick = toggleEmojiModal;
    quickBar.appendChild(moreBtn);
  }

  if (fullGrid) {
    fullGrid.innerHTML = "";
    EXTRA_EMOJIS.forEach((em) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "emoji-btn";
      btn.textContent = em;
      btn.onclick = () => {
        insertEmoji(em);
        toggleEmojiModal();
      };
      fullGrid.appendChild(btn);
    });
  }
}

function insertEmoji(em) {
  const inp = $("msgInput");
  if (!inp) return;
  inp.value += em;
  inp.focus();
}

function toggleEmojiModal() {
  const m = $("emojiModal");
  if (!m) return;
  m.style.display = m.style.display === "flex" ? "none" : "flex";
}

function openColorModal() {
  const grid = $("colorGrid");
  if (grid) {
    grid.innerHTML = "";
    COLORS.forEach((c) => {
      const swatch = document.createElement("div");
      swatch.className = "color-swatch" + (c === myColor ? " selected" : "");
      swatch.style.background = c;
      swatch.onclick = () => {
        myColor = c;
        socket.emit("changeColor", { color: c });
        closeColorModal();
      };
      grid.appendChild(swatch);
    });
  }
  const m = $("colorModal");
  if (m) m.style.display = "flex";
}

function closeColorModal() {
  const m = $("colorModal");
  if (m) m.style.display = "none";
}

function openStatusModal() {
  const sel = $("statusSelect");
  const txt = $("statusTextInput");
  if (sel) sel.value = myStatus;
  if (txt) txt.value = myStatusText;
  const m = $("statusModal");
  if (m) m.style.display = "flex";
}

function closeStatusModal() {
  const m = $("statusModal");
  if (m) m.style.display = "none";
}

function saveStatus() {
  const sel = $("statusSelect");
  const txt = $("statusTextInput");
  myStatus = sel ? sel.value : "online";
  myStatusText = txt ? txt.value.trim().slice(0, 45) : "";
  socket.emit("updateStatus", { status: myStatus, statusText: myStatusText });
  closeStatusModal();
}

function openAdminPanel() {
  if (!isAdmin) return;
  socket.emit("getAdminLists");
  const m = $("adminModal");
  if (m) m.style.display = "flex";
}

function closeAdminPanel() {
  const m = $("adminModal");
  if (m) m.style.display = "none";
}

function clearMainRoom() {
  if (!isAdmin) return;
  if (confirm("Obrisati sve poruke u glavnoj sobi?")) {
    socket.emit("clearRoom");
  }
}

function toggleUsersSidebar() {
  const sb = $("usersSidebar");
  if (sb) sb.classList.toggle("open");
}

function handleImageUpload(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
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
        socket.emit("pubImage", { data: dataUrl, replyTo: currentReply });
      } else {
        socket.emit("pvtImage", { to: activeRoom, data: dataUrl, replyTo: currentReply });
      }
      cancelReply();
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
  e.target.value = "";
}

// Univerzalne glasovne poruke (16-bit mono WAV 16kHz za Android, iPhone i PC)
let isRecordingVoice = false;
let recStream = null;
let recAudioCtx = null;
let recProcessor = null;
let recSource = null;
let recSamples = [];
let recTimer = null;
let recSeconds = 0;

function encodeWavBase64(floatSamples, sampleRate) {
  const targetRate = 16000;
  const ratio = sampleRate / targetRate;
  const newLen = Math.floor(floatSamples.length / ratio);
  const resampled = new Float32Array(newLen);
  for (let i = 0; i < newLen; i++) {
    resampled[i] = floatSamples[Math.floor(i * ratio)] || 0;
  }

  const buffer = new ArrayBuffer(44 + resampled.length * 2);
  const view = new DataView(buffer);

  function writeStr(offset, str) {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  }

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + resampled.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, resampled.length * 2, true);

  let offset = 44;
  for (let i = 0; i < resampled.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, resampled[i]));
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
    recSource = recAudioCtx.createMediaStreamSource(recStream);
    recProcessor = recAudioCtx.createScriptProcessor(4096, 1, 1);
    recSamples = [];

    recProcessor.onaudioprocess = (ev) => {
      if (!isRecordingVoice) return;
      const ch = ev.inputBuffer.getChannelData(0);
      recSamples.push(new Float32Array(ch));
    };

    recSource.connect(recProcessor);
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
    alert("Nije omogućen pristup mikrofonu na uređaju.");
  }
}

function stopVoiceRecord(sendAudio) {
  if (!isRecordingVoice) return;
  isRecordingVoice = false;
  clearInterval(recTimer);

  const btn = $("btnVoice");
  if (btn) {
    btn.classList.remove("recording");
    btn.textContent = "🎤";
  }

  const sampleRate = recAudioCtx ? recAudioCtx.sampleRate : 44100;
  try {
    if (recProcessor) recProcessor.disconnect();
    if (recSource) recSource.disconnect();
    if (recStream) recStream.getTracks().forEach((t) => t.stop());
    if (recAudioCtx) recAudioCtx.close();
  } catch (e) {}

  if (sendAudio && recSamples.length > 0) {
    const totalLen = recSamples.reduce((acc, a) => acc + a.length, 0);
    const merged = new Float32Array(totalLen);
    let pos = 0;
    for (const chunk of recSamples) {
      merged.set(chunk, pos);
      pos += chunk.length;
    }
    const wavDataUrl = encodeWavBase64(merged, sampleRate);
    if (activeRoom === "main") {
      socket.emit("pubVoice", { data: wavDataUrl, replyTo: currentReply });
    } else {
      socket.emit("pvtVoice", { to: activeRoom, data: wavDataUrl, replyTo: currentReply });
    }
    cancelReply();
  }
  recSamples = [];
}

// Socket događaji
socket.on("connect", () => {
  if (myNick) {
    socket.emit("resume", {
      nick: myNick,
      role: myRole,
      color: myColor,
      status: myStatus,
      statusText: myStatusText,
      sessionToken: savedSession?.token || ""
    });
  } else if (savedSession && savedSession.nick && savedSession.token) {
    socket.emit("resume", savedSession);
  }
});

socket.on("authError", (msg) => {
  showAuthError(msg);
});

socket.on("joined", (data) => {
  myNick = data.nick;
  myRole = data.role || "guest";
  myColor = data.color || "#e2e8f0";
  myStatus = data.status || "online";
  myStatusText = data.statusText || "";

  if (data.sessionToken) {
    savedSession = {
      nick: myNick,
      role: myRole,
      color: myColor,
      token: data.sessionToken
    };
    localStorage.setItem("balkanci_session", JSON.stringify(savedSession));
  }

  const authScreen = $("authScreen");
  const chatApp = $("chatApp");
  if (authScreen) authScreen.style.display = "none";
  if (chatApp) chatApp.style.display = "flex";

  updateRoleUI();
  applyPinnedNotice(data.pinnedNotice);

  const mainBox = getRoomContainer("main");
  if (mainBox && Array.isArray(data.mainHistory)) {
    mainBox.innerHTML = "";
    data.mainHistory.forEach((m) => renderMessageElement(m, "main"));
  }
});

socket.on("roleUpdated", (data) => {
  if (!data) return;
  myRole = data.role || myRole;
  updateRoleUI();
  renderUsers();
  appendSystemMessage("main", myRole === "mod"
    ? "🛡️ Imenovan si Moderatorom sobe!"
    : "ℹ️ Tvoja uloga u sobi je ažurirana.");
});

socket.on("usersUpdate", (users) => {
  onlineUsers = Array.isArray(users) ? users : [];
  renderUsers();
});

socket.on("pinnedNotice", (notice) => {
  applyPinnedNotice(notice);
});

socket.on("sysMsg", (data) => {
  const room = data?.room || "main";
  const text = typeof data === "string" ? data : (data?.text || "");
  if (text) appendSystemMessage(room, text);
});

socket.on("pubMsg", (msg) => {
  renderMessageElement(msg, "main");
  if (msg.from !== myNick && !blockedUsers.has(msg.from)) playBeep();
});

socket.on("pvtMsg", (msg) => {
  const partner = msg.from === myNick ? msg.to : msg.from;
  if (!partner) return;
  if (msg.from !== myNick && blockedUsers.has(msg.from)) return;

  openPvtTab(partner, false);
  renderMessageElement(msg, partner);

  if (msg.from !== myNick) {
    playBeep();
    if (activeRoom !== partner) {
      pvtUnread[partner] = (pvtUnread[partner] || 0) + 1;
      const tab = document.getElementById("tab-pvt-" + encodeURIComponent(partner));
      const badge = tab?.querySelector(".unread-badge");
      if (badge) {
        badge.textContent = String(pvtUnread[partner]);
        badge.style.display = "inline-block";
      }
    }
  }
});

socket.on("pvtHistory", (data) => {
  if (!data || !data.withUser || !Array.isArray(data.history)) return;
  const box = getRoomContainer(data.withUser);
  if (!box) return;
  box.innerHTML = "";
  data.history.forEach((m) => renderMessageElement(m, data.withUser));
});

socket.on("msgEdited", (data) => {
  if (!data || !data.id) return;
  const el = document.querySelector(`[data-msg-id="${CSS.escape(data.id)}"] .msg-body`);
  if (el) {
    el.innerHTML = formatMessageText(data.newText || "") + '<span class="edited-tag"> (uređeno)</span>';
  }
});

socket.on("mediaDeleted", (data) => {
  if (!data || !data.id) return;
  const row = document.querySelector(`[data-msg-id="${CSS.escape(data.id)}"]`);
  if (row) row.remove();
});

socket.on("roomCleared", () => {
  const mainBox = getRoomContainer("main");
  if (mainBox) mainBox.innerHTML = "";
  appendSystemMessage("main", "🧹 Admin je očistio glavnu sobu.");
});

socket.on("kicked", (reason) => {
  alert(reason || "Izbačen si iz sobe.");
  localStorage.removeItem("balkanci_session");
  location.reload();
});

socket.on("banned", (reason) => {
  alert(reason || "Pristup ovom chatu ti je trajno zabranjen.");
  localStorage.removeItem("balkanci_session");
  location.reload();
});

socket.on("adminLists", (data) => {
  const regList = $("adminRegList");
  const banList = $("adminBanList");
  if (regList) {
    regList.innerHTML = "";
    (data.registered || []).forEach((u) => {
      const row = document.createElement("div");
      row.className = "admin-list-row";
      const isUserMod = u.role === "mod";
      row.innerHTML = `<span>${isUserMod ? "🛡️ " : ""}<strong style="color:${escapeHtml(u.color || "#e2e8f0")}">${escapeHtml(u.nick)}</strong></span>`;

      const btns = document.createElement("div");
      btns.style.display = "flex";
      btns.style.gap = "6px";

      const modBtn = document.createElement("button");
      modBtn.type = "button";
      modBtn.className = "mod-btn role-mod";
      modBtn.textContent = isUserMod ? "Ukloni Mod" : "Imenuj Mod";
      modBtn.onclick = () => {
        socket.emit("toggleMod", { target: u.nick });
        setTimeout(() => socket.emit("getAdminLists"), 200);
      };

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mod-btn ban";
      delBtn.textContent = "Obriši";
      delBtn.onclick = () => {
        if (confirm(`Obrisati registraciju člana ${u.nick}?`)) {
          socket.emit("deleteRegistered", { nick: u.nick });
        }
      };

      btns.appendChild(modBtn);
      btns.appendChild(delBtn);
      row.appendChild(btns);
      regList.appendChild(row);
    });
  }

  if (banList) {
    banList.innerHTML = "";
    (data.bans || []).forEach((b) => {
      const row = document.createElement("div");
      row.className = "admin-list-row";
      row.innerHTML = `<span>🚫 <strong>${escapeHtml(b.nick || b.ip || "Ban")}</strong></span>`;
      const unbanBtn = document.createElement("button");
      unbanBtn.type = "button";
      unbanBtn.className = "mod-btn mute";
      unbanBtn.textContent = "Skini Ban";
      unbanBtn.onclick = () => socket.emit("unbanUser", { id: b.id });
      row.appendChild(unbanBtn);
      banList.appendChild(row);
    });
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && myNick) {
    if (!socket.connected) socket.connect();
    socket.emit("resume", {
      nick: myNick,
      role: myRole,
      color: myColor,
      status: myStatus,
      statusText: myStatusText,
      sessionToken: savedSession?.token || ""
    });
  }
});

window.addEventListener("DOMContentLoaded", () => {
  applyTheme(currentTheme);
  updateSoundBtn();
  initEmojiBars();
  bindPinModalButtons();

  const inp = $("msgInput");
  if (inp) {
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });
  }

  const imgInput = $("imgUploadInput");
  if (imgInput) {
    imgInput.addEventListener("change", handleImageUpload);
  }
});
