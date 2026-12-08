// =====================================================================
// DuoLink transport policy: which path a message takes (INTERNET or SMS)
// Rules: auto-switch by connection, manual override from the 3-dot menu,
// groups above 4 people are internet-only (SMS would cost 1 SMS per member).
// =====================================================================
export const SMS_GROUP_LIMIT = 4;

// internetUp: boolean from the network check; manual: "AUTO" | "INTERNET" | "SMS"; groupSize includes me
export function chooseTransport({ internetUp, manual = "AUTO", groupSize = 2 }) {
  const smsAllowed = groupSize <= SMS_GROUP_LIMIT;
  let notice = null;
  if (manual === "SMS" && !smsAllowed) { manual = "AUTO"; notice = "SMS is off for groups above 4 people"; }
  if (manual === "SMS") return { mode: "SMS", light: "yellow", notice };
  if (manual === "INTERNET") return internetUp
    ? { mode: "INTERNET", light: "green", notice }
    : { mode: "QUEUE", light: "grey", notice: "Waiting for internet (SMS is switched off by you)" };
  if (internetUp) return { mode: "INTERNET", light: "green", notice };          // AUTO, internet on
  if (smsAllowed) return { mode: "SMS", light: "yellow", notice: notice ?? "Switched to SMS automatically" };
  return { mode: "QUEUE", light: "grey", notice: "Groups above 4 people need internet. Messages are queued." };
}

// presence box at the top of the chat: members = [{ id, via: "INTERNET" | "SMS" | "OFFLINE" }]
export function presenceSummary(members, groupSize = members.length) {
  const smsAllowed = groupSize <= SMS_GROUP_LIMIT;
  const s = { green: 0, yellow: 0, grey: 0 };
  for (const m of members) {
    if (m.via === "INTERNET") s.green++;
    else if (m.via === "SMS" && smsAllowed) s.yellow++;
    else s.grey++;                          // offline, or SMS-only member in an internet-only group
  }
  return s;
}
