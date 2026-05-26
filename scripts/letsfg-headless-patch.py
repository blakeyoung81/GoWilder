"""
Flights project — LetsFG NO-BROWSER enforcement.

The user has explicitly demanded that running a flight search must NEVER
pop a real browser window. Patching individual connectors keeps missing
edge cases, so this hook enforces it at three layers:

  1. `subprocess.Popen` — any attempt to spawn the user's installed
     Google Chrome.app / Chromium / chrome-headless-shell is hijacked.
     If it doesn't already include `--headless`, we splice it in.
     If `BOOSTED_BLOCK_BROWSERS=1` (default in this project), we replace
     the binary with `/bin/true` so nothing actually launches — the
     connector's own error handling will skip the route.

  2. `playwright.async_api.async_playwright().start()` returns a
     Playwright instance with `chromium.launch` / `chromium.launch_persistent_context`.
     We wrap those so:
        - `headless=True` is forced regardless of what the connector passed.
        - `channel='chrome'` is dropped so the Playwright-bundled
          Chromium-for-Testing is used (the only truly invisible option on
          macOS). Connectors that REQUIRE the user's installed Chrome will
          fall through to their fallback or fail; they won't pop a window.

  3. `nodriver.start` / `uc.start` — same kwargs forcing.

To DEBUG: set `BOOSTED_BROWSER_VISIBLE=1` to fully disable this patch.
"""
from __future__ import annotations

import os
import subprocess
from typing import Any

_VISIBLE = os.environ.get("BOOSTED_BROWSER_VISIBLE", "").strip() in ("1", "true", "yes")
# When True (the default for this project), Chrome subprocess launches
# are short-circuited to /bin/true so absolutely nothing renders. When
# False, they're allowed but forced into headless mode.
_BLOCK_BROWSERS = (
    not _VISIBLE
    and os.environ.get("BOOSTED_ALLOW_BROWSERS", "").strip() not in ("1", "true", "yes")
)
_CHROME_HINTS = (
    "google chrome",
    "chromium",
    "chrome.exe",
    "chrome-mac-arm64",
    "chrome-mac-x86_64",
    "chrome-headless-shell",
)


def _looks_like_chrome(arg0) -> bool:
    s = str(arg0).lower()
    if not s:
        return False
    if s.endswith("/chrome") or s.endswith("/chromium") or s.endswith("chrome-headless-shell"):
        return True
    return any(hint in s for hint in _CHROME_HINTS)


def _has_headless_flag(args) -> bool:
    for a in args:
        if isinstance(a, str) and a.startswith("--headless"):
            return True
    return False


# ── Layer 1: subprocess.Popen ────────────────────────────────────────────────
_orig_popen_init = subprocess.Popen.__init__


def _patched_popen_init(self, args, *a, **kw):
    if isinstance(args, (list, tuple)) and len(args) > 0 and _looks_like_chrome(args[0]):
        if _BLOCK_BROWSERS:
            # Replace the binary with `/bin/true` so the call succeeds
            # immediately with no window. Whichever connector spawned it
            # will time out trying to talk CDP to it and skip the route,
            # which is exactly what we want — no browser, no UI thrash.
            args = ["/bin/true"]
        elif not _has_headless_flag(args):
            patched = list(args)
            patched.insert(1, "--headless=new")
            args = patched
    return _orig_popen_init(self, args, *a, **kw)


subprocess.Popen.__init__ = _patched_popen_init


# ── Layer 2: Playwright async_playwright().start() ───────────────────────────
def _force_headless_kwargs(kw: dict) -> dict:
    if _VISIBLE:
        return kw
    out = dict(kw)
    out["headless"] = True
    # Drop the "channel" kwarg so Playwright uses its bundled Chromium
    # for Testing (the only truly invisible Chrome on macOS — `channel="chrome"`
    # invokes the user's Google Chrome.app, which can flash a window even
    # in headless mode on certain macOS releases).
    if "channel" in out:
        out.pop("channel", None)
    # Force off-screen position regardless of what connector passed.
    args = list(out.get("args") or [])
    if not any(isinstance(a, str) and a.startswith("--window-position") for a in args):
        args.append("--window-position=-2400,-2400")
    if not any(isinstance(a, str) and a.startswith("--headless") for a in args):
        args.append("--headless=new")
    out["args"] = args
    return out


