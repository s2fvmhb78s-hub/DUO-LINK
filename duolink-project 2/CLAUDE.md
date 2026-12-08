# DuoLink: project brief for Claude Code

Read this whole file before doing anything. It is the single source of truth for the project.

## 1. What this is
**DuoLink** is an end-to-end encrypted chat app for a student **sessional exam project**. It works **online (internet)** and **offline (SMS over the mobile tower, no internet)**, switching automatically. Chats live in **RAM only** and are wiped when the session ends; a chat can be saved only if **every member agrees**.

Real-life problems solved: (1) privacy from servers, carriers and hackers, (2) communication during outages, disasters and remote areas where internet-only apps fail, (3) no leftover chat data.

Deliverables: a **web demo first**, then an **Android APK** (Capacitor), plus a presentation (already made, see `docs/`). The student must be able to **explain every line** in a viva, so keep code simple, commented and modular.

## 2. Honest status (do not overstate)
**BUILT AND TESTED (Node 22 + headless Chromium):**
- `src/core/` crypto, group, transport policy: 48 unit tests.
- `server/relay.js`: blind relay + static server with its own minimal WebSocket (no packages): rooms, host approval, start-locks-room, single-use 5-minute codes, RAM queues with TTL, resume tokens, attacker simulation switch.
- `web/engine.js`: full client engine (session flow, key proofs, fingerprint, outbox + ACK + retry, automatic INTERNET/SMS/QUEUE switching, SMS tower simulator with 153-char parts, delay, loss, reassembly, presence, burn timer, wipe, consent-based save with PBKDF2 + AES-GCM, encrypted "end" over SMS).
- `web/` UI: start, waiting room, verify, red alert, chat with presence box, 3-dot menu (Auto / Internet only / SMS only, simulate internet off, network view, screenshot blur, fingerprint, save, SOS, end), Encryption X-ray, consent save dialog.
- Tests: `npm test` = 48 core + 50 integration + 14 real-SMS-path (real relay and clients); browser tests `test/ui.e2e.py` (19) and `test/ui.attack.e2e.py` (6) passed with Playwright.
- **Real-SMS path (JS side):** `web/sms-android.js` (`DL:<id>:<i>/<n>:<base64>` texts, 140-char chunks, GSM-safe, phone-number mapping, reassembly, ignores foreign texts) + relay phone numbers + `gone`/`back` events + per-peer routing (an online member texts a member who left the internet) + 14 tests with a mock modem/carrier (`test/sms-real.test.mjs`).
- **Written but NOT compiled or run on any phone:** `android-plugin/DuoLinkSmsPlugin.java` (SmsManager send + SMS_RECEIVED receiver, only `DL:` texts reach JS), `scripts/install-android-sms.mjs` (tested only on a fake project tree: copies plugin, registers it, adds permissions, sets FLAG_SECURE), `Dockerfile` and `docs/DEPLOY.md` for a public HTTPS relay (never deployed), `docs/ANDROID.md`.
**NOT BUILT / NOT TESTED:** the APK build itself, the Java plugin on a real device, behaviour of Android 13+ restricted settings, running on the public internet, QR and word verification, username directory and phone-number contact discovery, the "Add contact" screen, a group UI tested with 5+ browser tabs (groups are covered by integration tests, including 3 and 5 members), accessibility audit, cross-browser tests (only Chromium).
**Known demo-grade limits:** the SMS "tower" is a BroadcastChannel between tabs of one browser; relay trusts a username plus resume token; a one-SMS-part message holds at most 29 characters; no professional audit.
Never claim something works unless you ran it. Say plainly what you could not test.

## 3. Hard rules
1. **Do not rewrite or weaken the core modules.** Extend them. Any change must keep `npm test` green and add tests.
2. Use only the **Web Crypto API** (works in Node 20+ and browsers). No custom ciphers, no extra crypto libraries.
3. **RAM only**: never use localStorage, sessionStorage, IndexedDB, cookies or log files for chat content or keys. The only allowed file output is the consent-based encrypted save.
4. Use `textContent`, never `innerHTML`, for any user text (XSS).
5. The **relay server never sees keys or plaintext**: it forwards ciphertext and public keys only, RAM queues, short TTL.
6. Keys never travel. Only public keys and ciphertext do. The "network" panel in the demo shows ciphertext only.
7. Keep the crypto layer independent of the transport (it never knows if a packet goes by internet or SMS).
8. Simple, commented, modular code with `// ===== MODULE N =====` style headers. The student must be able to explain it.

