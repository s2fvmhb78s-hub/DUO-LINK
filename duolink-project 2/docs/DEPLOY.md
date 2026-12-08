# Put the relay on the real internet (so phones do not need your laptop or Wi-Fi)

The relay (`server/relay.js`) must run on a public server with **HTTPS**. Phones then connect over mobile data or any Wi-Fi.
It keeps everything in RAM, so run **one instance**. Not tested by the author on any host: the steps below may differ slightly from the host's current screens.

## Easiest: Render (free plan)
1. Put the `duolink-project` folder in a GitHub repository.
2. On render.com: **New > Web Service**, pick the repo.
3. Choose **Docker** (a `Dockerfile` is included). No other settings are needed; Render sets `PORT` by itself.
4. When it says "Live", open `https://YOUR-NAME.onrender.com/health`. It should show `ok`.
5. Open `https://YOUR-NAME.onrender.com` on a phone browser. The chat page should load. This URL is your **relay address**.
6. Build the app with it: `node scripts/build-www.mjs https://YOUR-NAME.onrender.com`

Notes: free plans usually go to sleep when idle (the first connection can take about a minute), and a restart wipes all rooms (by design, RAM only). Fly.io or Railway work the same way with the same Dockerfile.

## Attacker demo on the public relay
The "attacker simulation" switch is **off** on the public relay (otherwise any visitor could switch it on for everyone). For your demo only, add an environment variable `ALLOW_ATTACK_DEMO` = `1` in Render (Environment tab), redeploy, and set it back to `0` afterwards. When running locally with `npm start` it is on by default.

## Check the relay from your computer
`curl https://YOUR-NAME.onrender.com/health`  ->  `ok`
