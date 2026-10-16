#!/usr/bin/env python3
"""
Client & Chrome token extractor for gowilder.net (premium account).
Uses curl_cffi with Chrome TLS impersonation to bypass Vercel Security Checkpoint.

Commands:
  python3 scripts/gowilder_net_fetch.py session
  python3 scripts/gowilder_net_fetch.py single <ORIGIN> <DEST> <YYYY-MM-DD>
  python3 scripts/gowilder_net_fetch.py inbound <DEST> <YYYY-MM-DD> [MAX_WORKERS]
  python3 scripts/gowilder_net_fetch.py day-trips <ORIGIN> <DEP_DATE> [RET_DATE] [MAX_WORKERS]
  python3 scripts/gowilder_net_fetch.py stream <ORIGIN> <YYYY-MM-DD> [MAX_WORKERS] [--jsonl]
"""

import base64
import glob
import json
import os
import re
import sys
import time
from pathlib import Path
from curl_cffi import requests

ROOT_DIR = Path(__file__).resolve().parent.parent
TOKEN_CACHE_PATH = ROOT_DIR / "data" / "gowilder-net-token.json"
BASE_URL = "https://www.gowilder.net"


def decode_jwt_payload(token: str) -> dict:
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return {}
        payload_b64 = parts[1] + "=" * (-len(parts[1]) % 4)
        return json.loads(base64.urlsafe_b64decode(payload_b64).decode("utf-8", errors="ignore"))
    except Exception:
        return {}


def is_token_valid_locally(token: str) -> bool:
    if not token:
        return False
    payload = decode_jwt_payload(token)
    exp = payload.get("exp")
    if not exp:
        return False
    # Ensure at least 5 minutes remaining
    return float(exp) > (time.time() + 300)


def extract_tokens_from_chrome() -> list[tuple[int, str, dict]]:
    """Scan Chrome/Brave/Arc LevelDB Local Storage files for gowilder.net JWTs."""
    home = os.path.expanduser("~")
    search_globs = [
        f"{home}/Library/Application Support/Google/Chrome/*/Local Storage/leveldb/*",
        f"{home}/Library/Application Support/BraveSoftware/Brave-Browser/*/Local Storage/leveldb/*",
        f"{home}/Library/Application Support/Arc/User Data/*/Local Storage/leveldb/*",
    ]
    jwt_pat = re.compile(rb"eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}")
    candidates = {}

    for pattern in search_globs:
        for path in glob.glob(pattern):
            if not (path.endswith(".ldb") or path.endswith(".log")):
                continue
            try:
                with open(path, "rb") as f:
                    data = f.read()
                if b"gowilder" not in data.lower():
                    continue
                for m in jwt_pat.finditer(data):
                    tok = m.group(0).decode("ascii", errors="ignore")
                    payload = decode_jwt_payload(tok)
                    if payload.get("email") and payload.get("user_id") and payload.get("exp"):
                        exp = int(payload["exp"])
                        if exp > time.time():
                            candidates[tok] = (exp, tok, payload)
            except Exception:
                continue

    ranked = sorted(candidates.values(), key=lambda x: x[0], reverse=True)
    return ranked


def save_token_cache(token: str, payload: dict, user: dict | None = None) -> None:
    try:
        TOKEN_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        obj = {
            "token": token,
            "payload": payload,
            "user": user,
            "updatedAt": int(time.time()),
        }
        TOKEN_CACHE_PATH.write_text(json.dumps(obj, indent=2), encoding="utf-8")
        os.chmod(TOKEN_CACHE_PATH, 0o600)
    except Exception:
        pass


def load_token() -> str | None:
    env_tok = os.environ.get("GOWILDER_NET_TOKEN", "").strip()
    if is_token_valid_locally(env_tok):
        return env_tok

    if TOKEN_CACHE_PATH.exists():
        try:
            cached = json.loads(TOKEN_CACHE_PATH.read_text(encoding="utf-8"))
            tok = cached.get("token", "")
            if is_token_valid_locally(tok):
                return tok
        except Exception:
            pass

    extracted = extract_tokens_from_chrome()
    if extracted:
        _, best_tok, best_payload = extracted[0]
        save_token_cache(best_tok, best_payload)
        return best_tok

    return None


