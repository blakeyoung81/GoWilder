"""Fetch one Frontier booking URL with a Chrome TLS fingerprint (curl_cffi).

Frontier's DataDome bot protection 406-blocks IPs whose TLS handshake looks
like Node/requests after a handful of searches; impersonating Chrome is what
the LetsFG Frontier connector did. Fresh session per call, so concurrent
searches never share server-side search state.

If data/frontier-session.json exists (see frontier_import_session.py), its
cookies are sent so Frontier prices fares for that signed-in account (GoWild
pass prices). Signed-in searches share one server-side session, so they are
serialized with a file lock, and refreshed cookies are written back.

Usage: python frontier_fetch.py <url> [proxy]   ->  prints {"status": int, "body": str, "signedIn": bool|null}
"""
import fcntl
import json
import os
import sys

from curl_cffi import requests

SESSION_FILE = os.environ.get('FRONTIER_SESSION_FILE') or os.path.join(
    os.path.dirname(__file__), '..', 'data', 'frontier-session.json')

url = sys.argv[1]
proxy = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "direct" else None
session = requests.Session(impersonate="chrome", proxy=proxy)

saved = None
lock = None
if os.path.exists(SESSION_FILE):
    lock = open(SESSION_FILE + '.lock', 'w')
    fcntl.flock(lock, fcntl.LOCK_EX)
    with open(SESSION_FILE) as f:
        saved = json.load(f)
    for c in saved.get('cookies', []):
        session.cookies.set(c['name'], c['value'], domain=c['domain'], path=c.get('path') or '/')

try:
    res = session.get(url, timeout=30, allow_redirects=True,
                      headers={"Referer": "https://www.flyfrontier.com/"})
    out = {"status": res.status_code, "body": res.text}
    if saved is not None:
        out["signedIn"] = '"isLoggedIn":true' in res.text
        cookies = {(c['name'], c['domain']): c for c in saved.get('cookies', [])}
        for c in session.cookies.jar:
            cookies[(c.name, c.domain)] = {'name': c.name, 'value': c.value, 'domain': c.domain, 'path': c.path or '/'}
        tmp = SESSION_FILE + '.tmp'
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            json.dump({'cookies': list(cookies.values())}, f)
        os.replace(tmp, SESSION_FILE)
except Exception as e:  # network / TLS failure
    out = {"status": 0, "body": "", "error": str(e)}
finally:
    if lock:
        fcntl.flock(lock, fcntl.LOCK_UN)
sys.stdout.write(json.dumps(out))