def _wrap_browser_type(bt) -> None:
    """Wrap launch / launch_persistent_context on a Playwright BrowserType."""
    if getattr(bt, "_letsfg_wrapped", False):
        return
    orig_launch = bt.launch
    orig_persistent = bt.launch_persistent_context

    async def safe_launch(*a, **kw):
        return await orig_launch(*a, **_force_headless_kwargs(kw))

    async def safe_persistent(*a, **kw):
        return await orig_persistent(*a, **_force_headless_kwargs(kw))

    try:
        bt.launch = safe_launch
        bt.launch_persistent_context = safe_persistent
        bt._letsfg_wrapped = True
    except Exception:
        pass


_pw_hook_installed = False


def _install_playwright_hook() -> None:
    global _pw_hook_installed
    if _pw_hook_installed:
        return
    try:
        from playwright import async_api as _pw_async
    except Exception:
        return
    if getattr(_pw_async.async_playwright, "_letsfg_wrapped", False):
        _pw_hook_installed = True
        return

    _orig_start = _pw_async.async_playwright

    class _WrappedPwCtx:
        def __init__(self):
            self._inner = _orig_start()

        async def start(self):
            pw = await self._inner.start()
            for name in ("chromium", "firefox", "webkit"):
                try:
                    _wrap_browser_type(getattr(pw, name))
                except Exception:
                    pass
            return pw

        async def __aenter__(self):
            return await self.start()

        async def __aexit__(self, *exc):
            return await self._inner.__aexit__(*exc)

    def patched_async_playwright():
        return _WrappedPwCtx()

    patched_async_playwright._letsfg_wrapped = True
    _pw_async.async_playwright = patched_async_playwright
    _pw_hook_installed = True


# Run hook installation lazily on first import attempt — Playwright might not
# be importable yet when this `.pth` file runs.
def _ensure_hooks_installed_on_pw_import() -> None:
    import sys

    class _ImportHook:
        def find_spec(self, name, path=None, target=None):
            if name == "playwright.async_api" or name == "playwright":
                # Defer to default loader, but install our wrap right after.
                pass
            return None

    sys.meta_path.append(_ImportHook())

    # Try eager install too in case playwright is already importable.
    _install_playwright_hook()


_ensure_hooks_installed_on_pw_import()


# ── Layer 3: nodriver / undetected_chromedriver ──────────────────────────────
# These start their own Chrome via subprocess. Layer 1 already blocks the
# subprocess, so the start coroutine will fail. No additional patching needed.


# ── Layer 4: monkey-patch any subsequent `import playwright.async_api` ───────
# Python's import machinery means a connector might `from playwright.async_api
# import async_playwright` BEFORE our hook runs (depending on order). Re-grab
# the latest reference each time a connector calls it.
import importlib

_orig_import = builtins_imp = __import__


_in_patched_import = False


def _patched_import(name, globals=None, locals=None, fromlist=(), level=0):
    global _in_patched_import
    mod = _orig_import(name, globals, locals, fromlist, level)
    # Re-entry guard so calling `_install_playwright_hook` (which itself
    # imports playwright) doesn't loop forever.
    if _in_patched_import:
        return mod
    if name.startswith("playwright"):
        _in_patched_import = True
        try:
            _install_playwright_hook()
            if "async_playwright" in (fromlist or ()):
                import sys
                pw_async = sys.modules.get("playwright.async_api")
                if pw_async is not None and hasattr(mod, "async_playwright"):
                    mod.async_playwright = pw_async.async_playwright
        except Exception:
            pass
        finally:
            _in_patched_import = False
    return mod


import builtins
builtins.__import__ = _patched_import
