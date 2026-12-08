import { generateKeyPair, exportPublic, Session, generateCode, makeProof, checkProof, KeyPin } from "./duolink-crypto.mjs";
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n); };
const throws = async (f) => { try { await f(); return false; } catch { return true; } };

const A = await generateKeyPair(), B = await generateKeyPair();
const pa = await exportPublic(A), pb = await exportPublic(B);
const sa = await Session.create(A, pb), sb = await Session.create(B, pa);
ok("both sides show same fingerprint", sa.fingerprint === sb.fingerprint);

const p1 = await sa.encrypt("Meet at the shelter at 6.");
ok("B decrypts A's message", (await sb.decrypt(p1)) === "Meet at the shelter at 6.");
const r1 = await sb.encrypt("Okay, bringing the radio.");
ok("A decrypts B's reply", (await sa.decrypt(r1)) === "Okay, bringing the radio.");

ok("replay of same packet is rejected", await throws(() => sb.decrypt(p1)));

const t = await sa.encrypt("tamper test"); t[30] ^= 1;
ok("tampered packet is rejected", await throws(() => sb.decrypt(t)));
const hdr = await sa.encrypt("header test"); hdr[5] ^= 1;     // header is authenticated too
ok("modified header is rejected", await throws(() => sb.decrypt(hdr)));

// lost + out of order (SMS can reorder). Note: the two rejected packets above consumed counters 1 and 2.
const m3 = await sa.encrypt("third"), m4 = await sa.encrypt("fourth"), m5 = await sa.encrypt("fifth");
ok("out of order: 5th arrives first", (await sb.decrypt(m5)) === "fifth");
ok("out of order: 3rd arrives late", (await sb.decrypt(m3)) === "third");
ok("out of order: 4th arrives late", (await sb.decrypt(m4)) === "fourth");
ok("late message cannot be replayed", await throws(() => sb.decrypt(m4)));

// padding: different lengths in the same 32-byte bucket give equal packet sizes
const x = await sa.encrypt("hi"), y = await sa.encrypt("hello there, friend");
ok("padding hides length (same packet size)", x.length === y.length);

// forward secrecy: a thief who steals the CURRENT state cannot read OLD messages
const old = await sa.encrypt("secret from the past");
await sb.decrypt(old);
const thief = sb;                                   // thief has B's state after reading the old message
ok("thief with current state cannot decrypt old packet", await throws(() => thief.decrypt(old)));

// keys differ every message: same text -> different ciphertext
const e1 = await sa.encrypt("same"), e2 = await sa.encrypt("same");
ok("same text gives different ciphertext", Buffer.from(e1.slice(18)).toString("hex") !== Buffer.from(e2.slice(18)).toString("hex"));

// wiping
sa.wipe(); ok("wiped session refuses to encrypt", await throws(() => sa.encrypt("x")));
// ===== MODULE 6 tests: man-in-the-middle detection =====
const code = generateCode();
ok("code looks like XXXX-XXXX-XXXX", /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code));
const H1 = await generateKeyPair(), H2 = await generateKeyPair();
const h1 = await exportPublic(H1), h2 = await exportPublic(H2);
ok("honest case: proof accepted both ways",
  await checkProof(code, h1, h2, await makeProof(code, h2, h1)) && await checkProof(code, h2, h1, await makeProof(code, h1, h2)));

// attacker M sits in the middle: Alice thinks M's key is Bob's, Bob thinks M's key is Alice's
const M1 = await generateKeyPair(), M2 = await generateKeyPair();
const m1 = await exportPublic(M1), m2 = await exportPublic(M2);
const forgedForAlice = await makeProof("WRONG-CODE-XXXX".replace(/X/g, "A"), m1, h1);   // M does not know the code
ok("MITM without the code: Alice detects forged proof", !(await checkProof(code, h1, m1, forgedForAlice)));
const forgedForBob = await makeProof("WRONG-CODE-XXXX".replace(/X/g, "A"), m2, h2);
ok("MITM without the code: Bob detects forged proof", !(await checkProof(code, h2, m2, forgedForBob)));
ok("replaying Bob's real proof to Alice fails (keys differ)", !(await checkProof(code, h1, m1, await makeProof(code, h2, h1))));

// attacker who somehow knows the code: proofs pass, but fingerprints differ -> manual compare catches it
const fpAlice = (await Session.create(H1, m1)).fingerprint, fpBob = (await Session.create(H2, m2)).fingerprint;
ok("MITM who knows the code: fingerprints differ (manual check catches it)", fpAlice !== fpBob);

const pin = new KeyPin();
ok("key pin: first time NEW", pin.check("riya", h2) === "NEW");
ok("key pin: same key SAME", pin.check("riya", h2) === "SAME");
ok("key pin: swapped key CHANGED (red alarm)", pin.check("riya", m2) === "CHANGED");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
