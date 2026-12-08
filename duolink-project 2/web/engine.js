// =====================================================================
// DuoLink client engine (no DOM, so it runs in the browser AND in Node tests)
// MODULE E1: SMS tower simulator (153-char parts, delay, loss, reassembly)
// MODULE E2: session flow (create/join, approval, start, key proofs, fingerprint)
// MODULE E3: messaging (outbox, ACK, retry, automatic INTERNET/SMS switching)
// MODULE E4: presence, burn timer, wipe
// MODULE E5: consent-based save (all members must approve)
// =====================================================================
import { generateKeyPair, exportPublic, generateCode } from "../src/core/duolink-crypto.mjs";
import { Group, MAX_MEMBERS } from "../src/core/duolink-group.mjs";
import { chooseTransport, presenceSummary } from "../src/core/duolink-transport.mjs";

const enc = new TextEncoder(), dec = new TextDecoder();
export const b64 = (u) => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (u) => [...u].map((b) => b.toString(16).padStart(2, "0")).join("");
const uid = () => hex(crypto.getRandomValues(new Uint8Array(4)));
const sha256hex = async (str) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(str))));
export const SMS_PART = 153;
// compact wire format so short messages fit in as few SMS parts as possible
const pack = (b) => JSON.stringify({ k: b.k, i: b.id, t: b.text, s: b.sos ? 1 : undefined, h: b.hash });
const unpack = (s) => { const o = JSON.parse(s); return { k: o.k, id: o.i, text: o.t, sos: !!o.s, hash: o.h }; };

// ---------- MODULE E1: SMS tower simulator ----------
// A browser cannot send real SMS, so BroadcastChannel plays the "mobile tower" between tabs.
export class Tower {
  constructor({ user, room, loss = 0.12, minDelay = 250, maxDelay = 900, name = "duolink-tower" }) {
    Object.assign(this, { user, room, loss, minDelay, maxDelay, parts: new Map(), onMessage: null, onHello: null, stats: { sent: 0, lost: 0 } });
    this.bc = new BroadcastChannel(name);
    this.bc.onmessage = (e) => this._rx(e.data);
  }
  // split a packet into SMS-sized parts and "transmit" each one (may be delayed or lost)
  sendPacket(to, bytes) {
    const text = b64(bytes), id = uid(), n = Math.ceil(text.length / SMS_PART);
    for (let i = 0; i < n; i++) {
      const msg = { kind: "sms", room: this.room, from: this.user, to, id, i, n, body: text.slice(i * SMS_PART, (i + 1) * SMS_PART) };
      this.stats.sent++;
      const delay = this.minDelay + Math.random() * (this.maxDelay - this.minDelay);
      setTimeout(() => { if (this.closed) return; if (Math.random() < this.loss) this.stats.lost++; else this.bc.postMessage(msg); }, delay);
    }
    return n;
  }
  hello(via) { if (!this.closed) this.bc.postMessage({ kind: "hello", room: this.room, from: this.user, via }); }
  _rx(m) {
    if (m.room !== this.room) return;
    if (m.kind === "hello" && m.from !== this.user) return this.onHello?.(m.from, m.via);
    if (m.kind !== "sms" || m.to !== this.user) return;
    const k = m.from + "|" + m.id, e = this.parts.get(k) || { got: new Map(), n: m.n };
    e.got.set(m.i, m.body); this.parts.set(k, e);
    if (e.got.size === e.n) { this.parts.delete(k); const full = [...Array(e.n).keys()].map((i) => e.got.get(i)).join(""); this.onMessage?.(m.from, unb64(full), e.n); }
  }
  close() { this.closed = true; this.bc.close(); }
}

