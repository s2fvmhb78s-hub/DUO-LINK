// =====================================================================
// DuoLink blind relay + static file server (no external packages)
// MODULE R1: minimal WebSocket server (RFC 6455, text frames)
// MODULE R2: rooms: create / join with host approval / start (locks) / relay
// The relay forwards ciphertext and PUBLIC keys only. It never sees a secret key.
// All state lives in RAM and is deleted when the session ends.
// =====================================================================
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CODE_RE = /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const NAME_RE = /^[A-Za-z0-9_-]{2,16}$/;
const PHONE_RE = /^\+?[0-9]{6,15}$/;
const MAX_ROOMS = 500;
const CODE_TTL = 5 * 60 * 1000;      // a session code works for 5 minutes (until the host starts)
const QUEUE_TTL = 2 * 60 * 1000;     // undelivered ciphertext is kept at most 2 minutes, in RAM
const MAX_PAYLOAD = 1 << 20;

// ---------- MODULE R1: WebSocket framing ----------
function wsSend(sock, obj) {
  if (!sock || sock.destroyed) return;
  const data = Buffer.from(JSON.stringify(obj));
  let head;
  if (data.length < 126) head = Buffer.from([0x81, data.length]);
  else if (data.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(data.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(data.length), 2); }
  sock.write(Buffer.concat([head, data]));
}
function wsParse(sock, onText, onClose) {
  let buf = Buffer.alloc(0);
  sock.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > MAX_PAYLOAD || !masked) { sock.destroy(); return; }   // clients must mask
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < len; i++) payload[i] ^= mask[i % 4];
      buf = buf.subarray(off + 4 + len);
      if (!fin || op === 0) { sock.destroy(); return; }               // fragmented frames not supported
      if (op === 8) { sock.end(Buffer.from([0x88, 0])); onClose(); return; }
      if (op === 9) sock.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
      if (op === 1) onText(payload.toString("utf8"));
    }
  });
  sock.on("close", onClose); sock.on("error", () => {});
}

// ---------- helpers ----------
const b64 = (u) => Buffer.from(u).toString("base64");
function randomPublicKey() {                       // valid P-256 point, used only by the attack simulation
  const jwk = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "jwk" });
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64");
}