## 4. Cryptography (already implemented in src/core)
- Key exchange: **ECDH P-256** (fresh ephemeral key pair per session). Chosen over RSA: public key 65 B vs 294 B (about 9x smaller), private key 32 B vs ~1190 B, handshake about 1 SMS vs about 5, generation under 1 ms vs 0.2-2 s, about 128-bit vs 112-bit security. SMS limit is 160 chars, so size matters.
- Key derivation: **HKDF-SHA256** with context labels.
- Encryption: **AES-256-GCM**, header (version, type, counter) used as authenticated additional data.
- **Forward secrecy**: symmetric key ratchet. After every message a new message key and next chain key are derived with HKDF, the old chain key is zeroed. This is "Double Ratchet lite", inspired by Signal. Do not call it a full Double Ratchet.
- Packet: `version(1) | type(1) | counter(4) | nonce(12) | ciphertext+tag(16)`. Plaintext is padded to 32-byte blocks (2-byte length prefix). A short message is about 66 bytes, about 88 Base64 chars, so about 60 characters of text fit in one 160-char SMS.
- Replay protection (counter must rise), tamper rejection, out-of-order support (up to 20 skipped keys, each used once), bad packets never corrupt state.
- `Session.create(myKeyPair, peerPubRaw)`, `.encrypt(text)`, `.decrypt(packet)`, `.fingerprint`, `.wipe()`.

## 5. Hacker / key-manipulation protection (Module 6, implemented)
Scenario: the session code is shared over WhatsApp or a call; a hacker may overhear it or swap keys in the network (man-in-the-middle). Three layers, each with a clear UI warning:
1. **Key proof** (`makeProof`, `checkProof`): HMAC over both public keys keyed from the session code. A forger without the code fails, so show a **red full-screen alert** and **block the chat**.
2. **Fingerprint** (e.g. `A3F9-12BC`): users compare it over a different channel (call, in person, QR). Catches even an attacker who knows the code.
3. **Key pinning** (`KeyPin`): if a contact's key changes later, show "Security code changed" and block until re-verified.
Also: room holds exactly 2 people and locks; session code is single-use, 12 random chars (`generateCode()`, about 60 bits), expires in 5 minutes; host approves each joiner; if the real friend gets "Room is full" it signals a stolen code.
Limit to state honestly: code-based proof does not stop an attacker who knows the code (layer 2 does). Compromised phones are out of scope.

**Demo requirement:** an "Attacker simulation" toggle. When on, a fake relay swaps the public keys between two tabs and the app shows the red alert. When off it shows the green "Connection secure" state.

## 6. Groups (implemented in duolink-group.mjs)
2 to 10 members, full-mesh: every pair has its own verified `Session` (10 members = 45 pairs, 9 sessions per phone). A message is encrypted once per member. One **group fingerprint** (hash of all sorted public keys) so any swapped key shows a different code. Per-member key proof; a failed member is marked **KEY ALERT**, blocked, and the host can remove them. Rejects more than 10, fewer than 2, duplicate names, duplicate keys. The group **locks when the host presses Start chat**. Group code single-use, 5 minutes.
Honest limits: SMS costs one message per member, so see section 7; Signal uses more efficient Sender Keys for big groups (future work).

## 7. Automatic online/offline (implemented in duolink-transport.mjs)
- Internet on: use internet (green). Internet off: SMS (yellow) **only if the chat has 4 people or fewer**. Groups of **5 or more are internet-only**; if offline, messages are queued.
- When internet returns, switch back automatically.
- The main chat screen has **no Internet/SMS switch**. Manual control lives in a **3-dot menu**: Auto (recommended), Internet only, SMS only (4 or fewer). Forcing SMS in a bigger group is refused with a notice. "Internet only" with no internet queues; it never silently uses SMS.
- **Presence box** at the top of the chat: green dot + count (on internet), yellow dot + count (on SMS), grey dot + count (away, shown in internet-only groups).
- API: `chooseTransport({ internetUp, manual, groupSize })` returns `{mode: INTERNET|SMS|QUEUE, light, notice}`; `presenceSummary(members, groupSize)`.
- Delivery: outbox in RAM with message IDs and ACKs; status `queued -> sent -> delivered`; retry when no ACK.