// ---------- the client ----------
export class DuoLinkClient {
  constructor({ username, phone = null, towerFactory = null, url, burnMs = 15 * 60 * 1000, helloMs = 2000, retryNetMs = 4000, retrySmsMs = 5000, maxTries = 6, smsLoss = 0.12, smsMin = 250, smsMax = 900, towerName }) {
    Object.assign(this, { me: username, phone, towerFactory, url, burnMs, helloMs, retryNetMs, retrySmsMs, maxTries, smsLoss, smsMin, smsMax, towerName });
    this.phase = "idle"; this.roster = []; this.messages = []; this.outbox = []; this.netLog = [];
    this.manual = "AUTO"; this.forcedOffline = false; this.wsOpen = false; this.seen = new Set();
    this.lastSeen = new Map(); this.proofOk = new Map(); this.pendingProofs = []; this.theirFp = new Map();
    this.requests = []; this.netGone = new Set(); this.save = null; this.handlers = {}; this.keyNo = 0;
  }
  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); return this; }
  _emit(ev, d) { (this.handlers[ev] || []).forEach((f) => { try { f(d); } catch (e) { console.error(e); } }); }
  _phase(p) { this.phase = p; this._emit("phase", p); }
  get internetUp() { return this.wsOpen && !this.forcedOffline; }
  get peers() { return this.roster.filter((m) => m.id !== this.me).map((m) => m.id); }
  get fingerprint() { return this.group?.fingerprint; }

  // ---------- connection ----------
  connect() {
    return new Promise((res, rej) => {
      const ws = (this.ws = new WebSocket(this.url));
      ws.onopen = () => { this.wsOpen = true; this._emit("transport"); res(); };
      ws.onerror = () => { if (!this.wsOpen) rej(new Error("cannot reach relay")); };
      ws.onclose = () => { if (this.ws === ws) { this.wsOpen = false; this._emit("transport"); } };
      ws.onmessage = (e) => this._onServer(JSON.parse(e.data));
    });
  }
  _send(o) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(o)); return true; } return false; }

  // ---------- MODULE E2: session flow ----------
  async create(cap = 2) {
    this.code = generateCode(); this.kp = await generateKeyPair(); this.isHost = true;
    this._send({ t: "create", code: this.code, user: this.me, phone: this.phone, pub: b64(await exportPublic(this.kp)), cap });
    return this.code;
  }
  async join(code) {
    this.code = code.trim().toUpperCase(); this.kp = await generateKeyPair(); this.isHost = false;
    this._send({ t: "join", code: this.code, user: this.me, phone: this.phone, pub: b64(await exportPublic(this.kp)) });
  }
  approve(user) { this.requests = this.requests.filter((u) => u !== user); this._send({ t: "approve", user }); }
  deny(user) { this.requests = this.requests.filter((u) => u !== user); this._send({ t: "deny", user }); }
  start() { this._send({ t: "start" }); }
  setAttack(on) { this._send({ t: "attack", on }); }
  _setRoster(m) { this.roster = m.members.map((x) => ({ id: x.id, pub: unb64(x.pub), phone: x.phone })); this.host = m.host; this.cap = m.cap; this._emit("roster", this.roster); }

  async _onServer(m) {
    switch (m.t) {
      case "created": this.token = m.token; this._phase("lobby"); break;
      case "waiting": this._phase("waiting"); break;
      case "admitted": this.token = m.token; this._phase("lobby"); break;
      case "join-request": this.requests.push(m.user); this._emit("join-request", m.user); break;
      case "roster": this._setRoster(m); break;
      case "started": this._setRoster(m); await this._startVerify(); break;
      case "msg": await this._onPacket(m.from, unb64(m.data), "INTERNET"); break;
      case "proof": await this._onProof(m.from, m.data, m.fp); break;
      case "hello": this.lastSeen.set(m.from, { via: m.via, t: Date.now() }); this._emit("presence"); break;
      case "resumed": this.netGone = new Set(m.gone || []); this._emit("transport"); this.flush(); break;
      case "gone": this.netGone.add(m.user); this._emit("presence"); break;
      case "back": this.netGone.delete(m.user); this._emit("presence"); break;
      case "denied": this._phase("ended"); this._emit("error", { code: "denied", msg: "The host did not accept you" }); break;
      case "ended": if (!this.ending) this.wipe("The session was ended by a member"); break;   // while WE are ending, wait for our SMS to leave first
      case "error": this._emit("error", m); break;
    }
  }

  async _startVerify() {
    const members = this.roster.filter((m) => m.id !== this.me);
    this.group = await Group.create({ myId: this.me, myKeyPair: this.kp, members, code: this.code });
    this._phase("verify");
    for (const id of this.peers) {                                  // send my key proof to each member
      const tag = await this.group.proofFor(id);
      this._send({ t: "proof", to: id, data: b64(tag), fp: this.group.fingerprint });
    }
    for (const p of this.pendingProofs.splice(0)) await this._onProof(p.from, p.data, p.fp);
  }
  async _onProof(from, data, fp) {
    if (!this.group) return this.pendingProofs.push({ from, data, fp });
    const ok = await this.group.checkProofFrom(from, unb64(data));
    this.proofOk.set(from, ok); this.theirFp.set(from, fp); this._emit("proof", { from, ok });
    if (!ok) return this._alert(from, "key proof failed");
    if (this.peers.every((id) => this.proofOk.get(id) === true) && this.phase === "verify") this._emit("proofs-ok");
  }
  _alert(member, reason) { if (this.phase === "alert") return; this.alertInfo = { member, reason, mine: this.group?.fingerprint, theirs: this.theirFp.get(member) }; this._phase("alert"); this._emit("alert", this.alertInfo); }
  // after the users compare the fingerprint out loud: match = true or false
  confirmFingerprint(match) {
    if (!match) return this._alert(null, "fingerprints do not match");
    if (!this.peers.every((id) => this.proofOk.get(id) === true)) return;
    this._phase("chat"); this.sessionEnd = Date.now() + this.burnMs; this._startTimers();
  }

  // ---------- MODULE E4: timers, presence, wipe ----------
  _startTimers() {
    const phones = new Map(this.roster.filter((m) => m.phone).map((m) => [m.id, m.phone]));
    this.tower = this.towerFactory ? this.towerFactory({ me: this.me, room: this.code, phones }) : new Tower({ user: this.me, room: this.code, loss: this.smsLoss, minDelay: this.smsMin, maxDelay: this.smsMax, name: this.towerName });
    this.tower.onMessage = (from, bytes, n) => this._onPacket(from, bytes, "SMS", n);
    this.tower.onHello = (from, via) => { this.lastSeen.set(from, { via, t: Date.now() }); this._emit("presence"); };
    this.tower.onError = (e) => this._emit("sms-error", e);
    this._tickId = setInterval(() => this._tick(), 1000);
    this._helloId = setInterval(() => this._hello(), this.helloMs);
    this._hello(); this.flush();
  }
  get myVia() { const p = this.policy(); return p.mode === "INTERNET" ? "INTERNET" : p.mode === "SMS" ? "SMS" : "OFFLINE"; }
  policy() { return chooseTransport({ internetUp: this.internetUp, manual: this.manual, groupSize: this.roster.length }); }
  _hello() { if (this.phase !== "chat") return; const via = this.myVia; if (this.internetUp) this._send({ t: "hello", via }); this.tower?.hello(via); this._emit("presence"); }
  presence() {
    const now = Date.now();
    const list = [{ id: this.me, via: this.myVia }, ...this.peers.map((id) => {
      const s = this.lastSeen.get(id), ttl = s?.via === "SMS" ? (this.tower?.smsPresenceTtl ?? 7000) : 7000;
      if (s && now - s.t < ttl && !(s.via === "INTERNET" && this.netGone.has(id))) return { id, via: s.via };   // the relay said he left the internet
      if (this.tower?.assumeSmsWhenGone && this.netGone.has(id) && this.roster.length <= 4 && this.tower.canReach?.(id)) return { id, via: "SMS" };   // real SMS sends no hello (it costs money)
      return { id, via: "OFFLINE" }; })];
    return { list, counts: presenceSummary(list, this.roster.length) };
  }
  async _tick() {
    if (this.phase !== "chat") return;
    const left = this.sessionEnd - Date.now(); this._emit("tick", Math.max(0, left));
    if (left <= 0) return this.wipe("The burn timer ran out");
    if (!this.forcedOffline && !this.wsOpen && this.token && !this._reconnecting) {   // try to get the internet back
      this._reconnecting = true;
      try { await this.connect(); this._send({ t: "resume", code: this.code, user: this.me, token: this.token }); } catch {} finally { this._reconnecting = false; }
    }
    this.flush(); this._emit("presence");
  }
  setManual(mode) { this.manual = mode; this._emit("transport"); this.flush(); }
  setForcedOffline(flag) {                                           // demo: simulate "internet switched off"
    this.forcedOffline = flag;
    if (flag) { const w = this.ws; this.ws = null; this.wsOpen = false; w?.close(); } 
    this._emit("transport"); if (!flag) this._tick(); else this._hello();
  }
  wipe(reason = "Session ended") {
    if (this.phase === "ended") return;
    clearInterval(this._tickId); clearInterval(this._helloId);
    this.group?.wipe(); this.tower?.close();
    this.messages.length = 0; this.outbox.length = 0; this.netLog.length = 0; this.seen.clear(); this.save = null; this.keyNo = 0;
    const w = this.ws; this.ws = null; this.wsOpen = false; this.token = null; try { w?.close(); } catch {}
    this._phase("ended"); this._emit("wiped", reason);
  }
  // End for everyone. Members whose internet is off are told by an encrypted SMS "end" message too.
  async end() {
    this.ending = true;
    if (this.phase === "chat" && this.group?.alive) {
      const pres = new Map(this.presence().list.map((p) => [p.id, p.via]));
      const useSms = this.tower && this.roster.length <= 4;
      let sentSms = false;
      for (const id of this.peers) {
        try {
          if (this.internetUp) this._route({ mode: "INTERNET" }, id, await this.group.encryptFor(id, pack({ k: "end" })), null);
          if (useSms && (!this.internetUp || pres.get(id) !== "INTERNET")) { this._route({ mode: "SMS" }, id, await this.group.encryptFor(id, pack({ k: "end" })), null); sentSms = true; }
        } catch {}
      }
      this._send({ t: "end" });
      if (sentSms) await new Promise((r) => setTimeout(r, this.smsMax + 250));   // let the SMS leave before we close the tower
    } else this._send({ t: "end" });
    this.wipe("You ended the session");
  }

  // ---------- MODULE E3: messaging ----------
  _record(body, hidden = false) {
    const rec = { id: body.id, from: this.me, body, mine: true, hidden, text: body.text, sos: !!body.sos, ts: Date.now(), status: "queued", acks: new Set(), tries: 0, lastSent: 0 };
    this.outbox.push(rec); if (!hidden) this.messages.push(rec); return rec;
  }
  sendText(text, { sos = false } = {}) {
    if (this.phase !== "chat") throw new Error("chat is blocked");
    text = String(text).trim(); if (!text) return null;
    const rec = this._record({ k: "m", id: uid(), text, sos }); this._emit("message", rec); this.flush(); return rec;
  }
  _sendCtl(kind, extra) { const rec = this._record({ k: kind, id: uid(), ...extra }, true); this.flush(); return rec; }
  // when I am online but a member has left the internet, reach that member by SMS (chats of 4 or fewer)
  _modeFor(id, mode) { return mode === "INTERNET" && this.roster.length <= 4 && this.tower && this.netGone.has(id) && (this.tower.canReach?.(id) ?? true) ? "SMS" : mode; }
  _route(policy, id, pkt, rec) {
    policy = { ...policy, mode: this._modeFor(id, policy.mode) };
    const entry = { t: Date.now(), via: policy.mode, to: id, bytes: pkt.length, b64: b64(pkt), parts: 1 };
    if (policy.mode === "INTERNET") this._send({ t: "msg", to: id, data: entry.b64 });
    else entry.parts = this.tower.sendPacket(id, pkt);
    this.netLog.push(entry); if (this.netLog.length > 60) this.netLog.shift(); this._emit("net", entry);
    if (rec && !rec.xray) rec.xray = this._xray(pkt, policy.mode, "out");
    this.keyNo++;
  }
  _xray(pkt, via, dir) { return { counter: new DataView(pkt.buffer, pkt.byteOffset + 2, 4).getUint32(0), size: pkt.length, b64: b64(pkt), via, dir, nonce: hex(pkt.subarray(6, 18)) }; }
  async flush() {
    if (this.phase !== "chat" || !this.group?.alive) return;
    if (this._flushing) { this._again = true; return; }                // run once more when the current pass ends
    this._flushing = true;
    try {
      const policy = this.policy(); this._emit("policy", policy);
      if (policy.mode === "QUEUE") return;
      const now = Date.now(), wait = policy.mode === "SMS" ? this.retrySmsMs : this.retryNetMs;
      for (const rec of this.outbox) {
        if (rec.status === "delivered" || rec.status === "failed") continue;
        if (rec.status === "sent" && now - rec.lastSent < wait) continue;
        if (rec.tries >= this.maxTries) { rec.status = "failed"; this._emit("message", rec); continue; }
        for (const id of this.peers.filter((p) => !rec.acks.has(p))) {
          const pkt = await this.group.encryptFor(id, pack(rec.body));
          this._route(policy, id, pkt, rec);
        }
        rec.tries++; rec.lastSent = now; if (rec.status === "queued") rec.status = "sent"; this._emit("message", rec);
      }
    } finally { this._flushing = false; if (this._again) { this._again = false; this.flush(); } }
  }
  async _onPacket(from, bytes, via, parts = 1) {
    if (!this.group?.alive || this.phase === "ended") return;
    let body;
    try { body = unpack(await this.group.decryptFrom(from, bytes)); } catch (e) { return this._emit("rejected", { from, reason: e.message }); }
    this.netLog.push({ t: Date.now(), via, from, bytes: bytes.length, b64: b64(bytes), parts, dir: "in" }); this._emit("net", { dir: "in", from });
    if (body.k === "a") {                                           // acknowledgement
      const rec = this.outbox.find((r) => r.id === body.id); if (!rec) return;
      rec.acks.add(from);
      if (this.peers.every((p) => rec.acks.has(p))) { rec.status = "delivered"; if (!rec.hidden) this._emit("message", rec); }
      return;
    }
    if (body.k === "end") return this.wipe("The session was ended by a member");
    this._ackTo(from, body.id, via);
    if (this.seen.has(body.id)) return; this.seen.add(body.id);   // a retry we already handled
    if (body.k === "m") {
      const rec = { id: body.id, from, text: body.text, sos: !!body.sos, mine: false, ts: Date.now(), via, xray: this._xray(bytes, via, "in") };
      this.messages.push(rec); this._emit("message", rec);
    } else if (body.k === "save-req") await this._onSaveReq(from, body);
    else if (body.k === "save-ok") this._onSaveAnswer(from, body, true);
    else if (body.k === "save-no") this._onSaveAnswer(from, body, false);
  }
  // an ACK goes back the same way the message came (an SMS gets an SMS ACK), so a sender who is offline still hears back
  async _ackTo(id, mid, via) {
    if (!this.group?.alive) return;
    const policy = via === "SMS" && this.tower ? { mode: "SMS" } : this.policy(); if (policy.mode === "QUEUE") return;
    try { this._route(policy, id, await this.group.encryptFor(id, pack({ k: "a", id: mid })), null); } catch {}
  }

  // ---------- MODULE E5: consent-based save ----------
  async transcriptHash() {
    const t = [...this.messages].sort((a, b) => (a.id < b.id ? -1 : 1)).map((m) => [m.id, m.from, m.text]);
    return sha256hex(JSON.stringify(t));
  }
  async proposeSave() {
    const hash = await this.transcriptHash();
    this.save = { hash, by: this.me, approvals: new Set([this.me]), declined: null, ready: false };
    this._sendCtl("save-req", { hash }); this._emit("save", this.save);
  }
  async _onSaveReq(from, body) {
    const mine = await this.transcriptHash();
    this.save = { hash: body.hash, by: from, approvals: new Set([from]), declined: null, ready: false, mismatch: mine !== body.hash, mine };
    this._emit("save", this.save);
    if (this.save.mismatch) this.answerSave(false);               // our copies differ, so refuse automatically
  }
  answerSave(ok) {
    if (!this.save) return;
    if (!ok) { this.save.declined = this.me; this._sendCtl("save-no", { hash: this.save.hash }); }
    else { this.save.approvals.add(this.me); this._sendCtl("save-ok", { hash: this.save.hash }); this._checkSave(); }
    this._emit("save", this.save);
  }
  _onSaveAnswer(from, body, ok) {
    if (!this.save || body.hash !== this.save.hash) return;
    if (ok) this.save.approvals.add(from); else this.save.declined = from;
    this._checkSave(); this._emit("save", this.save);
  }
  _checkSave() { const s = this.save; if (s && !s.declined && this.roster.every((m) => s.approvals.has(m.id))) s.ready = true; }
  // encrypts the transcript with a passphrase; only works when EVERY member approved
  async exportSave(passphrase) {
    if (!this.save?.ready) throw new Error("not everyone approved, saving is blocked");
    const data = JSON.stringify({ code: this.code, hash: this.save.hash, messages: [...this.messages].sort((a, b) => (a.id < b.id ? -1 : 1)).map((m) => ({ id: m.id, from: m.from, text: m.text })) });
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveSaveKey(passphrase, salt);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(data)));
    const out = new Uint8Array(5 + 16 + 12 + ct.length); out.set(enc.encode("DLSV1")); out.set(salt, 5); out.set(iv, 21); out.set(ct, 33); return out;
  }
}
async function deriveSaveKey(pass, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 200000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function decryptSave(bytes, passphrase) {
  if (dec.decode(bytes.subarray(0, 5)) !== "DLSV1") throw new Error("not a DuoLink save file");
  const key = await deriveSaveKey(passphrase, bytes.subarray(5, 21));
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(21, 33) }, key, bytes.subarray(33))));
}
export { MAX_MEMBERS };
