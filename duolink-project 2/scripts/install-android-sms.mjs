// After `npx cap add android`, run:  node scripts/install-android-sms.mjs
// It copies the SMS plugin into the Android project, registers it, adds the SMS permissions,
// and turns on screenshot blocking (FLAG_SECURE). Safe to run twice.
import fs from "node:fs"; import path from "node:path";
const manifestPath = "android/app/src/main/AndroidManifest.xml";
if (!fs.existsSync(manifestPath)) { console.error("Run `npx cap add android` first."); process.exit(1); }
let manifest = fs.readFileSync(manifestPath, "utf8");
const pkg = /package="([^"]+)"/.exec(manifest)?.[1] || (() => {                     // newer Capacitor keeps the package in build.gradle
  const g = fs.readFileSync("android/app/build.gradle", "utf8"); return /(?:namespace|applicationId)\s*[= ]\s*["']([^"']+)["']/.exec(g)?.[1]; })();
if (!pkg) { console.error("Could not find the app package name."); process.exit(1); }
const dir = path.join("android/app/src/main/java", ...pkg.split("."));
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "DuoLinkSmsPlugin.java"), fs.readFileSync("android-plugin/DuoLinkSmsPlugin.java", "utf8").replace(/^package .*;/m, `package ${pkg};`));
fs.writeFileSync(path.join(dir, "MainActivity.java"), `package ${pkg};

import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DuoLinkSmsPlugin.class);            // real SMS
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);   // block screenshots and the recent-apps preview
    }
}
`);
for (const line of ['<uses-permission android:name="android.permission.SEND_SMS" />', '<uses-permission android:name="android.permission.RECEIVE_SMS" />', '<uses-feature android:name="android.hardware.telephony" android:required="false" />'])
  if (!manifest.includes(line)) manifest = manifest.replace("</manifest>", `    ${line}\n</manifest>`);
fs.writeFileSync(manifestPath, manifest);
console.log("Installed the SMS plugin and screenshot protection for package " + pkg);
