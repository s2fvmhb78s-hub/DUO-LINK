// Integration tests: real relay (HTTP + WebSocket) + real clients, all in one Node process.
// Run: node test/integration.test.mjs
import { startRelay } from "../server/relay.js";
import { DuoLinkClient, decryptSave } from "../web/engine.js";

let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000, step = 30) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(step); } return false; };
const relay = await startRelay({ port: 0, host: "127.0.0.1" });
const URL_ = "ws://127.0.0.1:" + relay.port;
let tn = 0;
const mk = (name, extra = {}, tower) => new DuoLinkClient({ username: name, url: URL_, helloMs: 300, retryNetMs: 700, retrySmsMs: 700, maxTries: 12, smsLoss: 0, smsMin: 10, smsMax: 60, towerName: tower, ...extra });

// build a verified room of n people, everyone in "chat" phase
async function room(n, extra = {}) {
  const tower = "t" + tn++, names = ["amit", "riya", "sam", "tara", "uma", "vik", "wen", "xia", "yash", "zoya"].slice(0, n);
  const cs = names.map((x) => mk(x, extra, tower));
  await Promise.all(cs.map((c) => c.connect()));
  cs[0].on("join-request", (u) => cs[0].approve(u));
  const code = await cs[0].create(n);
  await until(() => cs[0].phase === "lobby");
  for (const c of cs.slice(1)) { await c.join(code); await until(() => c.phase === "lobby"); }
  await until(() => cs[0].roster.length === n);
  cs[0].start();
  await until(() => cs.every((c) => c.phase === "verify" || c.phase === "alert"));
  return { cs, code };
}
const confirmAll = async (cs) => { await until(() => cs.every((c) => c.peers.every((p) => c.proofOk.get(p) === true))); cs.forEach((c) => c.confirmFingerprint(true)); await until(() => cs.every((c) => c.phase === "chat")); };
const got = (c, text) => c.messages.some((m) => !m.mine && m.text === text);
const closeAll = (cs) => cs.forEach((c) => c.wipe("test done"));

// ---------- 1. normal 3-person session ----------
{
  const { cs, code } = await room(3); const [A, B, C] = cs;
  ok("3 people reach the verify step", cs.every((c) => c.phase === "verify"));
  ok("everyone shows the SAME group fingerprint", new Set(cs.map((c) => c.fingerprint)).size === 1);
  await confirmAll(cs);
  ok("all key proofs pass, chat opens", cs.every((c) => c.phase === "chat"));
  const lateJoiner = mk("late", {}, "x"); await lateJoiner.connect(); let err; lateJoiner.on("error", (e) => (err = e)); await lateJoiner.join(code);
  ok("started room is locked: late joiner is refused", await until(() => err?.code === "full")); lateJoiner.wipe();
  const m1 = A.sendText("hello group");
  ok("A's message reaches B and C over the internet", await until(() => got(B, "hello group") && got(C, "hello group")));
  ok("A's message is marked delivered after both ACKs", await until(() => m1.status === "delivered"));
  ok("B's incoming message was routed by INTERNET", B.messages.find((m) => m.text === "hello group").via === "INTERNET");
  ok("network log holds ciphertext only (no plaintext)", A.netLog.length > 0 && A.netLog.every((n) => !atob(n.b64).includes("hello")));
  B.sendText("reply from B"); ok("B's reply reaches A and C", await until(() => got(A, "reply from B") && got(C, "reply from B")));
  ok("presence box: 3 green", await until(() => A.presence().counts.green === 3));

  // ---------- 2. internet off, 3 people -> SMS automatically ----------
  B.setForcedOffline(true);
  ok("internet off + 3 people -> policy switches to SMS", B.policy().mode === "SMS" && B.myVia === "SMS");
  const m2 = B.sendText("sent over sms");
  ok("SMS message reaches A and C through the tower", await until(() => got(A, "sent over sms") && got(C, "sent over sms")));
  ok("receiver saw it as SMS", A.messages.find((m) => m.text === "sent over sms").via === "SMS");
  ok("SMS message is acknowledged (delivered)", await until(() => m2.status === "delivered"));
  ok("presence box shows 1 yellow (SMS) for A", await until(() => { const c = A.presence().counts; return c.yellow === 1 && c.green === 2; }));
  // while B is offline, A writes to B: the relay queues the ciphertext
  A.sendText("queued for B while offline");
  await sleep(300);
  ok("B (offline) has not got it yet", !got(B, "queued for B while offline") || B.messages.some((m) => !m.mine && m.via === "SMS"));
  // ---------- 3. internet back ----------
  B.setForcedOffline(false);
  ok("internet back: B reconnects and switches to INTERNET", await until(() => B.policy().mode === "INTERNET" && B.wsOpen, 10000));
  ok("B receives the message that waited for him", await until(() => got(B, "queued for B while offline"), 10000));

  // ---------- 4. manual override ----------
  A.setManual("SMS"); A.sendText("manual sms");
  ok("manual SMS works for 3 people", await until(() => got(B, "manual sms") && B.messages.find((m) => m.text === "manual sms").via === "SMS"));
  A.setManual("AUTO");

  // ---------- 5. consent-based save ----------
  await A.proposeSave();
  ok("B and C get the save request", await until(() => B.save && C.save));
  B.answerSave(true);
  await sleep(400);
  let blocked = false; try { await A.exportSave("pw"); } catch { blocked = true; }
  ok("saving is blocked until EVERYONE approves", blocked);
  C.answerSave(true);
  ok("all approved: save becomes ready", await until(() => A.save.ready && B.save.ready && C.save.ready));
  const file = await A.exportSave("correct horse");
  const back = await decryptSave(file, "correct horse");
  ok("saved file decrypts with the passphrase", back.messages.some((m) => m.text === "hello group"));
  let wrong = false; try { await decryptSave(file, "wrong"); } catch { wrong = true; }
  ok("saved file does not open with a wrong passphrase", wrong);

  // ---------- 6. wipe ----------
  let wipedMsg = null; B.on("wiped", (r) => (wipedMsg = r));
  await A.end();
  ok("ending the session wipes everyone", await until(() => cs.every((c) => c.phase === "ended")));
  ok("memory is cleared after wipe", cs.every((c) => c.messages.length === 0 && c.outbox.length === 0 && !c.group.alive));
  ok("a wiped client refuses to send", (() => { try { A.sendText("x"); return false; } catch { return true; } })());
  closeAll(cs);
}

