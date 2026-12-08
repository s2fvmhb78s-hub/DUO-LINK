// Tests the REAL-SMS path (AndroidSmsTower + engine + relay) using a mock phone modem and mock carrier.
// The mock stands in for the native plugin. The Java plugin itself is NOT tested here.
import { startRelay } from "../server/relay.js";
import { DuoLinkClient } from "../web/engine.js";
import { AndroidSmsTower } from "../web/sms-android.js";
let pass = 0, fail = 0; const ok = (n, c) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(30); } return false; };

// mock carrier: phones[number] = mock plugin; texts are delivered with the sender shown as "+91<number>"
const phones = new Map(), allBodies = [];
function modem(number) {
  const ls = []; const m = { number, ls,
    async send({ to, body }) { if (body.length > 160) throw new Error("text longer than 160 chars"); allBodies.push(body); setTimeout(() => phones.get(to)?.ls.forEach((f) => f({ from: "+91" + number, body })), 15 + Math.random() * 30); },
    addListener(ev, fn) { ls.push(fn); return Promise.resolve({ remove() { ls.splice(ls.indexOf(fn), 1); } }); } };
  phones.set(number, m); return m;
}
const relay = await startRelay({ port: 0, host: "127.0.0.1" });
const mk = (name, num) => { const pl = modem(num); return new DuoLinkClient({ username: name, phone: num, url: "ws://127.0.0.1:" + relay.port, helloMs: 300, retryNetMs: 700, retrySmsMs: 900, maxTries: 10,
  towerFactory: ({ me, room, phones: pm }) => new AndroidSmsTower({ user: me, room, plugin: pl, phones: pm }) }); };
const A = mk("amit", "9876543210"), B = mk("riya", "9123456780");
await Promise.all([A.connect(), B.connect()]); A.on("join-request", (u) => A.approve(u));
const code = await A.create(2); await until(() => A.phase === "lobby"); await B.join(code); await until(() => B.phase === "lobby"); await until(() => A.roster.length === 2);
ok("relay shares phone numbers with room members", A.roster.find((m) => m.id === "riya").phone === "9123456780");
A.start(); await until(() => A.peers.every((p) => A.proofOk.get(p)) && B.peers.every((p) => B.proofOk.get(p)));
A.confirmFingerprint(true); B.confirmFingerprint(true); await until(() => A.phase === "chat" && B.phase === "chat");
const got = (c, t) => c.messages.some((m) => !m.mine && m.text === t);

A.sendText("online hello"); ok("online: delivered by INTERNET", await until(() => got(B, "online hello") && B.messages.at(-1).via === "INTERNET"));
B.setForcedOffline(true);
ok("A learns from the relay that riya left the internet", await until(() => A.netGone.has("riya")));
ok("A shows riya as on SMS (yellow)", A.presence().counts.yellow === 1);
const m1 = B.sendText("offline by real sms");
ok("offline sender: message reaches A as a real SMS", await until(() => got(A, "offline by real sms") && A.messages.at(-1).via === "SMS"));
ok("SMS ACK comes back by SMS: sender sees delivered", await until(() => m1.status === "delivered"));
A.sendText("A is online but riya is not");
ok("online sender uses SMS for a member who left the internet", await until(() => got(B, "A is online but riya is not") && B.messages.at(-1).via === "SMS"));
ok("every SMS text is at most 160 characters", allBodies.length > 0 && allBodies.every((b) => b.length <= 160));
ok("every SMS uses only GSM-safe characters", allBodies.every((b) => /^[A-Za-z0-9+/=:]+$/.test(b)));
ok("every SMS starts with DL: and has no plain text inside", allBodies.every((b) => b.startsWith("DL:") && !b.includes("riya") && !b.toLowerCase().includes("hello")));
const long = B.sendText("a long message that must be cut into several texts: ".repeat(3));
ok("long message is split into 2+ SMS and still delivered", await until(() => long.status === "delivered", 15000) && B.netLog.some((n) => n.parts > 1));
// the modem must ignore texts that are not ours
const before = A.messages.length; const aModem = phones.get("9876543210");
aModem.ls.forEach((f) => f({ from: "+919123456780", body: "hello, normal text from a friend" }));
aModem.ls.forEach((f) => f({ from: "+15551234567", body: "DL:0a0b0c0d:1/1:AAAA" }));
await sleep(200); ok("non-DuoLink texts and unknown numbers are ignored", A.messages.length === before);
B.setForcedOffline(false);
ok("internet back: relay tells A, and A returns to the internet path", await until(() => !A.netGone.has("riya") && B.wsOpen, 10000));
const nlen = A.netLog.length; A.sendText("back online"); await until(() => got(B, "back online"));
ok("after the internet is back the message goes by INTERNET", A.netLog.slice(nlen).some((n) => n.via === "INTERNET" && n.to === "riya"));
A.wipe(); B.wipe(); await relay.close();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
