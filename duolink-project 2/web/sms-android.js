// =====================================================================
// Real SMS tower for the Android app (replaces the simulator Tower).
// Talks to the native Capacitor plugin "DuoLinkSms" (android-plugin/DuoLinkSmsPlugin.java).
// Same interface as Tower in engine.js: sendPacket / hello / onMessage / onHello / close.
// SMS text format (GSM-7 safe, one part <= 160 chars):  DL:<id>:<i>/<n>:<base64 chunk>
// =====================================================================
import { b64, unb64 } from "./engine.js";

export const SMS_BODY = 140;                      // base64 chars per SMS; header "DL:xxxxxxxx:i/n:" is 16 chars, total <= 160
const norm = (n) => String(n || "").replace(/\D/g, "").slice(-10);     // compare numbers by their last 10 digits
const rid = () => [...crypto.getRandomValues(new Uint8Array(4))].map((x) => x.toString(16).padStart(2, "0")).join("");

export class AndroidSmsTower {
  // plugin: the Capacitor plugin proxy; phones: Map username -> phone number (from the roster)
  constructor({ user, room, plugin, phones }) {
    Object.assign(this, { user, room, plugin, phones, onMessage: null, onHello: null, onError: null, parts: new Map(), closed: false });
    this.assumeSmsWhenGone = true;              // real SMS sends no "hello" (it would cost money)
    this.smsPresenceTtl = 120000;               // a member who texted in the last 2 minutes counts as "on SMS"
    this.byPhone = new Map([...phones].map(([u, ph]) => [norm(ph), u]));
    this.queue = Promise.resolve(); this.stats = { sent: 0, lost: 0 };
    this.sub = plugin.addListener("smsReceived", (e) => this._rx(e.from, e.body));
  }
  canReach(user) { return this.phones.has(user); }
  // split a packet into SMS-sized parts and send them one after another through the phone's modem
  sendPacket(to, bytes) {
    const phone = this.phones.get(to);
    if (!phone) { this.onError?.({ to, reason: "no phone number for " + to }); return 0; }
    const text = b64(bytes), id = rid(), n = Math.ceil(text.length / SMS_BODY);
    for (let i = 0; i < n; i++) {
      const body = `DL:${id}:${i + 1}/${n}:` + text.slice(i * SMS_BODY, (i + 1) * SMS_BODY);
      this.queue = this.queue.then(() => this.closed ? null : this.plugin.send({ to: phone, body })).then(() => { this.stats.sent++; }).catch((e) => this.onError?.({ to, reason: String(e?.message || e) }));
    }
    return n;
  }
  hello() {}
  _rx(fromPhone, body) {
    const m = /^DL:([0-9a-f]{8}):(\d+)\/(\d+):([A-Za-z0-9+/=]*)$/.exec(body || "");
    const user = this.byPhone.get(norm(fromPhone));
    if (!m || !user || user === this.user) return;                          // ignore anything that is not ours or not from a member
    const i = +m[2] - 1, n = +m[3]; if (n < 1 || n > 20 || i < 0 || i >= n) return;
    const k = user + ":" + m[1], e = this.parts.get(k) || { got: new Map(), n, t: Date.now() };
    e.got.set(i, m[4]); this.parts.set(k, e);
    for (const [kk, v] of this.parts) if (Date.now() - v.t > 300000) this.parts.delete(kk);   // drop half-received messages after 5 minutes
    this.onHello?.(user, "SMS");
    if (e.got.size === e.n) { this.parts.delete(k); this.onMessage?.(user, unb64([...Array(e.n).keys()].map((x) => e.got.get(x)).join("")), e.n); }
  }
  close() { this.closed = true; Promise.resolve(this.sub).then((h) => h?.remove?.()); }
}
