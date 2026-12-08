# Browser end-to-end test (needs: node server/relay.js running, python playwright + chromium)
# Run: PORT=3111 node server/relay.js &   then   python3 test/ui.e2e.py http://localhost:3111
import sys, re
from playwright.sync_api import sync_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3000"
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 420, "height": 800})
    A, B = ctx.new_page(), ctx.new_page(); errs = []
    for pg, nm in ((A, "A"), (B, "B")):
        pg.on("console", lambda m, nm=nm: errs.append(nm + ": " + m.text) if m.type == "error" else None)
        pg.on("pageerror", lambda e, nm=nm: errs.append(nm + " pageerror: " + str(e)))
        pg.goto(BASE + "/web/index.html?loss=0")
    A.fill("#name", "amit"); A.fill("#cap", "2"); A.click("#btnCreate")
    A.wait_for_selector("#s-lobby:not(.hidden)"); code = A.inner_text("#codeBig")
    ok("host sees a session code XXXX-XXXX-XXXX", re.fullmatch(r"[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}", code))
    B.fill("#name", "riya"); B.fill("#code", code); B.click("#btnJoin")
    A.wait_for_selector("#reqBox button.primary"); ok("host sees a join request", "riya" in A.inner_text("#reqBox"))
    A.click("#reqBox button.primary"); A.wait_for_selector("#btnStart:not(.hidden)"); A.click("#btnStart")
    for pg in (A, B): pg.wait_for_selector("#s-verify:not(.hidden)")
    ok("both see the same fingerprint", A.inner_text("#fp") == B.inner_text("#fp") and len(A.inner_text("#fp")) == 14)
    for pg in (A, B): pg.wait_for_function("!document.getElementById('btnMatch').disabled")
    ok("key proofs pass on both", "Key proof OK" in A.inner_text("#proofList") and "Key proof OK" in B.inner_text("#proofList"))
    A.screenshot(path="/tmp/ui_verify.png")
    A.click("#btnMatch"); B.click("#btnMatch")
    for pg in (A, B): pg.wait_for_selector("#s-chat:not(.hidden)")
    A.fill("#msgInput", "hello <b>riya</b>"); A.press("#msgInput", "Enter")
    B.wait_for_selector(".bubble:not(.mine)")
    ok("B receives the message", "hello <b>riya</b>" in B.inner_text("#msgs"))
    ok("user text is not rendered as HTML (XSS safe)", B.locator("#msgs b").count() == 0)
    A.wait_for_function("document.querySelector('.bubble.mine .meta').textContent.startsWith('delivered')", timeout=8000)
    ok("A sees 'delivered'", True)
    ok("presence box shows 2 green", B.inner_text("#presence").strip().replace("\n", "")[:1] == "2")
    ok("no Internet/SMS switch on the main screen", A.locator("#composer button").count() == 1 and "SMS" not in A.inner_text("#composer"))
    # 3-dot menu holds the hidden connection controls
    B.click("#btnMenu"); ok("3-dot menu shows Auto / Internet / SMS options", all(t in B.inner_text("#menu") for t in ("Auto", "Internet only", "SMS only")))
    B.screenshot(path="/tmp/ui_menu.png"); B.click("#mOffline")
    B.wait_for_selector("#notice:not(.hidden)"); ok("internet off: automatic switch notice", "SMS automatically" in B.inner_text("#notice"))
    B.keyboard.press("Escape"); B.mouse.click(10, 400)
    B.fill("#msgInput", "typed while offline"); B.press("#msgInput", "Enter")
    A.wait_for_function("document.getElementById('msgs').innerText.includes('typed while offline')", timeout=8000)
    ok("A receives the SMS-routed message", True)
    ok("A sees it marked via SMS", "via SMS" in A.inner_text("#msgs"))
    A.wait_for_function("document.getElementById('presence').innerText.replace(/\\s/g,'').startsWith('11')", timeout=9000)
    ok("A's presence box shows 1 green (A) and 1 yellow (B on SMS)", True)
    A.screenshot(path="/tmp/ui_chat_sms.png")
    # X-ray
    A.click(".bubble.mine >> nth=0"); ok("X-ray shows plaintext, key step and ciphertext", all(t in A.inner_text("#modalBody") for t in ("Encryption X-ray", "never sent", "What a hacker")))
    A.screenshot(path="/tmp/ui_xray.png"); A.click("#modalClose")
    # network view
    A.click("#btnMenu"); A.click("#mNet"); ok("network view lists packets without plaintext", "hello" not in A.inner_text("#netLog") and "bytes" in A.inner_text("#netLog"))
    A.click("#netClose")
    # end session wipes both
    A.click("#btnMenu"); A.click("#mEnd")
    for nm, pg in (("A", A), ("B", B)):
        try: pg.wait_for_selector("#s-ended:not(.hidden)", timeout=8000)
        except Exception: print("DEBUG", nm, "still on:", pg.evaluate("[...document.querySelectorAll('.screen')].filter(s=>!s.classList.contains('hidden')).map(s=>s.id)"), errs)
    ok("End session wipes both screens", A.inner_text("#msgs") == "" and B.inner_text("#msgs") == "")
    ok("no browser storage was used", A.evaluate("localStorage.length + sessionStorage.length") == 0)
    ok("no console errors", not errs) if not errs else (print("\n".join(errs)), ok("no console errors", False))
    b.close()
print(f"\n{sum(res)} passed, {len(res)-sum(res)} failed"); sys.exit(0 if all(res) else 1)