def make_session(token: str | None = None) -> requests.Session:
    s = requests.Session(impersonate="chrome")
    headers = {
        "Accept": "application/json",
        "Referer": f"{BASE_URL}/",
        "Origin": BASE_URL,
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    s.headers.update(headers)
    return s


def cmd_session() -> int:
    token = load_token()
    s = make_session(token)
    r = s.get(f"{BASE_URL}/api/auth/session", timeout=20)
    try:
        data = r.json()
    except Exception:
        data = {"valid": False, "status": r.status_code, "raw": r.text[:300]}

    # If cached token was invalidated server-side, re-extract from Chrome once
    if not data.get("valid"):
        extracted = extract_tokens_from_chrome()
        for _, cand_tok, cand_payload in extracted:
            if cand_tok == token:
                continue
            s2 = make_session(cand_tok)
            r2 = s2.get(f"{BASE_URL}/api/auth/session", timeout=20)
            try:
                d2 = r2.json()
                if d2.get("valid"):
                    save_token_cache(cand_tok, cand_payload, d2.get("user"))
                    data = d2
                    break
            except Exception:
                pass

    print(json.dumps(data))
    return 0


def cmd_single(origin: str, destination: str, date: str) -> int:
    token = load_token()
    s = make_session(token)
    url = f"{BASE_URL}/api/flights/single?origin={origin.upper()}&destination={destination.upper()}&date={date}"
    r = s.get(url, timeout=45)
    if r.status_code == 404:
        print(json.dumps({"status": 200, "flights": [], "source": "noFlights", "origin": origin.upper(), "destination": destination.upper(), "date": date}))
        return 0
    try:
        body = r.json()
    except Exception:
        print(json.dumps({"status": r.status_code, "error": r.text[:400], "flights": []}))
        return 1
    body["status"] = r.status_code
    print(json.dumps(body))
    return 0


def cmd_inbound(destination: str, date: str, max_workers: int = 10) -> int:
    token = load_token()
    s = make_session(token)
    url = f"{BASE_URL}/api/flights/inbound?destination={destination.upper()}&date={date}&max_workers={max_workers}"
    r = s.get(url, timeout=90)
    if r.status_code == 404:
        print(json.dumps({"status": 200, "flights": {}, "source": "noFlights", "destination": destination.upper(), "date": date}))
        return 0
    try:
        body = r.json()
    except Exception:
        print(json.dumps({"status": r.status_code, "error": r.text[:400], "flights": {}}))
        return 1
    body["status"] = r.status_code
    print(json.dumps(body))
    return 0


def cmd_day_trips(origin: str, dep_date: str, ret_date: str | None = None, max_workers: int = 10) -> int:
    token = load_token()
    s = make_session(token)
    url = f"{BASE_URL}/api/flights/day-trips?origin={origin.upper()}&departure_date={dep_date}&max_workers={max_workers}"
    if ret_date and ret_date != dep_date:
        url += f"&return_date={ret_date}"
    r = s.get(url, timeout=90)
    if r.status_code == 404:
        print(json.dumps({"status": 200, "day_trips": {}, "origin": origin.upper(), "departure_date": dep_date}))
        return 0
    try:
        body = r.json()
    except Exception:
        print(json.dumps({"status": r.status_code, "error": r.text[:400], "day_trips": {}}))
        return 1
    body["status"] = r.status_code
    print(json.dumps(body))
    return 0


def cmd_stream(origin: str, date: str, max_workers: int = 5, jsonl: bool = False) -> int:
    token = load_token()
    s = make_session(token)
    s.headers["Accept"] = "text/event-stream"
    url = f"{BASE_URL}/api/flights/search/stream?origin={origin.upper()}&date={date}&max_workers={max_workers}"
    if token:
        url += f"&token={token}"

    r = s.get(url, stream=True, timeout=90)
    if r.status_code != 200:
        err_obj = {"event": "error", "status": r.status_code, "error": f"HTTP {r.status_code}"}
        print(json.dumps(err_obj), flush=True)
        return 1

    destinations = {}
    total_checked = 0
    total_destinations = 0
    total_flights = 0
    current_event = "message"

    try:
        for raw_line in r.iter_lines():
            if raw_line is None:
                continue
            line = raw_line.decode("utf-8", errors="ignore").strip()
            if not line:
                continue
            if line.startswith("event:"):
                current_event = line[6:].strip()
                continue
            if line.startswith("data:"):
                raw_data = line[5:].strip()
                try:
                    payload = json.loads(raw_data)
                except Exception:
                    payload = {"raw": raw_data}

                if jsonl:
                    print(json.dumps({"event": current_event, "data": payload}), flush=True)

                if current_event == "start":
                    total_destinations = payload.get("total_destinations", total_destinations)
                elif current_event == "progress":
                    total_checked = payload.get("completed", total_checked)
                    total_destinations = payload.get("total", total_destinations)
                elif current_event == "flights":
                    dest = payload.get("destination")
                    fls = payload.get("flights") or []
                    if dest and fls:
                        destinations[dest] = fls
                    total_flights = payload.get("total_flights", total_flights)
                elif current_event == "complete":
                    total_checked = payload.get("total_checked", total_checked)
                    total_flights = payload.get("total_flights", total_flights)
                    break
                elif current_event == "error":
                    break
    finally:
        try:
            r.close()
        except Exception:
            pass

    if not jsonl:
        print(
            json.dumps(
                {
                    "status": 200,
                    "origin": origin.upper(),
                    "date": date,
                    "total_checked": total_checked,
                    "total_destinations": len(destinations),
                    "total_flights": total_flights,
                    "destinations": destinations,
                }
            )
        )
    return 0


def main() -> int:
    args = sys.argv[1:]
    if not args:
        print(json.dumps({"error": "Missing command (session|single|inbound|day-trips|stream)"}))
        return 1

    cmd = args[0].lower()
    if cmd == "session":
        return cmd_session()
    if cmd == "single" and len(args) >= 4:
        return cmd_single(args[1], args[2], args[3])
    if cmd == "inbound" and len(args) >= 3:
        workers = int(args[3]) if len(args) >= 4 and args[3].isdigit() else 10
        return cmd_inbound(args[1], args[2], workers)
    if cmd == "day-trips" and len(args) >= 3:
        ret_date = args[3] if len(args) >= 4 and not args[3].isdigit() else None
        workers = int(args[4]) if len(args) >= 5 and args[4].isdigit() else 10
        return cmd_day_trips(args[1], args[2], ret_date, workers)
    if cmd == "stream" and len(args) >= 3:
        jsonl = "--jsonl" in args
        numeric_args = [a for a in args[3:] if a.isdigit()]
        workers = int(numeric_args[0]) if numeric_args else 5
        return cmd_stream(args[1], args[2], workers, jsonl=jsonl)

    print(json.dumps({"error": f"Invalid arguments: {args}"}))
    return 1


if __name__ == "__main__":
    sys.exit(main())