export function startRelay({ port = 3000, host = "0.0.0.0", allowAttack = process.env.ALLOW_ATTACK_DEMO !== "0" } = {}) {
  const rooms = new Map();            // code -> room (RAM only)
  const state = { attack: false };    // demo: when true the relay swaps public keys (man-in-the-middle simulation)

  // ---------- static files (only /web and /src/core are public) ----------
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent((req.url || "/").split("?")[0]);
    if (p === "/health") { res.writeHead(200, { "Content-Type": "text/plain" }); return res.end("ok"); }
    if (p === "/") p = "/web/index.html";
    const file = path.normalize(path.join(ROOT, p));
    const okDir = file.startsWith(path.join(ROOT, "web")) || file.startsWith(path.join(ROOT, "src", "core"));
    if (!okDir || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(file).pipe(res);
  });

  // ---------- MODULE R2: rooms ----------
  const view = (room, to) => room.members.size === 0 ? [] : [...room.members].map(([id, m]) => ({
    id, phone: m.phone || null, pub: (state.attack && id !== to) ? (room.fake.get(to + ">" + id) ?? (room.fake.set(to + ">" + id, randomPublicKey()), room.fake.get(to + ">" + id))) : m.pub }));
  const sendTo = (room, id, obj) => wsSend(room.members.get(id)?.sock, obj);
  const broadcast = (room, fn) => { for (const id of room.members.keys()) { const o = fn(id); if (o) sendTo(room, id, o); } };
  const rosterMsg = (room, id, t = "roster") => ({ t, host: room.host, cap: room.cap, locked: room.locked, members: view(room, id) });

  server.on("upgrade", (req, sock) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) return sock.destroy();
    sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
      crypto.createHash("sha1").update(key + GUID).digest("base64") + "\r\n\r\n");
    let me = null;                                  // { room, id } once the socket has created or joined
    const err = (code, msg) => wsSend(sock, { t: "error", code, msg });
    wsParse(sock, (txt) => {
      let m; try { m = JSON.parse(txt); } catch { return; }
      const room = me ? rooms.get(me.code) : null;
      switch (m.t) {
        case "create": {
          if (!CODE_RE.test(m.code || "") || rooms.has(m.code)) return err("bad-code", "Invalid or used code");
          if (!NAME_RE.test(m.user || "")) return err("bad-name", "Username: 2 to 16 letters, numbers, - or _");
          if (m.phone && !PHONE_RE.test(m.phone)) return err("bad-phone", "Phone number looks wrong");
          if (rooms.size >= MAX_ROOMS) return err("busy", "Server is busy, try later");
          const cap = Math.min(10, Math.max(2, parseInt(m.cap) || 2));
          const token = crypto.randomBytes(16).toString("hex");
          const r = { code: m.code, cap, host: m.user, locked: false, created: Date.now(), members: new Map(), pending: new Map(), queue: new Map(), fake: new Map() };
          r.members.set(m.user, { sock, pub: m.pub, token, phone: m.phone || null }); rooms.set(m.code, r); me = { code: m.code, id: m.user };
          wsSend(sock, { t: "created", token, code: m.code }); wsSend(sock, rosterMsg(r, m.user)); break; }
        case "join": {
          const r = rooms.get(m.code);
          if (!r) return err("no-room", "No such session");
          if (r.locked) return err("full", "Room is full or already started");
          if (Date.now() - r.created > CODE_TTL) { rooms.delete(m.code); return err("expired", "Code expired"); }
          if (!NAME_RE.test(m.user || "")) return err("bad-name", "Username: 2 to 16 letters, numbers, - or _");
          if (m.phone && !PHONE_RE.test(m.phone)) return err("bad-phone", "Phone number looks wrong");
          if (r.members.has(m.user) || r.pending.has(m.user)) return err("name-taken", "Name already used");
          if (r.members.size >= r.cap) return err("full", "Room is full");
          me = { code: m.code, id: m.user, pending: true }; r.pending.set(m.user, { sock, pub: m.pub, phone: m.phone || null, meRef: me });
          wsSend(sock, { t: "waiting" }); sendTo(r, r.host, { t: "join-request", user: m.user }); break; }
        case "approve": case "deny": {
          if (!room || me.id !== room.host) return;
          const p = room.pending.get(m.user); if (!p) return;
          room.pending.delete(m.user);
          if (m.t === "deny") return wsSend(p.sock, { t: "denied" });
          if (room.members.size >= room.cap) return wsSend(p.sock, { t: "error", code: "full", msg: "Room is full" });
          const token = crypto.randomBytes(16).toString("hex");
          room.members.set(m.user, { sock: p.sock, pub: p.pub, token, phone: p.phone });
          p.meRef.pending = false; wsSend(p.sock, { t: "admitted", token });
          broadcast(room, (id) => rosterMsg(room, id)); break; }
        case "start": {
          if (!room || me.id !== room.host || room.members.size < 2) return;
          room.locked = true; room.pending.forEach((p) => wsSend(p.sock, { t: "denied" })); room.pending.clear();
          broadcast(room, (id) => rosterMsg(room, id, "started")); break; }
        case "resume": {
          const r = rooms.get(m.code); const mem = r?.members.get(m.user);
          if (!mem || mem.token !== m.token) return err("bad-resume", "Cannot resume");
          mem.sock = sock; me = { code: m.code, id: m.user };
          wsSend(sock, { t: "resumed", gone: [...r.members].filter(([id, x]) => id !== m.user && !x.sock).map(([id]) => id) });
          broadcast(r, (id) => id === m.user ? null : { t: "back", user: m.user });
          const q = r.queue.get(m.user) || []; r.queue.delete(m.user);
          q.filter((x) => Date.now() - x.at < QUEUE_TTL).forEach((x) => wsSend(sock, x.msg)); break; }
        case "msg": case "proof": {
          if (!room || me.pending) return;
          const out = { t: m.t, from: me.id, data: String(m.data), fp: m.fp };
          const target = room.members.get(m.to); if (!target) return;
          if (target.sock && !target.sock.destroyed) wsSend(target.sock, out);
          else { const q = room.queue.get(m.to) || []; if (q.length < 200) q.push({ at: Date.now(), msg: out }); room.queue.set(m.to, q); }
          break; }
        case "hello": if (room && !me.pending) broadcast(room, (id) => id === me.id ? null : { t: "hello", from: me.id, via: m.via }); break;
        case "attack": if (allowAttack) state.attack = !!m.on; break;   // demo switch: off on a public relay unless ALLOW_ATTACK_DEMO=1
        case "end": if (room) { broadcast(room, () => ({ t: "ended" })); rooms.delete(me.code); } break;
      }
    }, () => {
      if (!me) return;
      const r = rooms.get(me.code); if (!r) return;
      if (me.pending) { r.pending.delete(me.id); return; }
      const mem = r.members.get(me.id); if (mem && mem.sock === sock) { mem.sock = null; broadcast(r, (id) => id === me.id ? null : { t: "gone", user: me.id }); }   // keep member for resume (token)
    });
  });

  const gc = setInterval(() => { const now = Date.now();                // RAM cleanup
    for (const [c, r] of rooms) if (!r.locked && now - r.created > CODE_TTL * 6) rooms.delete(c);
    for (const r of rooms.values()) for (const [u, q] of r.queue) { const k = q.filter((x) => now - x.at < QUEUE_TTL); k.length ? r.queue.set(u, k) : r.queue.delete(u); } }, 30000);
  gc.unref();

  return new Promise((resolve) => server.listen(port, host, () => resolve({
    port: server.address().port, rooms, state,
    close: () => { clearInterval(gc); rooms.clear(); server.closeAllConnections?.(); return new Promise((r) => server.close(r)); } })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = parseInt(process.env.PORT) || 3000;
  startRelay({ port }).then((r) => console.log("DuoLink relay running: http://localhost:" + r.port + "  (open it in two browser tabs)"));
}
