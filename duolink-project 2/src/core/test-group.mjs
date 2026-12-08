import { generateKeyPair, exportPublic, generateCode } from "./duolink-crypto.mjs";
import { Group, groupFingerprint } from "./duolink-group.mjs";
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n); };
const throws = async (f) => { try { await f(); return false; } catch { return true; } };

const code = generateCode();
const names = ["amit","riya","sam","tara","uma","vik","wen","xia","yash","zoya"];   // 10 people
const kps = await Promise.all(names.map(() => generateKeyPair()));
const pubs = await Promise.all(kps.map(exportPublic));
// every phone builds its own Group from everyone else's public key
const groups = [];
for (let i = 0; i < 10; i++) {
  const members = names.map((id, j) => ({ id, pub: pubs[j] })).filter((_, j) => j !== i);
  groups.push(await Group.create({ myId: names[i], myKeyPair: kps[i], members, code }));
}
ok("10 members created, size = 10", groups.every(g => g.size === 10));
ok("all 10 phones show the SAME group fingerprint", new Set(groups.map(g => g.fingerprint)).size === 1);

// verification: everyone sends a proof to everyone
for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) if (i !== j) {
  const tag = await groups[j].proofFor(names[i]);                 // j's proof about i
  await groups[i].checkProofFrom(names[j], tag);
}
ok("all pairs verified", groups.every(g => g.allVerified()));

// everyone sends one message, all others read it
let good = true;
for (let s = 0; s < 10; s++) {
  const packets = await groups[s].encryptForAll("hello from " + names[s]);
  for (let r = 0; r < 10; r++) if (r !== s) {
    const t = await groups[r].decryptFrom(names[s], packets.get(names[r]));
    if (t !== "hello from " + names[s]) good = false;
  }
}
ok("every member's message is read by the other 9", good);

// replay inside group
const pk = await groups[0].encryptForAll("once");
await groups[1].decryptFrom("amit", pk.get("riya"));
ok("replayed group packet is rejected", await throws(() => groups[1].decryptFrom("amit", pk.get("riya"))));
ok("packet meant for riya cannot be read by sam", await throws(() => groups[2].decryptFrom("amit", pk.get("riya"))));

const one = await groups[0].encryptFor("riya", "just riya");
ok("encryptFor sends to one member only", (await groups[1].decryptFrom("amit", one)) === "just riya" && await throws(() => groups[2].decryptFrom("amit", one)));

// limits
const extra = await generateKeyPair(), extraPub = await exportPublic(extra);
const eleven = names.map((id, j) => ({ id, pub: pubs[j] })).slice(0, 10).concat([{ id: "extra", pub: extraPub }]);
ok("11th person is refused (limit 10)", await throws(() => Group.create({ myId: "me", myKeyPair: extra, members: eleven, code })));
ok("group of 1 is refused", await throws(() => Group.create({ myId: "me", myKeyPair: extra, members: [], code })));
ok("duplicate key (impersonation) is refused",
  await throws(() => Group.create({ myId: "me", myKeyPair: extra, members: [{ id: "a", pub: pubs[0] }, { id: "b", pub: pubs[0] }], code })));

// attack: a middleman swaps ONE member's key as seen by ONE phone
const evil = await exportPublic(await generateKeyPair());
const tampered = names.map((id, j) => ({ id, pub: j === 3 ? evil : pubs[j] })).filter((_, j) => j !== 0);   // amit sees fake tara
const gA = await Group.create({ myId: "amit", myKeyPair: kps[0], members: tampered, code });
ok("swapped key: that phone shows a DIFFERENT group fingerprint", gA.fingerprint !== groups[1].fingerprint);
ok("swapped key: tara's real proof FAILS on amit's phone (red alert)", !(await gA.checkProofFrom("tara", await groups[3].proofFor("amit"))));
ok("unverified member is blocked from sending", await throws(() => gA.encryptForAll("secret")));
ok("outsider with wrong code cannot make a valid proof",
  !(await groups[0].checkProofFrom("riya", await (await Group.create({ myId: "riya", myKeyPair: kps[1], code: "AAAA-AAAA-AAAA",
     members: names.map((id, j) => ({ id, pub: pubs[j] })).filter((_, j) => j !== 1) })).proofFor("amit"))));

groups[0].wipe(); ok("wiped group refuses to send", await throws(() => groups[0].encryptForAll("x")));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
