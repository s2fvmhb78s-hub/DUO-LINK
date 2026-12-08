// =====================================================================
// DuoLink GROUP module (2 to 10 members)
// Design: every member keeps a separate, verified pairwise Session with every
// other member (full mesh). So every group message gets the SAME protection
// as a 1-to-1 chat: forward secrecy, replay protection, tamper protection.
// 10 members = 45 pairs, 9 sessions per phone.
// =====================================================================
import { Session, exportPublic, makeProof, checkProof } from "./duolink-crypto.mjs";
const subtle = globalThis.crypto.subtle;
export const MAX_MEMBERS = 10, MIN_MEMBERS = 2;
const cmp = (a, b) => { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; };
const hex = (u) => [...u].map(b => b.toString(16).padStart(2, "0")).join("");

// one fingerprint for the WHOLE group: hash of all public keys, sorted.
// If anyone's key was swapped for any member, that member sees a different code.
export async function groupFingerprint(pubs) {
  const sorted = [...pubs].sort(cmp);
  const all = new Uint8Array(sorted.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of sorted) { all.set(p, o); o += p.length; }
  const h = new Uint8Array(await subtle.digest("SHA-256", all));
  const x = hex(h.slice(0, 6)).toUpperCase();
  return x.slice(0, 4) + "-" + x.slice(4, 8) + "-" + x.slice(8, 12);
}

export class Group {
  // members: [{ id: "riya", pub: Uint8Array }, ...] = everyone EXCEPT me.
  static async create({ myId, myKeyPair, members, code }) {
    const total = members.length + 1;
    if (total < MIN_MEMBERS) throw new Error("a group needs at least 2 people");
    if (total > MAX_MEMBERS) throw new Error("group limit is 10 people");
    const myPub = await exportPublic(myKeyPair);
    const seen = new Set([hex(myPub)]); const ids = new Set([myId]);
    for (const m of members) {
      if (ids.has(m.id)) throw new Error("duplicate member name: " + m.id);
      if (seen.has(hex(m.pub))) throw new Error("duplicate key for " + m.id + " (possible impersonation)");
      ids.add(m.id); seen.add(hex(m.pub));
    }
    const g = new Group();
    g.myId = myId; g.myPub = myPub; g.code = code; g.alive = true;
    g.peers = new Map();                                   // id -> { pub, session, verified }
    for (const m of members) g.peers.set(m.id, { pub: m.pub, session: await Session.create(myKeyPair, m.pub), verified: false });
    g.fingerprint = await groupFingerprint([myPub, ...members.map(m => m.pub)]);
    return g;
  }
  get size() { return this.peers.size + 1; }
  // step 1 of verification: send this proof to each member (tied to the group code)
  proofFor(id) { return makeProof(this.code, this.myPub, this.peers.get(id).pub); }
  // returns true and marks the member verified; false = RED ALERT for that member
  async checkProofFrom(id, tag) {
    const p = this.peers.get(id); if (!p) return false;
    p.verified = await checkProof(this.code, this.myPub, p.pub, tag);
    return p.verified;
  }
  status() { return Object.fromEntries([...this.peers].map(([id, p]) => [id, p.verified ? "VERIFIED" : "NOT VERIFIED"])); }
  allVerified() { return [...this.peers.values()].every(p => p.verified); }
  // send: one separately-encrypted packet per member (each with its own ratcheted key)
  async encryptForAll(text) {
    if (!this.alive) throw new Error("group wiped");
    const out = new Map();
    for (const [id, p] of this.peers) {
      if (!p.verified) throw new Error("blocked: " + id + " is not verified");
      out.set(id, await p.session.encrypt(text));
    }
    return out;
  }
  // encrypt for ONE member (used to retry only the members who have not acknowledged)
  async encryptFor(id, text) {
    const p = this.peers.get(id);
    if (!this.alive || !p) throw new Error("unknown member");
    if (!p.verified) throw new Error("blocked: " + id + " is not verified");
    return p.session.encrypt(text);
  }
  async decryptFrom(senderId, packet) {
    const p = this.peers.get(senderId);
    if (!this.alive || !p) throw new Error("unknown sender");
    if (!p.verified) throw new Error("blocked: " + senderId + " is not verified");
    return p.session.decrypt(packet);
  }
  wipe() { for (const p of this.peers.values()) p.session.wipe(); this.peers.clear(); this.alive = false; }
}
