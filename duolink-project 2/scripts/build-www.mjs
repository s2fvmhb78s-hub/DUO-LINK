// Copies the web app into www/ with paths that work inside a Capacitor (Android) app.
// Usage: node scripts/build-www.mjs https://your-relay.example.com
import fs from "node:fs"; import path from "node:path";
const relay = process.argv[2] || "http://10.0.2.2:3000";   // 10.0.2.2 = the host PC as seen from the Android emulator
fs.rmSync("www", { recursive: true, force: true }); fs.mkdirSync("www/core", { recursive: true });
for (const f of fs.readdirSync("src/core")) if (!f.startsWith("test")) fs.copyFileSync(path.join("src/core", f), path.join("www/core", f));
fs.copyFileSync("web/style.css", "www/style.css"); fs.copyFileSync("web/sms-android.js", "www/sms-android.js");
fs.writeFileSync("www/engine.js", fs.readFileSync("web/engine.js", "utf8").replaceAll("../src/core/", "./core/"));
fs.writeFileSync("www/app.js", fs.readFileSync("web/app.js", "utf8"));
fs.writeFileSync("www/index.html", fs.readFileSync("web/index.html", "utf8").replace("/web/style.css", "./style.css").replace("/web/app.js", "./app.js").replace("<script type=\"module\"", `<script>window.DUOLINK_RELAY=${JSON.stringify(relay)};</script>\n<script type="module"`));
console.log("www/ ready. Relay set to " + relay);
