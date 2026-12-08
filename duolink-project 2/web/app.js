// =====================================================================
// DuoLink web UI. All user text goes through textContent (never innerHTML).
// Chat data lives only in the engine's memory: no localStorage, no cookies.
// =====================================================================
import { DuoLinkClient, decryptSave } from "./engine.js";
import { AndroidSmsTower } from "./sms-android.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const screens = ["start", "lobby", "verify", "alert", "chat", "ended"];
const show = (name) => screens.forEach((s) => $("s-" + s).classList.toggle("hidden", s !== name));
const q = new URLSearchParams(location.search);
let client = null, shotProtect = true, sosTimer = null;

// ---------- start ----------
// inside the Android app a native plugin sends REAL SMS; in a browser the SMS tower is simulated
const smsPlugin = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.registerPlugin?.("DuoLinkSms") : null;
function makeClient(name, phone) {
  const real = smsPlugin ? { towerFactory: ({ me, room, phones }) => new AndroidSmsTower({ user: me, room, plugin: smsPlugin, phones }), retrySmsMs: 30000, maxTries: 4 } : {};
  const c = new DuoLinkClient({ ...real, phone, username: name, url: (q.get("relay") || window.DUOLINK_RELAY || location.origin).replace(/^http/, "ws"), burnMs: (parseInt(q.get("burn")) || 900) * 1000, smsLoss: parseFloat(q.get("loss") ?? "0.12") });
  bind(c); return c;
}
function validName() {
  const n = $("name").value.trim();
  if (!/^[A-Za-z0-9_-]{2,16}$/.test(n)) { $("startErr").textContent = "Username: 2 to 16 letters, numbers, - or _"; return null; }
  const ph = $("phone").value.replace(/[\s-]/g, "");
  if (ph && !/^\+?[0-9]{6,15}$/.test(ph)) { $("startErr").textContent = "Phone number looks wrong"; return null; }
  if (smsPlugin && !ph) { $("startErr").textContent = "Enter your phone number to use offline SMS"; return null; }
  $("startErr").textContent = ""; smsPlugin?.requestPermissions?.().catch(() => {}); return n;
}
const phoneVal = () => $("phone").value.replace(/[\s-]/g, "") || null;
$("btnCreate").onclick = async () => {
  const n = validName(); if (!n) return;
  const cap = Math.min(10, Math.max(2, parseInt($("cap").value) || 2));
  client = makeClient(n, phoneVal());
  try { await client.connect(); $("code").value = ""; await client.create(cap); } catch (e) { $("startErr").textContent = "Cannot reach the relay: " + e.message; }
};
$("btnJoin").onclick = async () => {
  const n = validName(); if (!n) return;
  if (!$("code").value.trim()) { $("startErr").textContent = "Enter the session code"; return; }
  client = makeClient(n, phoneVal());
  try { await client.connect(); await client.join($("code").value); } catch (e) { $("startErr").textContent = "Cannot reach the relay: " + e.message; }
};
$("cap").oninput = () => { const v = parseInt($("cap").value) || 2; $("capHint").textContent = v > 4 ? "Above 4 people the chat uses the internet only (SMS would need one message per member)." : "Up to 4 people can fall back to SMS when offline."; };

// ---------- lobby ----------
$("btnStart").onclick = () => client.start();
$("attack").onchange = (e) => client.setAttack(e.target.checked);
function renderLobby() {
  $("codeBig").textContent = client.code || "";
  $("memCount").textContent = client.roster.length + " of " + (client.cap || "?");
  const ul = $("memList"); ul.replaceChildren();
  client.roster.forEach((m) => { const li = el("li", "", m.id + (m.id === client.me ? " (you)" : "")); if (m.id === client.host) li.append(el("span", "tag", "Host")); ul.append(li); });
  $("btnStart").classList.toggle("hidden", !(client.isHost && client.roster.length >= 2));
  $("lobbyMsg").textContent = client.phase === "waiting" ? "Waiting for the host to approve you..." : client.isHost ? "Approve people as they join, then press Start. The room locks when you start." : "Waiting for the host to start the chat...";
}
function renderRequests() {
  const box = $("reqBox"); box.replaceChildren();
  client.requests.forEach((u) => {
    const row = el("div", "card"); row.append(el("div", "", u + " wants to join"));
    const a = el("button", "primary", "Approve"), d = el("button", "danger", "Deny");
    a.onclick = () => { client.approve(u); renderRequests(); }; d.onclick = () => { client.deny(u); renderRequests(); };
    row.append(a, d); box.append(row);
  });
}

