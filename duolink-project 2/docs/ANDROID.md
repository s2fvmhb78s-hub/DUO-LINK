# Android app with REAL SMS (Capacitor)

**Status: written but NOT compiled or tested on a phone.** The JavaScript side (SMS text format, splitting, reassembly, phone-number mapping, routing) is tested with a mock modem. The Java plugin and the APK build could not be run where this was written (no Android SDK). Expect a few fixes on first build; send the error text to Claude.

## What you need
- A public relay with HTTPS (see `DEPLOY.md`).
- Two Android phones, **each with a SIM that can send SMS** (normal SMS charges apply). Know each phone's number.
- Laptop with Node.js 22 and Android Studio.

## Build
Run in the project folder (replace the address with your relay):
```
npm install @capacitor/core @capacitor/cli @capacitor/android
node scripts/build-www.mjs https://YOUR-NAME.onrender.com
npx cap add android
node scripts/install-android-sms.mjs
npx cap sync android
npx cap open android
```
In Android Studio: **Build > Build Bundle(s) / APK(s) > Build APK(s)**, then **locate**. Send `app-debug.apk` to both phones and install it (allow "Install unknown apps").

What `install-android-sms.mjs` does: copies `android-plugin/DuoLinkSmsPlugin.java` into the app, registers it in `MainActivity`, adds the `SEND_SMS` and `RECEIVE_SMS` permissions, and sets `FLAG_SECURE` (screenshots and the recent-apps preview turn black).

## Use
1. Open the app, allow the SMS permission, enter your username and **your own phone number** (with country code, e.g. `+919876543210`).
2. Create or join a chat as in the web demo. Phone numbers are shared with the other members through the relay.
3. Chat normally over the internet. Then switch off **mobile data and Wi-Fi** on one phone (keep the SIM signal): messages continue as real SMS. The other phone, still online, notices through the relay that this phone left the internet and sends its messages by SMS too. Chats of 4 people or fewer only; larger groups wait for the internet.

## How the SMS works
- Each SMS text looks like `DL:1a2b3c4d:1/2:<base64 chunk>` (at most 160 characters, safe characters only). Only the encrypted packet is inside; no plain text.
- Texts that do not start with `DL:`, or come from numbers that are not chat members, are ignored by the app.
- ACKs return by SMS, retries wait 30 seconds, at most 4 tries (to limit cost).
- One short message is usually 1 or 2 SMS, plus 1 SMS for each ACK.

## Honest limits
- **Not tested on real phones.** The Java plugin was never compiled.
- Android 13 and newer may block SMS permissions for apps installed from an APK ("Restricted settings"). If the permission cannot be granted: Settings > Apps > DuoLink > three dots > **Allow restricted settings**.
- The app only receives SMS while it is running (open or kept alive in the background). A text that arrives while the app is closed is not delivered to the chat.
- Delivered SMS stay in the phone's normal inbox as unreadable ciphertext; the app cannot delete them (that needs the default SMS app role).
- Phone numbers are visible to the relay and the other members. The carrier sees who texts whom and when.
- Google Play restricts SMS permissions, so distribute the APK yourself.
- No security audit.
