# DuoLink

End-to-end encrypted chat that works **online (internet)** and **offline (SMS)**, switching automatically.
ECDH P-256 + HKDF + AES-256-GCM, forward-secrecy key ratchet, key-manipulation alerts, groups of 2 to 10, RAM-only sessions, consent-based saving.

## Run the web demo (no npm install needed, Node 22+)
```bash
npm start                 # relay + web app on http://localhost:3000
```
1. Open `http://localhost:3000` in **two tabs of the same browser** (the SMS "mobile tower" is simulated between tabs).
2. Tab 1: username, people = 2, **Create chat**. Tab 2: username, paste the code, **Join**. Tab 1: **Approve**, then **Start chat**.
3. Both tabs: compare the fingerprint, press **Fingerprints match**.
4. Chat. Open the **3-dot menu**: Auto / Internet only / SMS only, **Simulate internet off**, network view (what a hacker sees), screenshot protection, fingerprint, save chat, SOS, end session.
5. Tap any message for the **Encryption X-ray**.
6. **Attacker demo:** tick "Attacker simulation" in the waiting room before pressing Start. Both tabs show the red security warning.
7. URL options: `?burn=60` (session burns after 60 s), `?loss=0.3` (30% SMS loss), `?relay=http://host:3000`.
Other devices on your Wi-Fi/hotspot can use the internet path via `http://<laptop-ip>:3000` (SMS simulation only works between tabs of one browser).

## Tests
```bash
npm test                  # 48 core + 50 integration + 14 real-SMS-path tests (mock modem)
npm run test:ui           # browser tests (needs Python Playwright + Chromium, relay on port 3111)
```

## Layout
| Path | What |
|---|---|
| `src/core/` | crypto, group, transport policy (Web Crypto only) + unit tests |
| `server/relay.js` | blind relay + static server, own minimal WebSocket (no packages) |
| `web/engine.js` | client engine: session flow, outbox/ACK/retry, auto switching, SMS tower simulator, presence, consent save |
| `web/app.js`, `index.html`, `style.css` | the UI |
| `web/sms-android.js`, `android-plugin/` | real SMS for the Android app (JS side tested with a mock modem; Java plugin NOT compiled) |
| `scripts/build-www.mjs`, `scripts/install-android-sms.mjs` | build `www/` and install the SMS plugin + screenshot block into the Android project |
| `Dockerfile`, `docs/DEPLOY.md` | run the relay on the public internet (HTTPS) |
| `docs/` | `ANDROID.md`, `UI_SPEC.md`, presentation |

## Honest limits
Browsers cannot send real SMS: the web demo **simulates** it (153-char parts, delay, loss, ACK/retry). Real SMS and `FLAG_SECURE` screenshot blocking live in the Android app (`docs/ANDROID.md`): written, **not compiled or tested on a phone**. For internet mode away from your laptop, deploy the relay (`docs/DEPLOY.md`, also untested). The relay trusts a member's username on resume via a random token (demo-grade). SMS metadata is visible to carriers. No professional security audit. A message of up to 29 characters fits in one SMS part; longer ones need 2 or more.