// ---------- verify / alert ----------
function renderVerify() {
  $("fp").textContent = client.fingerprint || "";
  const ul = $("proofList"); ul.replaceChildren();
  client.peers.forEach((id) => { const r = client.proofOk.get(id); const li = el("li", "", id); const t = el("span", "tag " + (r === false ? "bad" : ""), r === undefined ? "checking..." : r ? "Key proof OK" : "FAILED"); if (r) t.style.color = "var(--gr)"; li.append(t); ul.append(li); });
}
$("btnMatch").onclick = () => client.confirmFingerprint(true);
$("btnNoMatch").onclick = () => client.confirmFingerprint(false);
$("btnAlertEnd").onclick = () => client.end();

// ---------- chat ----------
function renderHeader() {
  const p = client.peers; $("chatTitle").textContent = p.length === 1 ? p[0] : "Group chat (" + client.roster.length + ")";
  $("avatar").textContent = (p.length === 1 ? p[0] : "G")[0].toUpperCase();
  $("chatSub").textContent = "Verified " + client.fingerprint;
}
function renderPresence() {
  if (client.phase !== "chat") return; const { counts } = client.presence(), box = $("presence"); box.replaceChildren();
  const cell = (cls, n) => { const s = el("span"); s.append(el("i", "dot " + cls), document.createTextNode(String(n))); return s; };
  box.append(cell("g", counts.green), cell("y", counts.yellow)); if (counts.grey || client.roster.length > 4) box.append(cell("n", counts.grey));
  box.setAttribute("aria-label", counts.green + " on internet, " + counts.yellow + " on SMS, " + counts.grey + " away");
}
function renderNotice() {
  const p = client.policy(); const n = $("notice");
  n.classList.toggle("hidden", !p.notice); n.textContent = p.notice || "";
  document.querySelectorAll("#menu [data-mode]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === client.manual)));
  const sms = $("mSms"); sms.disabled = client.roster.length > 4;
  $("mOffline").classList.toggle("on", client.forcedOffline);
}
function renderMsgs() {
  const box = $("msgs"); box.replaceChildren(el("div", "sys", "Session started. End-to-end encrypted. Tap a message to see how it was encrypted."));
  client.messages.forEach((m) => {
    const b = el("button", "bubble" + (m.mine ? " mine" : "") + (m.sos ? " sos" : "")); b.type = "button";
    if (!m.mine && client.roster.length > 2) b.append(el("span", "from", m.from));
    b.append(document.createTextNode((m.sos ? "SOS: " : "") + m.text));
    b.append(el("span", "meta", m.mine ? m.status + (m.xray ? " · " + m.xray.via : "") : m.via === "SMS" ? "via SMS" : ""));
    b.onclick = () => xray(m); box.append(b);
  });
  box.scrollTop = box.scrollHeight;
}
$("composer").onsubmit = (e) => { e.preventDefault(); const v = $("msgInput").value; if (!v.trim()) return; try { client.sendText(v); $("msgInput").value = ""; } catch (err) { $("notice").textContent = err.message; } };
const fmt = (ms) => { const s = Math.ceil(ms / 1000); return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); };

// ---------- Encryption X-ray ----------
function modal(...nodes) { const b = $("modalBody"); b.replaceChildren(...nodes); $("modal").classList.remove("hidden"); $("modalClose").focus(); }
$("modalClose").onclick = () => { $("modal").classList.add("hidden"); };
function step(n, title, body, mono) { const d = el("div", "step"); d.append(el("b", "n", String(n))); const c = el("div"); c.append(el("div", "", title)); if (body) c.append(el(mono ? "div" : "p", mono ? "box" : "hint", body)); d.append(c); return d; }
function xray(m) {
  const x = m.xray; const nodes = [el("h3", "", "Encryption X-ray")];
  nodes.push(step(1, "Your message (plain text, only on your phone)", m.text));
  if (!x) { nodes.push(el("p", "hint", "This message has not been sent yet.")); return modal(...nodes); }
  nodes.push(step(2, "Secret key #" + (x.counter + 1) + " (never sent)", "ECDH P-256 -> HKDF -> AES-256 key. A new one-way key is made for every message and the old one is deleted."));
  nodes.push(step(3, "Packet that leaves the phone (" + x.size + " bytes, via " + x.via + ")", "counter " + x.counter + " | nonce " + x.nonce + " | ciphertext + tag", true));
  nodes.push(step(4, "What a hacker or carrier sees", x.b64, true));
  nodes.push(el("p", "hint", "Padding to 32-byte blocks hides the real message length. One SMS holds about 120 bytes of packet."));
  modal(...nodes);
}

