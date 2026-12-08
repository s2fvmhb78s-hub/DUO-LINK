// =====================================================================
// DuoLink crypto core (Web Crypto API, no external libraries)
// MODULE 1: ECDH P-256 key exchange
// MODULE 2: HKDF key derivation
// MODULE 3: Forward secrecy (symmetric key ratchet, inspired by Signal)
// MODULE 4: AES-256-GCM with header authentication
// MODULE 5: Padding, replay protection, out-of-order support, fingerprint
// =====================================================================
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder(), dec = new TextDecoder();
const VERSION = 1, TYPE_MSG = 1;
const PAD_BLOCK = 32;      // messages are padded to multiples of 32 bytes
const MAX_SKIP = 20;       // how many lost/out-of-order messages we tolerate

// ---------- MODULE 1: key pair per session (ephemeral) ----------
export async function generateKeyPair() {
  return subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
}
export async function exportPublic(kp) {
  return new Uint8Array(await subtle.exportKey("raw", kp.publicKey)); // 65 bytes
}

// ---------- MODULE 2: HKDF helper ----------
async function hkdf(keyBytes, info, length = 32) {
  const k = await subtle.importKey("raw", keyBytes, "HKDF", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode(info) }, k, length * 8);
  return new Uint8Array(bits);
}

const cmp = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };

// ---------- MODULE 5: fingerprint (compare out loud or by QR) ----------
export async function fingerprint(pubA, pubB) {
  const [lo, hi] = cmp(pubA, pubB) < 0 ? [pubA, pubB] : [pubB, pubA];
  const all = new Uint8Array(lo.length + hi.length); all.set(lo); all.set(hi, lo.length);
  const h = new Uint8Array(await subtle.digest("SHA-256", all));
  const hex = [...h.slice(0, 4)].map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return hex.slice(0, 4) + "-" + hex.slice(4, 8);
}

// ---------- Session: holds the ratchet state (RAM only) ----------
export class Session {
  static async create(myKeyPair, peerPublicRaw) {
    const peerPub = await subtle.importKey("raw", peerPublicRaw, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: peerPub }, myKeyPair.privateKey, 256));
    const myPub = await exportPublic(myKeyPair);
    const root = await hkdf(shared, "duolink-root-v1");
    shared.fill(0);
    // both sides agree who is "low" by comparing public keys, so no extra messages needed
    const iAmLow = cmp(myPub, peerPublicRaw) < 0;
    const s = new Session();
    s.sendChain = await hkdf(root, iAmLow ? "chain-low-to-high" : "chain-high-to-low");
    s.recvChain = await hkdf(root, iAmLow ? "chain-high-to-low" : "chain-low-to-high");
    root.fill(0);
    s.sendCounter = 0; s.recvCounter = 0; s.skipped = new Map(); s.alive = true;
    s.fingerprint = await fingerprint(myPub, peerPublicRaw);
    return s;
  }

  // ---------- MODULE 3: ratchet step. One-way: old key cannot be recovered ----------
  async _step(chain) {
    const messageKeyBytes = await hkdf(chain, "message-key");
    const nextChain = await hkdf(chain, "next-chain");
    chain.fill(0);                                  // destroy the old chain key
    return { messageKeyBytes, nextChain };
  }
  async _aes(bytes) {
    const k = await subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    bytes.fill(0);                                  // wipe raw key bytes right away
    return k;
  }

  // ---------- MODULE 5: padding hides the real message length ----------
  _pad(text) {
    const msg = enc.encode(text);
    const total = Math.ceil((msg.length + 2) / PAD_BLOCK) * PAD_BLOCK;
    const out = new Uint8Array(total);
    out[0] = msg.length >> 8; out[1] = msg.length & 255; out.set(msg, 2);
    return out;
  }
  _unpad(bytes) { const n = (bytes[0] << 8) | bytes[1]; return dec.decode(bytes.slice(2, 2 + n)); }

  // ---------- MODULE 4: encrypt. Packet = version|type|counter(4)|nonce(12)|ciphertext+tag ----------
  async encrypt(text) {
    if (!this.alive) throw new Error("session wiped");
    const { messageKeyBytes, nextChain } = await this._step(this.sendChain);
    this.sendChain = nextChain;
    const key = await this._aes(messageKeyBytes);
    const header = new Uint8Array(6);
    header[0] = VERSION; header[1] = TYPE_MSG;
    new DataView(header.buffer).setUint32(2, this.sendCounter++);
    const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: header }, key, this._pad(text)));
    const packet = new Uint8Array(6 + 12 + ct.length);
    packet.set(header); packet.set(nonce, 6); packet.set(ct, 18);
    return packet;
  }

  // ---------- decrypt with replay protection and out-of-order support ----------
  async decrypt(packet) {
    if (!this.alive) throw new Error("session wiped");
    if (packet.length < 18 + 16 || packet[0] !== VERSION) throw new Error("bad packet");
    const header = packet.slice(0, 6);
    const counter = new DataView(header.buffer).getUint32(2);
    const nonce = packet.slice(6, 18), ct = packet.slice(18);
    let key;
    if (counter < this.recvCounter) {
      key = this.skipped.get(counter);                       // late message?
      if (!key) throw new Error("replay or too old: rejected");
    } else {
      if (counter - this.recvCounter > MAX_SKIP) throw new Error("too many skipped messages");
      // advance the ratchet, remembering keys of messages we have not seen yet
      let chain = this.recvChain.slice(), c = this.recvCounter, tmpSkipped = [];   // work on a copy: a bad packet must not damage our state
      while (c < counter) {
        const s = await this._step(chain); chain = s.nextChain;
        tmpSkipped.push([c, await this._aes(s.messageKeyBytes)]); c++;
      }
      const s = await this._step(chain);
      key = await this._aes(s.messageKeyBytes);
      this._pending = { next: s.nextChain, counter: counter + 1, tmpSkipped };
    }
    let plain;
    try {
      plain = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: header }, key, ct));
    } catch { this._pending = null; throw new Error("tampered or wrong key: rejected"); }
    if (counter < this.recvCounter) { this.skipped.delete(counter); }       // one-time use
    else {
      this.recvChain.fill(0); this.recvChain = this._pending.next; this.recvCounter = this._pending.counter;
      for (const [c, k] of this._pending.tmpSkipped) this.skipped.set(c, k);
      this._pending = null;
    }
    return this._unpad(plain);
  }

  // ---------- RAM wipe at session end ----------
  wipe() {
    this.sendChain?.fill(0); this.recvChain?.fill(0);
    this.sendChain = this.recvChain = null; this.skipped.clear(); this.alive = false;
  }
}

