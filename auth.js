/**
 * Site-wide login gate. Loaded as a module on every page. Shows a blocking
 * sign-in modal until a Supabase session exists, then transparently attaches
 * `Authorization: Bearer <token>` to every /api/* fetch by wrapping the
 * global fetch — this avoids threading auth headers through the dozens of
 * scattered inline fetch() calls each page already has.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

let supabase = null;
let sessionPromise = null;
let modalEl = null;
let resolveGate = null;
const changeListeners = [];

/**
 * Notify pages when the auth state is genuinely known to have changed
 * (sign-in, sign-out, or a cached-but-invalid session getting cleared).
 * A page's own `getSession()` read on load can return a stale session that
 * later fails server-side — subscribing here lets it recover instead of
 * being stuck showing a one-time failure.
 */
function notifyChange(session) {
    changeListeners.forEach(fn => {
        try { fn(session); } catch { /* one bad listener shouldn't break the rest */ }
    });
}

async function getConfig() {
    const res = await fetch('/api/config');
    if (!res.ok) throw new Error('Could not load site config');
    return res.json();
}

async function getClient() {
    if (supabase) return supabase;
    const { supabaseUrl, supabaseAnonKey } = await getConfig();
    if (!supabaseUrl || !supabaseAnonKey) {
        throw new Error('Sign-in is not configured yet.');
    }
    supabase = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: true, autoRefreshToken: true },
    });
    return supabase;
}

async function getSession() {
    const client = await getClient();
    const { data } = await client.auth.getSession();
    return data.session || null;
}

async function getAccessToken() {
    const session = await getSession();
    return session ? session.access_token : null;
}

function emailInitial(email) {
    return (email || '?').trim().charAt(0).toUpperCase();
}

function updateNavUI(session) {
    document.body.classList.toggle('is-authed', !!session);
    const label = session ? session.user.email.split('@')[0] : 'Sign in';
    const avatarChar = session ? emailInitial(session.user.email) : '?';
    document.querySelectorAll('.nav-user .user-profile-btn span').forEach(el => { el.textContent = label; });
    document.querySelectorAll('.nav-user .avatar').forEach(el => { el.textContent = avatarChar; });
}

function buildModal() {
    if (modalEl) return modalEl;
    const wrap = document.createElement('div');
    wrap.className = 'auth-modal-backdrop';
    wrap.innerHTML = `
      <div class="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-modal-title">
        <div class="auth-modal__brand">
          <i class="ph-fill ph-airplane-tilt" aria-hidden="true"></i>
          <span>GoWilder</span>
        </div>
        <h2 id="auth-modal-title" class="auth-modal__title">Sign in to search</h2>
        <p class="auth-modal__sub">Free to browse fares. Takes ten seconds.</p>
        <div class="auth-modal__tabs">
          <button type="button" class="auth-modal__tab is-active" data-mode="signin">Sign in</button>
          <button type="button" class="auth-modal__tab" data-mode="signup">Create account</button>
        </div>
        <form class="auth-modal__form" novalidate>
          <label class="auth-modal__label">Email
            <input type="email" name="email" class="auth-modal__input" autocomplete="email" required>
          </label>
          <label class="auth-modal__label">Password
            <input type="password" name="password" class="auth-modal__input" autocomplete="current-password" minlength="6" required>
          </label>
          <p class="auth-modal__error" hidden></p>
          <p class="auth-modal__notice" hidden></p>
          <button type="submit" class="auth-modal__submit">Sign in</button>
        </form>
      </div>`;
    document.body.appendChild(wrap);
    modalEl = wrap;
    wireModal(wrap);
    return wrap;
}

function wireModal(wrap) {
    const form = wrap.querySelector('form');
    const tabs = wrap.querySelectorAll('.auth-modal__tab');
    const submitBtn = wrap.querySelector('.auth-modal__submit');
    const errorEl = wrap.querySelector('.auth-modal__error');
    const noticeEl = wrap.querySelector('.auth-modal__notice');
    let mode = 'signin';

    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            mode = tab.dataset.mode;
            tabs.forEach(t => t.classList.toggle('is-active', t === tab));
            submitBtn.textContent = mode === 'signin' ? 'Sign in' : 'Create account';
            errorEl.hidden = true;
            noticeEl.hidden = true;
        });
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorEl.hidden = true;
        noticeEl.hidden = true;
        const email = form.email.value.trim();
        const password = form.password.value;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Working…';
        try {
            const client = await getClient();
            const { data, error } = mode === 'signin'
                ? await client.auth.signInWithPassword({ email, password })
                : await client.auth.signUp({ email, password });
            if (error) throw error;
            if (data.session) {
                updateNavUI(data.session);
                wrap.classList.remove('is-open');
                if (resolveGate) { resolveGate(data.session); resolveGate = null; }
            } else {
                noticeEl.textContent = 'Check your email to confirm your account, then sign in.';
                noticeEl.hidden = false;
            }
        } catch (err) {
            errorEl.textContent = err.message || 'Something went wrong — try again.';
            errorEl.hidden = false;
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = mode === 'signin' ? 'Sign in' : 'Create account';
        }
    });
}