// ---------- menu ----------
const menu = $("menu");
$("btnMenu").onclick = (e) => { e.stopPropagation(); const open = menu.classList.toggle("hidden") === false; $("btnMenu").setAttribute("aria-expanded", String(open)); renderNotice(); };
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { menu.classList.add("hidden"); $("modal").classList.add("hidden"); $("btnMenu").setAttribute("aria-expanded", "false"); } });
document.addEventListener("click", (e) => { if (!menu.contains(e.target)) { menu.classList.add("hidden"); $("btnMenu").setAttribute("aria-expanded", "false"); } });
document.querySelectorAll("#menu [data-mode]").forEach((b) => (b.onclick = () => { client.setManual(b.dataset.mode); renderNotice(); }));
$("mOffline").onclick = () => { client.setForcedOffline(!client.forcedOffline); renderNotice(); };
$("mNet").onclick = () => { menu.classList.add("hidden"); $("btnMenu").setAttribute("aria-expanded", "false"); const p = $("netPanel"); p.classList.toggle("hidden"); $("mNet").classList.toggle("on", !p.classList.contains("hidden")); if (!p.classList.contains("hidden")) renderNet(); };
$("netClose").onclick = () => { $("netPanel").classList.add("hidden"); $("mNet").classList.remove("on"); };
$("mShot").onclick = () => { shotProtect = !shotProtect; $("mShot").classList.toggle("on", shotProtect); if (!shotProtect) $("s-chat").classList.remove("blurred"); };
$("mShot").classList.add("on");
const hideIfAway = () => { if (shotProtect && client?.phase === "chat") $("s-chat").classList.toggle("blurred", document.hidden || !document.hasFocus()); };
["visibilitychange"].forEach((ev) => document.addEventListener(ev, hideIfAway)); window.addEventListener("blur", hideIfAway); window.addEventListener("focus", () => $("s-chat").classList.remove("blurred"));
$("mFp").onclick = () => { menu.classList.add("hidden"); modal(el("h3", "", "Verify fingerprint"), el("div", "code", client.fingerprint), el("p", "hint", "Everyone in the chat must see exactly this code. Compare it on a phone call or in person. A different code means someone swapped a key.")); };
$("mEnd").onclick = () => client.end();
// emergency SOS: hold for 2 seconds
const sos = $("mSos");
sos.onpointerdown = () => { sos.textContent = "Keep holding..."; sosTimer = setTimeout(sendSos, 2000); };
const cancelSos = () => { clearTimeout(sosTimer); sos.textContent = "Emergency SOS (hold 2 seconds)"; };
sos.onpointerup = cancelSos; sos.onpointerleave = cancelSos; sos.onkeydown = (e) => { if (e.key === "Enter") sendSos(); };
function sendSos() {
  cancelSos(); menu.classList.add("hidden");
  const go = (loc) => { try { client.sendText("I need help." + loc, { sos: true }); } catch {} };
  if (navigator.geolocation) navigator.geolocation.getCurrentPosition((p) => go(" Location: " + p.coords.latitude.toFixed(4) + ", " + p.coords.longitude.toFixed(4)), () => go(" (location unavailable)"), { timeout: 3000 }); else go("");
}