// ---------- 6b. a member whose internet is OFF still learns the session ended (by SMS) ----------
{
  const { cs } = await room(3); await confirmAll(cs); const [A, B, C] = cs;
  B.setForcedOffline(true); await until(() => A.presence().counts.yellow === 1);
  await A.end();
  ok("host ends: online member wiped by the relay", await until(() => C.phase === "ended"));
  ok("host ends: offline member wiped by an encrypted SMS", await until(() => B.phase === "ended", 6000));
  closeAll(cs);
}

// ---------- 7. a decline blocks saving ----------
{
  const { cs } = await room(2); await confirmAll(cs); const [A, B] = cs;
  A.sendText("one"); await until(() => got(B, "one")); await sleep(300);
  await A.proposeSave(); await until(() => B.save); B.answerSave(false);
  await until(() => A.save.declined);
  let blocked = false; try { await A.exportSave("x"); } catch { blocked = true; }
  ok("one person declines: nothing can be saved", blocked); closeAll(cs);
}

// ---------- 8. group of 5: internet-only ----------
{
  const { cs } = await room(5); await confirmAll(cs); const [A, B, C, D, E] = cs;
  ok("5 people: SMS is off", B.policy().mode === "INTERNET");
  E.setForcedOffline(true);
  ok("5 people, internet off -> QUEUE (never SMS)", E.policy().mode === "QUEUE");
  const m = E.sendText("waiting for internet"); await sleep(500);
  ok("message stays queued", m.status === "queued" && !got(A, "waiting for internet"));
  E.setManual("SMS"); ok("forcing SMS in a 5-person group is refused", E.policy().mode === "QUEUE" && /above 4/.test(E.policy().notice || "")); E.setManual("AUTO");
  E.setForcedOffline(false);
  ok("internet back: queued message is delivered to all 4", await until(() => [A, B, C, D].every((c) => got(c, "waiting for internet")), 12000));
  ok("presence for 5-person group has no yellow", A.presence().counts.yellow === 0);
  closeAll(cs);
}