## 8. Other features to build
- **Contact discovery** (no WhatsApp-style OTP, that needs paid SMS gateways): users pick a **username**; the relay keeps `username -> public key` in RAM; or join by **session code / QR**. For SMS mode each user can add a **phone number** (trusted as typed, state this). First contact should happen online or in person; a one-SMS handshake `DL1:<public key>` is possible later.
- **RAM-only + wipe** on End session and on tab/app close; zero key buffers; burn timer shown in the header ("burns in 14:32").
- **Consent-based save**: anyone proposes; all members must approve; each approves a hash of the transcript; saved file encrypted with a passphrase-derived key (PBKDF2 via Web Crypto, or Argon2id if a library is added); if anyone declines or is offline, no save.
- **Encryption X-ray**: tap a message to see plaintext, key steps, packet, and what a hacker sees (great for the viva).
- **Emergency SOS** (bonus): hold 2 s, send an encrypted alert with location, battery, time to trusted contacts by SMS.
- **Screenshot protection** (Android app only): Android `FLAG_SECURE` through a Capacitor privacy-screen plugin (verify it is current), on by default, switch in the 3-dot menu; hide chat in the app switcher; optional per-user watermark; lock icon in header. Web can only blur on tab blur. Be honest: it cannot stop a second phone photographing the screen, or a rooted device.
- **SMS simulator** (web demo, because browsers cannot send SMS): Base64 packet, split into parts of 153 chars or fewer ("SMS 2/3"), random delay, 10-20% loss, ACK and resend, reassembly.

## 9. Architecture
```
UI (chat, presence box, 3-dot menu, alerts, consent)
Session manager (RAM state: keys, messages, outbox, wipe, save vote)
Crypto core (src/core: ECDH, HKDF, ratchet, AES-256-GCM, proofs, groups)
Transport abstraction: send(bytes) / onReceive(bytes)
  - WebSocket relay (internet, blind relay in Node.js, `ws` package)
  - SMS (simulator in web; real SMS via Capacitor plugin on Android)
```

## 10. What is left (in order)
1. Deploy the relay (`docs/DEPLOY.md`), build the APK (`docs/ANDROID.md`), fix any compile errors in the Java plugin, and test real SMS on two phones with SIMs. Consider a foreground service so SMS are not missed when the app is closed.
2. Contact discovery: username directory on the relay, phone-number field for SMS, "Add contact" screen, QR code for the session code and fingerprint.
3. Optional: word-based verification, UI polish, light theme, browser matrix, a group demo walk-through with 5 tabs.
After each step run `npm test` and the browser tests, and report what was and was not verified.

## 11. Timeline context
The student wants a working model in about 2 days. Day 1: web demo (steps 2 to 4). Day 2: attacker toggle, groups, wipe, consent-save, then APK and slides. Real SMS is the riskiest part: if it is not ready, present the SMS simulator honestly and say real SMS needs the Android plugin.

## 12. UI and presentation
- UI design spec: `docs/UI_SPEC.md` (13 screens, dark navy theme, cyan and violet accents).
- Finished presentation (18 slides): `docs/DuoLink_Presentation_v2.pptx` and `.pdf`. Keep the code consistent with it. The slide "Tech stack and progress" says 47 tests cover core logic only.
- Comparison with Signal: same building blocks (elliptic-curve key agreement, AES-256, fingerprint, symmetric ratchet) plus SMS fallback, RAM-only sessions and consent-save. Not included: sealed sender, full Double Ratchet, post-quantum keys, group Sender Keys, security audit.

## 13. Known limits to state in the report
SMS metadata is visible to carriers. No professional audit. Real SMS needs Android (iOS cannot send SMS silently; Google Play restricts SMS permissions, so distribute as APK; newer Android may require the app to be the default SMS app to read SMS). JS garbage collection can leave key copies (use non-extractable CryptoKeys where possible). No software can guarantee wiping on a compromised device. Queued messages are lost if both users close the app before delivery. A browser cannot block screenshots.