// ---------- consent-based save ----------
$("mSave").onclick = async () => { menu.classList.add("hidden"); if (!client.save) await client.proposeSave(); renderSave(); };
function renderSave() {
  const s = client.save; if (!s) return;
  const nodes = [el("h3", "", "Save this chat?"), el("p", "hint", "Saving works only if every member agrees. Otherwise nothing is saved.")];
  const ul = el("ul", "list"); client.roster.forEach((m) => { const li = el("li", "", m.id); const st = s.declined === m.id ? "Declined" : s.approvals.has(m.id) ? "Approved" : "Waiting"; const t = el("span", "tag", st); t.style.color = st === "Approved" ? "var(--gr)" : st === "Declined" ? "var(--rd2)" : "var(--am)"; li.append(t); ul.append(li); }); nodes.push(ul);
  if (s.mismatch) nodes.push(el("p", "err", "Your copy of the chat differs from the proposer's, so you declined automatically."));
  if (!s.approvals.has(client.me) && !s.declined) { const a = el("button", "primary", "Approve saving"), d = el("button", "danger", "Decline"); a.onclick = () => client.answerSave(true); d.onclick = () => client.answerSave(false); nodes.push(a, d); }
  if (s.ready) { const pw = el("input"); pw.type = "password"; pw.placeholder = "Passphrase to encrypt the file"; pw.setAttribute("aria-label", "Passphrase"); const b = el("button", "primary", "Save encrypted copy"); b.onclick = async () => { if (!pw.value) return; const bytes = await client.exportSave(pw.value); const a = el("a"); a.href = URL.createObjectURL(new Blob([bytes])); a.download = "duolink-chat.dlsv"; a.click(); URL.revokeObjectURL(a.href); $("modal").classList.add("hidden"); }; nodes.push(pw, b); }
  if (s.declined) nodes.push(el("p", "err", s.declined + " declined. The chat will not be saved."));
  nodes.push(el("p", "hint", "Screenshots and photos of the screen cannot be controlled by any app."));
  modal(...nodes);
}

// ---------- engine events ----------
function bind(c) {
  c.on("phase", (p) => { if (p === "lobby" || p === "waiting") { show("lobby"); renderLobby(); } else if (p === "verify") { show("verify"); renderVerify(); } else if (p === "alert") { show("alert"); } else if (p === "chat") { show("chat"); renderHeader(); renderMsgs(); renderPresence(); renderNotice(); } });
  c.on("roster", () => { if (c.phase === "lobby" || c.phase === "waiting") renderLobby(); });
  c.on("join-request", renderRequests);
  c.on("proof", renderVerify);
  c.on("proofs-ok", () => { $("btnMatch").disabled = false; $("verTitle").textContent = "Connection secure"; $("verText").textContent = "Key proofs passed. Now compare the fingerprint."; });
  c.on("alert", (a) => { $("alertText").textContent = a.member ? "The keys for this chat were changed on the way (" + a.member + "'s key proof failed). Someone may be listening in." : "You said the fingerprints do not match. Someone may be listening in."; $("aMine").textContent = a.mine || "-"; $("aTheirs").textContent = a.theirs || "-"; });
  c.on("tick", (ms) => { $("burn").textContent = "burns in " + fmt(ms); });
  c.on("presence", renderPresence); c.on("transport", () => { renderNotice(); renderPresence(); }); c.on("policy", renderNotice);
  c.on("message", () => { renderMsgs(); });
  c.on("net", () => { if (!$("netPanel").classList.contains("hidden")) renderNet(); });
  c.on("save", () => { if (!$("modal").classList.contains("hidden") || c.save?.by !== c.me) renderSave(); });
  c.on("sms-error", (e) => { $("notice").classList.remove("hidden"); $("notice").textContent = "SMS problem: " + (e?.reason || "unknown"); });
  c.on("error", (e) => { (c.phase === "idle" ? $("startErr") : $("lobbyErr")).textContent = e.msg || e.code; if (c.phase === "idle") { c.wipe(); show("start"); } });
  c.on("wiped", (reason) => { $("modal").classList.add("hidden"); $("endText").textContent = reason; $("msgs").replaceChildren(); $("netLog").replaceChildren(); show("ended"); });
}
function renderNet() {
  const box = $("netLog"); box.replaceChildren();
  client.netLog.slice(-30).reverse().forEach((n) => { const d = el("div", "l"); d.append(el("div", "", (n.dir === "in" ? "IN  " : "OUT ") + n.via + (n.parts > 1 ? " (" + n.parts + " SMS parts)" : "") + " " + (n.to ? "to " + n.to : "from " + n.from) + " · " + n.bytes + " bytes"), el("div", "", n.b64)); box.append(d); });
}
$("btnAgain").onclick = () => location.reload();
window.addEventListener("pagehide", () => client?.wipe("Tab closed"));
show("start");
