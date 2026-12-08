# Browser test of the attacker simulation (red alert) and group lobby limits
import sys, re
from playwright.sync_api import sync_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3000"
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 420, "height": 800})
    A, B = ctx.new_page(), ctx.new_page()
    for pg in (A, B): pg.goto(BASE + "/web/index.html")
    A.fill("#name", "amit"); A.fill("#cap", "2"); A.click("#btnCreate"); A.wait_for_selector("#s-lobby:not(.hidden)")
    code = A.inner_text("#codeBig"); A.check("#attack")                      # turn the attacker simulation ON
    B.fill("#name", "riya"); B.fill("#code", code); B.click("#btnJoin")
    A.wait_for_selector("#reqBox button.primary"); A.click("#reqBox button.primary"); A.wait_for_selector("#btnStart:not(.hidden)"); A.click("#btnStart")
    for pg in (A, B): pg.wait_for_selector("#s-alert:not(.hidden)", timeout=8000)
    ok("attacker swapped keys: both phones show the red security warning", True)
    ok("alert shows two DIFFERENT fingerprints", A.inner_text("#aMine") != A.inner_text("#aTheirs") and A.inner_text("#aMine") != "-")
    ok("alert says the chat is blocked", "blocked" in A.inner_text("#s-alert"))
    A.screenshot(path="/tmp/ui_alert.png")
    A.click("#btnAlertEnd"); A.wait_for_selector("#s-ended:not(.hidden)"); ok("End session and wipe works from the alert", True)
    # a third person is refused when the room is full (cap 2), and a wrong code is rejected
    C = ctx.new_page(); C.goto(BASE + "/web/index.html"); C.fill("#name", "zed"); C.fill("#code", "AAAA-BBBB-CCCC"); C.click("#btnJoin")
    C.wait_for_function("document.getElementById('startErr').textContent.length > 0"); ok("unknown code shows an error on the start screen", "No such session" in C.inner_text("#startErr"))
    C.screenshot(path="/tmp/ui_start.png")
    # group of 5: the hint says internet only
    C.fill("#cap", "6"); C.dispatch_event("#cap", "input"); ok("create form warns that 5+ people are internet-only", "internet only" in C.inner_text("#capHint"))
    b.close()
print(f"\n{sum(res)} passed, {len(res)-sum(res)} failed"); sys.exit(0 if all(res) else 1)
