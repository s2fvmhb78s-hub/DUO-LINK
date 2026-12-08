# DuoLink UI spec (design canvas, mobile 390x844, dark theme)

Theme: background `#0b1020`, panels `#121a35` / `#1a2140`, cyan `#22d3ee` (primary), violet `#a78bfa`, green `#34d399` (internet / secure), amber `#fbbf24` (SMS / waiting), red `#ef4444` / `#fca5a5` (alerts). Font: Inter or system. Touch targets at least 44 px. Messages: mine = teal bubble right, theirs = dark bubble left.

1. **Chat online**: header with logo + "DuoLink", a **3-dot button** (top right), contact row (avatar, name, lock + "Verified A3F9-12BC"), **presence box** on the right (green dot count, yellow dot count), system line "Session burns in 14:32 - end-to-end encrypted", bubbles with status (Sent / Delivered), composer. **No Internet/SMS switch on this screen.**
2. **Chat offline (SMS)**: same layout, presence box shows yellow count; system line "No internet. Switched to SMS automatically."; statuses like "Sending - part 2/3", "Queued".
3. **3-dot menu** (dropdown): Connection: Auto (recommended, checked), Internet only, SMS only (4 people or fewer); helper text "Groups above 4 people always use the internet"; then Encryption X-ray, Verify fingerprint, Group info, End session and wipe (red). Add: Screenshot protection toggle.
4. **Save consent**: "Save this chat?", per-member Approved / Waiting rows, transcript hash, disabled "Save encrypted copy (needs everyone)", red outline "Wipe everything now".
5. **Encryption X-ray**: 4 steps (your message, secret key never sent, packet that leaves the phone, what a hacker sees), chips "61 bytes", "fits 1 SMS", "AES-256-GCM".
6. **Emergency SOS**: big red hold-2-seconds button, sends to trusted contacts, includes location/battery/time, route SMS.
7. **Verify contact** (QR + words, optional): QR, fingerprint, four words, Scan / Match buttons.
8. **Connection secure** (green): shield, shared fingerprint, checks (key proof passed, room locked to 2, fingerprint not yet compared), buttons "Fingerprints match" / "They do not match".
9. **Key manipulation alert** (red): warning triangle, "Security warning", your vs their fingerprint, "Key proof: Failed", what to do, "End session and wipe".
10. **New group**: group name, member rows with Remove, counter "5 of 10", note "Up to 4 people can use SMS when offline. Above 4, the group uses the internet only", add by username, group code, "Create group and verify".
11. **Group verification**: group fingerprint, per-member Verified / Waiting / KEY ALERT (red), red explanation, disabled "Start chat (needs everyone verified)", "Remove <member> and continue".
12. **Group chat**: header "Study Team", presence box with green count and grey count (6 members online-only), sender names in colors, note "6 members: groups above 4 people use the internet only".
13. **Add contact** (to design): username search, create session code, phone number field (for SMS), QR option.
