"""Fetch one Frontier booking URL with a Chrome TLS fingerprint (curl_cffi).

Frontier's DataDome bot protection 406-blocks IPs whose TLS handshake looks
like Node/requests after a handful of searches; impersonating Chrome is what
the LetsFG Frontier connector did. Fresh session per call, so concurrent
searches never share server-side search state.

Usage: python frontier_fetch.py <url>   ->  prints {"status": int, "body": str}
"""
import json
import sys

from curl_cffi import requests

url = sys.argv[1]
session = requests.Session(impersonate="chrome")
try:
    res = session.get(url, timeout=30, allow_redirects=True,
                      headers={"Referer": "https://www.flyfrontier.com/"})
    out = {"status": res.status_code, "body": res.text}
except Exception as e:  # network / TLS failure
    out = {"status": 0, "body": "", "error": str(e)}
sys.stdout.write(json.dumps(out))