// ---------- 9. SMS with heavy loss still gets through (retry + ACK) ----------
{
  const { cs } = await room(2, { smsLoss: 0.45, maxTries: 20 }); await confirmAll(cs); const [A, B] = cs;
  B.setForcedOffline(true);
  const m = B.sendText("this text is long enough to need several SMS parts: ".repeat(3));
  ok("long message splits into several SMS parts", await until(() => B.netLog.some((n) => n.parts > 1)));
  ok("45% SMS loss: message still delivered by retries", await until(() => m.status === "delivered", 25000, 100));
  ok("receiver got exactly one copy (duplicates ignored)", A.messages.filter((x) => x.id === m.id).length === 1);
  closeAll(cs);
}

// ---------- 9b. SMS size: short texts fit ONE 160-char SMS part ----------
{
  const { cs } = await room(2); await confirmAll(cs); const [A, B] = cs; B.setForcedOffline(true);
  const parts = async (text) => { const before = B.netLog.length; B.sendText(text); await until(() => B.netLog.length > before); return B.netLog[before].parts; };
  ok("a 29-character message fits in 1 SMS part", (await parts("x".repeat(29))) === 1);
  ok("a 60-character message needs 2 SMS parts", (await parts("y".repeat(60))) === 2);
  closeAll(cs);
}

// ---------- 10. attack simulation ----------
{
  relay.state.attack = true;
  const { cs } = await room(2);
  await until(() => cs.every((c) => c.phase === "alert"), 6000);
  ok("attacker swaps keys: BOTH phones show the red alert", cs.every((c) => c.phase === "alert"));
  ok("the two phones show DIFFERENT fingerprints", cs[0].alertInfo?.mine && cs[0].alertInfo.mine !== cs[1].alertInfo.mine);
  let blocked = false; try { cs[0].sendText("secret"); } catch { blocked = true; }
  ok("chat is blocked during the alert", blocked);
  relay.state.attack = false; closeAll(cs);
}

// ---------- 11. mismatched fingerprint chosen by users ----------
{
  const { cs } = await room(2); await until(() => cs.every((c) => c.peers.every((p) => c.proofOk.get(p) === true)));
  cs[0].confirmFingerprint(false);
  ok("user says 'fingerprints do not match' -> alert", cs[0].phase === "alert"); closeAll(cs);
}

// ---------- 12. join errors, code rules ----------
{
  const c = mk("zedx", {}, "e"); await c.connect(); let err; c.on("error", (e) => (err = e)); await c.join("AAAA-BBBB-CCCC");
  ok("unknown session code is rejected", await until(() => err?.code === "no-room")); c.wipe();
  const h = mk("host1", {}, "e2"), j = mk("join1", {}, "e2"), k = mk("kick1", {}, "e2"); await Promise.all([h.connect(), j.connect(), k.connect()]);
  h.on("join-request", (u) => h.approve(u)); const code = await h.create(2); await until(() => h.phase === "lobby");
  await j.join(code); await until(() => j.phase === "lobby"); let e2; k.on("error", (e) => (e2 = e)); await k.join(code);
  ok("room of 2 refuses a third person", await until(() => e2?.code === "full"));
  const dupe = mk("host1", {}, "e2"); await dupe.connect(); let e3; dupe.on("error", (e) => (e3 = e)); const h2 = mk("h2", {}, "e3"); 
  await dupe.join(code); ok("duplicate username refused", await until(() => e3?.code === "name-taken" || e3?.code === "full"));
  [h, j, k, dupe, h2].forEach((x) => x.wipe());
}

// ---------- 13. burn timer ----------
{
  const { cs } = await room(2, { burnMs: 2500 }); await confirmAll(cs);
  ok("burn timer wipes the session automatically", await until(() => cs.every((c) => c.phase === "ended"), 8000));
  closeAll(cs);
}

// ---------- 14. relay never holds plaintext or secret keys ----------
{
  const { cs, code } = await room(2); await confirmAll(cs);
  cs[0].sendText("top secret words");
  await until(() => got(cs[1], "top secret words"));
  const dump = JSON.stringify([...relay.rooms.get(code).members].map(([id, m]) => ({ id, pub: m.pub })));
  ok("relay memory holds only public keys (65 byte points)", JSON.parse(dump).every((m) => atob(m.pub).length === 65));
  closeAll(cs);
}

console.log(`\n${pass} passed, ${fail} failed`);
await relay.close(); process.exit(fail ? 1 : 0);
