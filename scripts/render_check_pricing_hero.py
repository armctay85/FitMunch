"""Render check for /pricing hero image (fm-ff2-1229 S-4). Serves public/ statically."""
import functools, http.server, os, sys, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public")
OUT = "/workspace/desk/ops/handoffs/fm-ff2-1229-shots"
os.makedirs(OUT, exist_ok=True)

class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def translate_path(self, p):
        p = p.split("?")[0]
        if p in ("/pricing", "/pricing/"): p = "/pricing.html"
        return super().translate_path(p)

srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(H, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
url = "http://127.0.0.1:%d/pricing.html" % srv.server_address[1]
fails = []

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    for w, h, tag in ((1440, 900, "desktop"), (390, 844, "mobile")):
        pg = b.new_page(viewport={"width": w, "height": h})
        pg.goto(url, wait_until="load")
        pg.wait_for_timeout(500)
        # toggle is hidden until JS reveals it; measure whether visible or not
        m = pg.evaluate("""() => {
          const i = document.querySelector('.hero-app');
          const r = i.getBoundingClientRect();
          const pl = document.querySelector('.plans').getBoundingClientRect();
          const t = document.getElementById('billing-toggle');
          const tr = t.getBoundingClientRect();
          return {w:r.width,h:r.height,nw:i.naturalWidth,nh:i.naturalHeight,
            fit:getComputedStyle(i).objectFit,
            plansY:pl.top+scrollY, toggleY:tr.top+scrollY, toggleHidden:t.hidden,
            firstCardY:document.querySelector('.plan').getBoundingClientRect().top+scrollY}
        }""")
        print(tag, m)
        pg.screenshot(path="%s/pricing-%s-%d.png" % (OUT, tag, w))
        pg.screenshot(path="%s/pricing-%s-%d-full.png" % (OUT, tag, w), full_page=True)
        if tag == "desktop":
            nat = m["nw"] / m["nh"]
            if abs(m["w"] / m["h"] - nat) / nat > 0.02: fails.append("desktop image aspect cropped %r" % m)
            if m["fit"] == "cover": fails.append("object-fit cover on desktop")
            if m["firstCardY"] > 880: fails.append("plan cards start below y=880: %s" % m["firstCardY"])
        else:
            # toggle is display-hidden until JS reveals it; fall back to the plans top (toggle sits just above it)
            ty = m["plansY"] if m["toggleHidden"] else m["toggleY"]
            if ty > 1240: fails.append("toggle/plans y %s > 1240" % ty)
        pg.close()
    b.close()
srv.shutdown()
if fails:
    print("FAIL", fails); sys.exit(1)
print("OK")