/**
 * Blocks the page with a plain message instead of the sign-in form. Used
 * when auth itself is broken (missing Supabase config, network failure,
 * etc.) — the gate must fail CLOSED, never silently grant access just
 * because the auth check errored.
 */
function showConfigError(message) {
    const wrap = document.querySelector('.auth-modal-backdrop') || (() => {
        const el = document.createElement('div');
        el.className = 'auth-modal-backdrop';
        document.body.appendChild(el);
        return el;
    })();
    wrap.innerHTML = `
      <div class="auth-modal" role="alertdialog" aria-modal="true">
        <div class="auth-modal__brand">
          <i class="ph-fill ph-airplane-tilt" aria-hidden="true"></i>
          <span>GoWilder</span>
        </div>
        <h2 class="auth-modal__title">Sign-in unavailable</h2>
        <p class="auth-modal__sub">${message || 'Something is misconfigured — please try again shortly.'}</p>
      </div>`;
    wrap.classList.add('is-open');
}

function showGate() {
    const wrap = buildModal();
    wrap.classList.add('is-open');
    if (!sessionPromise) {
        sessionPromise = new Promise(resolve => { resolveGate = resolve; });
    }
    return sessionPromise;
}

/** Ensures a session exists before proceeding; blocks with the modal if not. */
async function requireSession() {
    let session;
    try {
        session = await getSession();
    } catch (err) {
        showConfigError(err.message);
        return new Promise(() => {}); // never resolves — page stays blocked
    }
    if (session) return session;
    return showGate();
}

async function signOut() {
    const client = await getClient();
    await client.auth.signOut();
    updateNavUI(null);
    window.location.href = '/';
}

function wrapFetch() {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const isApi = url.startsWith('/api/') || /^https?:\/\/[^/]+\/api\//.test(url);
        const skip = url.startsWith('/api/config') || url.startsWith('/api/webhooks/');
        if (isApi && !skip) {
            // If auth itself is broken (bad config, network down), proceed without
            // a token rather than throwing — the server correctly 401s, and the
            // response handler below re-shows the gate.
            const token = await getAccessToken().catch(() => null);
            if (token) {
                init = { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } };
            }
        }
        const res = await original(input, init);
        if (isApi && !skip && res.status === 401) {
            // A locally-cached session just got refused by the server (deleted
            // user, revoked/expired token, etc.) — the nav still shows the stale
            // identity unless we explicitly clear it. Sign out client-side too,
            // or the same invalid session keeps getting reused on every reload.
            sessionPromise = null;
            updateNavUI(null);
            notifyChange(null);
            getClient().then(c => c.auth.signOut()).catch(() => {});
            showGate();
        }
        return res;
    };
}

async function init() {
    wrapFetch();
    try {
        const client = await getClient();
        const session = await getSession();
        updateNavUI(session);
        if (!session) showGate();

        client.auth.onAuthStateChange((_event, session) => {
            updateNavUI(session);
            notifyChange(session);
            if (session && modalEl) modalEl.classList.remove('is-open');
            if (!session) showGate();
        });
    } catch (err) {
        // Auth itself is broken (missing config, network down, etc.) — fail
        // CLOSED. Never let a setup error silently unlock the whole site.
        console.error('GoWilder auth failed to initialize:', err.message);
        showConfigError(err.message);
        return;
    }

    const signOutBtn = document.querySelector('.mobile-drawer__signout');
    if (signOutBtn) {
        signOutBtn.removeAttribute('onclick');
        signOutBtn.addEventListener('click', (e) => { e.preventDefault(); signOut(); });
    }
}

window.GoWilderAuth = {
    getSession, getAccessToken, requireSession, signOut,
    /** Subscribe to auth state changes: fn(session|null). Returns an unsubscribe function. */
    onChange(fn) {
        changeListeners.push(fn);
        return () => {
            const i = changeListeners.indexOf(fn);
            if (i !== -1) changeListeners.splice(i, 1);
        };
    },
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
