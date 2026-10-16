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

let configPromise = null;
const LOCAL_SESSION = { access_token: null, user: { email: 'local@localhost' } };
async function isAuthDisabled() {
    configPromise = configPromise || getConfig().catch(() => ({}));
    return !!(await configPromise).authDisabled;
}

async function getClient() {
    if (supabase) return supabase;
    const { supabaseUrl, supabaseAnonKey } = await (configPromise = configPromise || getConfig());
    if (!supabaseUrl || !supabaseAnonKey) {
        throw new Error('Sign-in is not configured yet.');
    }
    supabase = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: true, autoRefreshToken: true },
    });
    return supabase;
}

async function getSession() {
    if (await isAuthDisabled()) return LOCAL_SESSION;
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
          <span>Go Wild Flight Finder</span>
        </div>
        <h2 id="auth-modal-title" class="auth-modal__title">Sign in to search</h2>
        <p class="auth-modal__sub">Free to browse fares. Takes ten seconds.</p>
        <button type="button" class="auth-modal__oauth" data-provider="google">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.9c1.7-1.57 2.68-3.87 2.68-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.9-2.26c-.8.54-1.83.86-3.06.86-2.35 0-4.34-1.59-5.05-3.72H.95v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.95 10.7A5.4 5.4 0 0 1 3.66 9c0-.59.1-1.17.29-1.7V4.97H.95A9 9 0 0 0 0 9c0 1.45.35 2.83.95 4.03l3-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.51.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .95 4.97l3 2.33C4.66 5.17 6.65 3.58 9 3.58z"/></svg>
          <span>Continue with Google</span>
        </button>
        <div class="auth-modal__divider"><span>or</span></div>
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
    const oauthBtn = wrap.querySelector('.auth-modal__oauth');
    let mode = 'signin';

    oauthBtn.addEventListener('click', async () => {
        errorEl.hidden = true;
        noticeEl.hidden = true;
        oauthBtn.disabled = true;
        try {
            const client = await getClient();
            // Full-page redirect to Google, then back here — supabase-js
            // detects the OAuth tokens in the return URL automatically
            // (detectSessionInUrl defaults to true) and fires
            // onAuthStateChange, so no extra handling is needed on return.
            const { error } = await client.auth.signInWithOAuth({
                provider: 'google',
                options: { redirectTo: window.location.href },
            });
            if (error) throw error;
        } catch (err) {
            errorEl.textContent = err.message || 'Could not start Google sign-in — try again.';
            errorEl.hidden = false;
            oauthBtn.disabled = false;
        }
    });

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
          <span>Go Wild Flight Finder</span>
        </div>
        <h2 class="auth-modal__title">Sign-in unavailable</h2>
        <p class="auth-modal__sub">${message || 'Something is misconfigured — please try again shortly.'}</p>
      </div>`;
    wrap.classList.add('is-open');
}

function showGate(errorMessage) {
    const wrap = buildModal();
    wrap.classList.add('is-open');
    if (errorMessage) {
        const errorEl = wrap.querySelector('.auth-modal__error');
        errorEl.textContent = errorMessage;
        errorEl.hidden = false;
    }
    if (!sessionPromise) {
        sessionPromise = new Promise(resolve => { resolveGate = resolve; });
    }
    return sessionPromise;
}

/**
 * Supabase appends ?error=&error_code=&error_description= to the redirect
 * URL when an OAuth callback fails (e.g. bad_oauth_state if the flow sat
 * open too long). Left unhandled, the user just sees the generic sign-in
 * modal with no explanation, AND the stale error/token debris stays in the
 * URL — polluting the redirectTo of the next attempt. Surface the reason
 * and clean the URL so a retry starts fresh.
 */
function consumeOAuthError() {
    const params = new URLSearchParams(window.location.search);
    const errorCode = params.get('error_code');
    const errorDescription = params.get('error_description');
    if (!errorCode && !params.get('error')) return null;

    history.replaceState(null, '', window.location.pathname);

    if (errorCode === 'bad_oauth_state') {
        return 'That Google sign-in link expired before you finished — click "Continue with Google" again.';
    }
    return (errorDescription ? errorDescription.replace(/\+/g, ' ') : null) || 'Google sign-in didn\'t complete — try again.';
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

let latestAccessToken = null;

function wrapEventSource() {
    if (!window.EventSource || window.EventSource.__gwWrapped) return;
    const NativeEventSource = window.EventSource;
    function AuthedEventSource(url, eventSourceInitDict) {
        let finalUrl = String(url || '');
        const isApi = finalUrl.startsWith('/api/') || /^https?:\/\/[^/]+\/api\//.test(finalUrl);
        if (isApi && latestAccessToken && !/[?&]token=/.test(finalUrl)) {
            finalUrl += (finalUrl.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(latestAccessToken);
        }
        return new NativeEventSource(finalUrl, eventSourceInitDict);
    }
    AuthedEventSource.prototype = NativeEventSource.prototype;
    AuthedEventSource.CONNECTING = NativeEventSource.CONNECTING;
    AuthedEventSource.OPEN = NativeEventSource.OPEN;
    AuthedEventSource.CLOSED = NativeEventSource.CLOSED;
    AuthedEventSource.__gwWrapped = true;
    window.EventSource = AuthedEventSource;
}

function wrapFetch() {
    if (window.fetch.__gwWrapped) return;
    const original = window.fetch.bind(window);
    const wrapped = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const isApi = url.startsWith('/api/') || /^https?:\/\/[^/]+\/api\//.test(url);
        const skip = url.startsWith('/api/config') || url.startsWith('/api/webhooks/');
        if (isApi && !skip) {
            const disabled = await isAuthDisabled().catch(() => false);
            if (!disabled) {
                let token = await getAccessToken().catch(() => null);
                if (!token) {
                    const sess = await requireSession().catch(() => null);
                    token = sess ? sess.access_token : null;
                }
                if (token) {
                    latestAccessToken = token;
                    init = { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } };
                }
            }
        }
        const res = await original(input, init);
        if (isApi && !skip && res.status === 401) {
            sessionPromise = null;
            latestAccessToken = null;
            updateNavUI(null);
            notifyChange(null);
            getClient().then(c => c.auth.signOut()).catch(() => {});
            showGate();
        }
        return res;
    };
    wrapped.__gwWrapped = true;
    window.fetch = wrapped;
}

// Wrap fetch and EventSource immediately so inline scripts never fire unauthenticated /api/* calls
wrapFetch();
wrapEventSource();

async function init() {
    if (await isAuthDisabled()) {
        updateNavUI(LOCAL_SESSION);
        notifyChange(LOCAL_SESSION);
        return;
    }
    const oauthError = consumeOAuthError();
    try {
        const client = await getClient();
        const session = await getSession();
        latestAccessToken = session ? session.access_token : null;
        updateNavUI(session);
        if (!session) showGate(oauthError);
        else notifyChange(session);

        client.auth.onAuthStateChange((_event, session) => {
            latestAccessToken = session ? session.access_token : null;
            updateNavUI(session);
            notifyChange(session);
            if (session && modalEl) modalEl.classList.remove('is-open');
            if (!session) showGate();
        });
    } catch (err) {
        console.error('Go Wild Flight Finder auth failed to initialize:', err.message);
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
