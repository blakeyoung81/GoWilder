"""Copy your signed-in Frontier session from Chrome into GoWilder.

Sign in to flyfrontier.com (with the GoWild pass account) in your normal
Chrome, then run:

    .venv-letsfg/bin/python scripts/frontier_import_session.py [chrome-profile-dir]

macOS will ask once for access to "Chrome Safe Storage" so the cookies can be
decrypted. They are written to data/frontier-session.json (gitignored), which
scripts/frontier_fetch.py sends with every search so Frontier prices fares as
your account (GoWild pass prices) instead of a signed-out visitor.
"""
import json
import os
import sys

import browser_cookie3

OUT = os.path.join(os.path.dirname(__file__), '..', 'data', 'frontier-session.json')

kwargs = {'domain_name': 'flyfrontier.com'}
if len(sys.argv) > 1:
    kwargs['cookie_file'] = os.path.expanduser(sys.argv[1])
jar = browser_cookie3.chrome(**kwargs)
cookies = [
    {'name': c.name, 'value': c.value, 'domain': c.domain, 'path': c.path or '/'}
    for c in jar
]
if not cookies:
    sys.exit('No flyfrontier.com cookies found in Chrome. Sign in at flyfrontier.com first.')

os.makedirs(os.path.dirname(OUT), exist_ok=True)
fd = os.open(OUT, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, 'w') as f:
    json.dump({'cookies': cookies}, f)
print(f'Saved {len(cookies)} Frontier cookies to data/frontier-session.json')