// =====================================================================
// MODULE 6: KEY MANIPULATION DETECTION (man-in-the-middle alarm)
// Layer 1: automatic proof tied to the session code (attacker without the code cannot forge it)
// Layer 2: fingerprint compare over another channel (catches even an attacker who knows the code)
// Layer 3: key pinning, alarm if the peer's key CHANGES during the chat
// =====================================================================
const B32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // no 0/O/1/I to avoid confusion
export function generateCode() {                  // 12 chars ~ 60 bits, shown as XXXX-XXXX-XXXX
  const r = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const s = [...r].map(b => B32[b % 32]).join("");
  return s.slice(0, 4) + "-" + s.slice(4, 8) + "-" + s.slice(8, 12);
}
async function proofTag(code, myPub, peerPub) {
  const [lo, hi] = cmp(myPub, peerPub) < 0 ? [myPub, peerPub] : [peerPub, myPub];
  const data = new Uint8Array(lo.length + hi.length); data.set(lo); data.set(hi, lo.length);
  const ck = await hkdf(enc.encode(code.replace(/-/g, "").toUpperCase()), "duolink-code-v1");
  const k = await subtle.importKey("raw", ck, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", k, data)).slice(0, 16);
}
// send this to the peer together with your public key
export const makeProof = (code, myPub, peerPub) => proofTag(code, myPub, peerPub);
// returns true only if the peer saw the SAME two keys and knows the same code
export async function checkProof(code, myPub, peerPub, receivedTag) {
  const mine = await proofTag(code, myPub, peerPub);
  let diff = mine.length ^ receivedTag.length;                    // constant-time compare
  for (let i = 0; i < mine.length; i++) diff |= mine[i] ^ (receivedTag[i] ?? 0);
  return diff === 0;
}
// Layer 3: remember the first key we saw for each contact
export class KeyPin {
  constructor() { this.pins = new Map(); }
  check(id, pub) {
    const hex = [...pub].map(b => b.toString(16).padStart(2, "0")).join("");
    if (!this.pins.has(id)) { this.pins.set(id, hex); return "NEW"; }
    return this.pins.get(id) === hex ? "SAME" : "CHANGED";        // CHANGED = show red alarm
  }
}
