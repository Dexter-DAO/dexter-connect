'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { ACCOUNT_IDENTITY_API_PATH, prfEnabledFrom, signOutAccountIdentity, type AccountIdentityResult } from './accountIdentity';
import {
  sessionForgottenHook, sessionTransport, storageName, storageNamespace, warnSessionTokenIgnored, type DexterSessionForgotten,
} from './storageNamespace';
import { listenForOtherPasskey, samePasskey } from './otherPasskey';
import { DEXTER_API_BASE } from './trust';

/**
 * The browser's Dexter Account sign-in. One store per page: every component
 * that reads it sees the same sign-in. Only the session token is kept, in
 * sessionStorage, and it is checked with Dexter before it is used again.
 *
 * With `sessionTransport: 'cookie'` Dexter keeps the session in a cookie this
 * page cannot read. Nothing is stored here, and a token an earlier page stored
 * in this tab is deleted unread when the store starts and never sent: at load
 * the store asks Dexter who is signed in with the cookie alone, and a sign-in
 * or sign-out here tells the browser's other tabs, with a ping that carries
 * nothing, to ask again.
 */
/** The session token's sessionStorage key when no storage namespace is set (storageNamespace.ts). */
export const ACCOUNT_SESSION_STORAGE_KEY = 'dexter.account.credential-session.v1';
const SESSION_KEY = ACCOUNT_SESSION_STORAGE_KEY;
/** The passkey id of the stored token's sign-in, beside it in the same tab's sessionStorage (C12). */
const SESSION_PASSKEY_KEY = 'dexter.account.credential-session-passkey.v1';
/** The other tabs' channel when no storage namespace is set (storageNamespace.ts). */
const CHANNEL_NAME = 'dexter.account.session-changed.v1';
/** Becoming visible asks Dexter again at most this often. */
const VISIBLE_RECHECK_MS = 30_000;
/** At load, until a definite answer: ask again after these waits, then every last one, each up to a fifth longer. */
const RETRY_WAITS_MS = [1_000, 2_000, 5_000, 15_000, 30_000] as const;
const sessionEndpoint = () => `${DEXTER_API_BASE}${ACCOUNT_IDENTITY_API_PATH}/session`;

type Snapshot = {
  readonly identity: AccountIdentityResult | null;
  readonly loading: boolean;
  /** Still loading, and Dexter has not answered `UNREACHABLE_AFTER` asks in a row (either mode). */
  readonly unreachable: boolean;
};
const initial: Snapshot = Object.freeze({ identity: null, loading: true, unreachable: false });
/** At load: after this many unanswered asks (the first and three retries) the store says Dexter cannot be reached. */
const UNREACHABLE_AFTER = 4;
let state: Snapshot = initial;
let generation = 0;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
/** Cookie sessions only: the other tabs' channel (null where the browser has none), and when Dexter was last asked. */
let following = false;
let channel: BroadcastChannel | null = null;
let lastAsked = -Infinity;
/** One ask at a time; a ping (cookie sessions) during one asks again once it settles. */
let asking = false;
let askAgain = false;
/** The ask in flight, or the last one, for a caller that waits for the asking to settle (`askWhoseSession`). */
let lastAsk: Promise<void> = Promise.resolve();
/** The next ask while the first definite answer is still awaited, and how many asks went unanswered before it. */
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retries = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    // No reader left: stop asking, and with it the unreachable state. A reader that comes back asks again (restore).
    if (listeners.size === 0) {
      stopRetrying();
      if (state.unreachable) state = { ...state, unreachable: false };
    }
  };
}
function stopRetrying() {
  clearTimeout(retryTimer);
  retryTimer = undefined;
  retries = 0;
}
function setState(next: Snapshot) {
  state = next;
  for (const listener of listeners) listener();
}
/**
 * Keep the session token, and beside it its sign-in's passkey id (C12: a token refused at load can then say whose it
 * was; a passkey id is not a secret: it names a public key, and the session answer already gives it to the page).
 * Both are written and removed together.
 */
function save(token: string | null, credentialId?: string) {
  try {
    if (token) {
      sessionStorage.setItem(storageName(SESSION_KEY), token);
      if (credentialId) sessionStorage.setItem(storageName(SESSION_PASSKEY_KEY), credentialId);
      else sessionStorage.removeItem(storageName(SESSION_PASSKEY_KEY));
    } else {
      sessionStorage.removeItem(storageName(SESSION_KEY));
      sessionStorage.removeItem(storageName(SESSION_PASSKEY_KEY));
    }
  } catch { /* In private browsing the current page still works. */ }
}

/** Inside the app's onSessionForgotten: a hook that clears the session itself is not called again (C8). */
let tellingForgotten = false;
/** Tell the app, before anything changes, whose session is being forgotten and how. Never stops the ending. */
function tellForgotten(credentialId: string, reason: DexterSessionForgotten['reason']) {
  const hook = sessionForgottenHook();
  if (!hook || tellingForgotten) return;
  tellingForgotten = true;
  try { hook(Object.freeze({ credentialId, reason })); } catch { /* The app's own; the ending goes on. */ }
  finally { tellingForgotten = false; }
}

/**
 * With no sign-in held: the passkey id of a token this tab stored, when a token is stored and its id beside it. Only a
 * token tab still loading can have one (a cookie tab removes a stored token unread at its start). A token with no id
 * beside it (written by an older connect) says nobody's: null.
 */
function storedSessionPasskey(): string | null {
  try {
    if (!state.loading || sessionTransport() === 'cookie' || !sessionStorage.getItem(storageName(SESSION_KEY))) return null;
    return sessionStorage.getItem(storageName(SESSION_PASSKEY_KEY)) || null;
  } catch { return null; }
}

/**
 * Forget the sign-in here, telling no one but the app's onSessionForgotten, first, with whose session it was (C12):
 * the one held, else the passkey of a stored token. Nothing ended for a tab that never had a session it knew of.
 */
function forget() {
  const ended = state.identity?.credential.credentialId ?? storedSessionPasskey();
  if (ended) tellForgotten(ended, 'ended');
  generation++;
  clearTimeout(expiryTimer);
  stopRetrying();
  askAgain = false;
  save(null);
  setState({ identity: null, loading: false, unreachable: false });
}

/** Keep a sign-in here, telling no one. False when it has already expired: it is then forgotten. */
function keep(result: AccountIdentityResult): boolean {
  // A request-specific proof belongs only to the active review, never to the site's shared session.
  const identity: AccountIdentityResult = {
    profile: result.profile, credential: result.credential, session: result.session,
  };
  const remaining = identity.session.expiresAt * 1000 - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) { forget(); return false; }
  // A sign-in that replaces another passkey's ends that one (C8).
  const held = state.identity;
  if (held && !samePasskey(held.credential.credentialId, identity.credential.credentialId)) tellForgotten(held.credential.credentialId, 'replaced');
  generation++;
  clearTimeout(expiryTimer);
  stopRetrying();
  askAgain = false;
  // A cookie session is never stored; a token this tab kept from an earlier sign-in is stale and goes. With the session
  // cookie setting nothing is written at all: a stored token is never read back there (`restore`), so a Bearer session
  // the page accepted is held in memory only, for this page.
  save('accessToken' in identity.session && sessionTransport() !== 'cookie' ? identity.session.accessToken : null,
    identity.credential.credentialId);
  setState({ identity, loading: false, unreachable: false });
  const scheduleExpiry = () => {
    const left = identity.session.expiresAt * 1000 - Date.now();
    if (left <= 0) { forget(); return; }
    expiryTimer = setTimeout(scheduleExpiry, Math.min(left, 2_147_483_647));
  };
  scheduleExpiry();
  return true;
}

/** Forget the sign-in on this device only, without telling Dexter. With cookie sessions the other tabs ask again. */
function clear() {
  forget();
  announce();
}

/** Keep a sign-in from Sign in or Create. With cookie sessions the other tabs ask again. */
function accept(result: AccountIdentityResult) {
  if (keep(result)) announce();
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Cookie sessions only: open the other tabs' channel and listen for becoming visible. Once per page, never on the server. */
function follow() {
  if (following || typeof window === 'undefined') return;
  following = true;
  try {
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel(storageName(CHANNEL_NAME));
      // Only `{ v: 1, ns }` for this page's namespace, and nothing else, makes the tab ask. It posts nothing back.
      channel.onmessage = event => {
        const data: unknown = event.data;
        if (record(data) && Object.keys(data).length === 2 && data.v === 1 && data.ns === storageNamespace()) askAfterPing();
      };
    }
  } catch { channel = null; /* Without the channel, becoming visible still asks. */ }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
}

function onVisible() {
  if (document.visibilityState !== 'visible') return;
  // While the first answer is still awaited, becoming visible asks at once; after that, at most every 30 seconds.
  if (!state.loading && Date.now() - lastAsked < VISIBLE_RECHECK_MS) return;
  askIfIdle();
}

/** Ask unless an ask is already in flight: its answer will do. */
function askIfIdle() {
  if (!asking) void ask();
}

/**
 * A ping says the sign-in changed after anything already asked: an ask in flight is stale, so its answer is ignored
 * and the store asks once more when it settles. Never two asks at once.
 */
function askAfterPing() {
  if (!asking) { void ask(); return; }
  generation++;
  askAgain = true;
}

/**
 * @internal C15, C16: Dexter just answered this browser's cookie as another passkey's than `credentialId`: ask whose
 * session it is, so the tab follows, or signs out. True when the store still, or again, holds that passkey's cookie
 * sign-in once the asking has settled (also when no answer came: the tab then stays as it is). Asks nothing for a
 * sign-in this store does not hold by cookie.
 */
export async function askWhoseSession(credentialId: string): Promise<boolean> {
  const holds = () => sessionTransport() === 'cookie' && state.identity !== null && 'transport' in state.identity.session
    && samePasskey(state.identity.credential.credentialId, credentialId);
  if (!holds()) return false;
  askAfterPing();
  while (asking) await lastAsk;
  return holds();
}
listenForOtherPasskey(askWhoseSession);

/** At load with no definite answer (the cookie ask's, or a stored token's restore's): ask again on the backoff. */
function askLater() {
  const wait = RETRY_WAITS_MS[Math.min(retries, RETRY_WAITS_MS.length - 1)];
  retries++;
  // The fourth miss: say so beside the checking state, and keep asking.
  if (retries >= UNREACHABLE_AFTER && state.loading && !state.unreachable) setState({ ...state, unreachable: true });
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => { retryTimer = undefined; if (state.loading) askIfIdle(); }, wait + Math.random() * wait / 5);
}

/** Tell the browser's other tabs that the sign-in changed here: a ping that carries nothing, so they ask Dexter. */
function announce() {
  if (sessionTransport() !== 'cookie') return;
  follow();
  try { channel?.postMessage({ v: 1, ns: storageNamespace() }); } catch { /* Their next visible moment asks. */ }
}

/**
 * Dexter's answer to the session check, read with the same checks as always (`body` is the parsed JSON, checked
 * field by field). `token` is null for a cookie session.
 */
function sessionAnswer(body: any, token: string | null): AccountIdentityResult | null {
  if (body?.profile !== 'account-identity-v1' || !Number.isSafeInteger(body.expiresAt)
    || typeof body.credential?.userHandle !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(body.credential.userHandle)
    || typeof body.credential?.credentialId !== 'string' || !/^[A-Za-z0-9_-]{1,1400}$/.test(body.credential.credentialId)
    || typeof body.credential?.publicKey !== 'string' || !/^[A-Za-z0-9+/]{44}$/.test(body.credential.publicKey)) {
    return null;
  }
  const expiresIn = body.expiresAt - Math.floor(Date.now() / 1000);
  return { profile: body.profile, credential: {
    userHandle: body.credential.userHandle, credentialId: body.credential.credentialId, publicKey: body.credential.publicKey,
    prfEnabled: prfEnabledFrom(body.credential.prfEnabled),
  }, session: token === null ? { transport: 'cookie', expiresAt: body.expiresAt, expiresIn }
    : { tokenType: 'Bearer', accessToken: token, expiresAt: body.expiresAt, expiresIn } };
}

/** The same cookie session: the same passkey and the same expiry. */
function sameCookieSession(held: AccountIdentityResult | null, next: AccountIdentityResult): boolean {
  return held !== null && 'transport' in held.session && held.session.expiresAt === next.session.expiresAt
    && held.credential.userHandle === next.credential.userHandle && samePasskey(held.credential.credentialId, next.credential.credentialId)
    && held.credential.publicKey === next.credential.publicKey && held.credential.prfEnabled === next.credential.prfEnabled;
}

/**
 * Ask Dexter who is signed in. One ask at a time; a ping during one asks again once it settles. Without the session
 * cookie this is the stored token's restore (`restoreFromStorage`). With it, the cookie alone, and never a stored token:
 * one an earlier page stored was deleted unread when the store started (`restore`). Signed out is shown only on a
 * definite answer, a 401 (the endpoint's only answer for no session). A well-formed session signs in, replacing what
 * this tab holds, expiry included. Anything else (no answer, a time-out, a server error, a success connect cannot read)
 * says nothing: at load the tab stays loading and asks again on the backoff; later, the tab stays as it is. At load a
 * 401 signs out; later it signs a cookie session out, and a Bearer session this page accepted is not the cookie's to
 * end. A sign-in or sign-out here wins (the generation).
 */
function ask(): Promise<void> {
  return lastAsk = askNow();
}

async function askNow(): Promise<void> {
  asking = true;
  const attempt = ++generation;
  lastAsked = Date.now();
  // With the session cookie, the cookie ask alone; without it, the stored token's restore.
  try { await (sessionTransport() === 'cookie' ? askOnce(attempt) : restoreFromStorage(attempt)); }
  finally {
    asking = false;
    if (askAgain) { askAgain = false; void ask(); }
  }
}

async function askOnce(attempt: number): Promise<void> {
  let response: Response | null = null;
  try {
    response = await fetch(sessionEndpoint(), {
      credentials: 'include', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(10_000),
    });
  } catch { response = null; }
  if (generation !== attempt) return;
  if (response?.status === 401) {
    // Signed out: at load, and later for a cookie session. A Bearer session this page accepted is not the cookie's to end.
    if (state.loading || (state.identity && 'transport' in state.identity.session)) forget();
    return;
  }
  let identity: AccountIdentityResult | null = null;
  if (response?.ok) {
    try {
      const body: unknown = await response.json();
      // A token here is a server fault: `sessionAnswer` reads only the identity and the expiry, so it is never kept.
      if (record(body) && (body.accessToken !== undefined || (record(body.session) && body.session.accessToken !== undefined))) {
        warnSessionTokenIgnored(`${ACCOUNT_IDENTITY_API_PATH}/session`);
      }
      identity = sessionAnswer(body, null);
    } catch { identity = null; }
  }
  if (generation !== attempt) return;
  if (identity) {
    // The same session again is kept as it is; any other answer replaces it and sets the expiry timer again.
    if (!sameCookieSession(state.identity, identity)) keep(identity);
    return;
  }
  if (state.loading) askLater();
}

/**
 * The restore from this tab's stored token, only without the session cookie (with it a stored token is never read).
 * With nothing stored the tab is signed out at once. With a token it ends one of three ways: Dexter confirms it
 * (signed in on it); a 401 (the token is forgotten: signed out);
 * anything else (no answer, a server error, a body connect cannot read): the token is kept, the tab stays checking and
 * asks again on the backoff, and is unreachable after the fourth miss. Only a 401 says signed out.
 */
async function restoreFromStorage(attempt: number) {
  let token: string | null = null;
  try { token = sessionStorage.getItem(storageName(SESSION_KEY)); } catch { /* Storage may be unavailable. */ }
  if (!token) { setState({ identity: null, loading: false, unreachable: false }); return; }
  let identity: AccountIdentityResult | null = null;
  try {
    const response = await fetch(sessionEndpoint(), {
      headers: { Authorization: 'Bearer ' + token }, credentials: 'omit', redirect: 'error',
      cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10_000),
    });
    if (generation !== attempt) return;
    if (response.status === 401) { forget(); return; }
    if (response.ok) identity = sessionAnswer(await response.json(), token);
  } catch { identity = null; }
  if (generation !== attempt) return;
  if (identity) { keep(identity); return; }
  if (state.loading) askLater();
}

async function restore() {
  if (state === initial && generation === 0) {
    // With the session cookie, a token an earlier page stored in this tab is deleted unread before anything is asked.
    if (sessionTransport() === 'cookie') { save(null); follow(); }
    return ask();
  }
  // A reader that comes back while the first definite answer is still awaited, and nothing is scheduled, asks.
  if (generation !== 0 && state.loading && retryTimer === undefined) askIfIdle();
}

/**
 * Sign out of this device: the session ends on Dexter's servers, then this
 * device forgets it. A server that can't be reached doesn't keep anyone
 * signed in here. A cookie session is the exception: only Dexter can end it
 * and clear its cookie, so when that couldn't be done this throws and the tab
 * stays signed in, to try again.
 */
async function signOut() {
  const identity = state.identity;
  if (identity && 'transport' in identity.session) {
    try { await signOutAccountIdentity({ identity }); }
    catch (cause) {
      // Without the setting connect never sends a cookie session, so there is nothing to end from here.
      if ((cause as { code?: string } | null)?.code !== 'account_session_required') throw cause;
    }
  } else if (identity) {
    await signOutAccountIdentity({ identity }).catch(() => undefined);
  }
  // C18: Dexter said the browser is now another person's, and the tab followed: that sign-in is not ended here.
  if (identity && state.identity && !samePasskey(state.identity.credential.credentialId, identity.credential.credentialId)) return;
  clear();
}

/**
 * Sign out every device using this Account: every session of the passkey
 * ends on Dexter's servers. Throws when that couldn't be done, and this
 * device stays signed in so it can try again. A session the API no longer
 * accepts is already over, so this device forgets it.
 */
async function signOutEverywhere() {
  const identity = state.identity;
  if (!identity) return;
  try {
    await signOutAccountIdentity({ identity, everywhere: true });
  } catch (cause) {
    const code = (cause as { code?: string } | null)?.code;
    if (code !== 'unauthorized' && code !== 'http_401' && code !== 'account_session_expired') throw cause;
  }
  clear();
}

export interface DexterAccountSessionState {
  /** The signed-in Dexter Account, or null when signed out or still checking. */
  readonly identity: AccountIdentityResult | null;
  /**
   * True until Dexter has answered definitely: a session, or a 401. While no answer comes the store keeps asking and
   * this stays true; a stored token is kept meanwhile. With nothing stored and no session cookie setting, false at once.
   */
  readonly loading: boolean;
  /**
   * Still `loading`, and the first four asks at load went unanswered (either mode). The store keeps asking; a page can
   * offer Sign in meanwhile. False the moment Dexter answers, the person signs in or out, or no reader is left. Never
   * true when `loading` is false.
   */
  readonly unreachable: boolean;
  /** Keep a sign-in from Sign in or Create. Ends itself when the session expires. */
  readonly accept: (identity: AccountIdentityResult) => void;
  /**
   * Forget the sign-in on this device only, without telling Dexter. A cookie session is forgotten in this page only,
   * until the page next asks Dexter (the next load, a sign-in or sign-out in another tab, or becoming visible);
   * `signOut` is what ends it.
   */
  readonly clear: () => void;
  /** End this session on Dexter's servers, then forget it here. For a cookie session, throws when that couldn't be done. */
  readonly signOut: () => Promise<void>;
  /** End every session of this passkey on Dexter's servers. Throws when that couldn't be done. */
  readonly signOutEverywhere: () => Promise<void>;
}

const actions = { accept, clear, signOut, signOutEverywhere };

/** @internal Subscribe without restoring: a host that passes its own sign-in never reads storage. */
export function useAccountSessionStore(restoreSaved: boolean): DexterAccountSessionState {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => initial);
  useEffect(() => { if (restoreSaved) void restore(); }, [restoreSaved]);
  return { ...snapshot, ...actions };
}

/** @internal The current sign-in, outside React. */
export function currentAccountSession(): AccountIdentityResult | null {
  return state.identity;
}

/** @internal Forget the session, as the store's own `clear`. */
export const clearAccountSession = clear;
/** @internal Keep a sign-in, as the store's own `accept`. */
export const acceptAccountSession = accept;

/**
 * The Dexter Account sign-in for this browser tab. The first reader restores a
 * saved sign-in after Dexter confirms it is still good. This identifies the
 * person to the website; work and payments run their own authority checks.
 * With `sessionTransport: 'cookie'` the sign-in is the browser's: the first
 * reader asks Dexter, and every tab follows a sign-in or sign-out in another.
 */
export function useDexterAccountSession(): DexterAccountSessionState {
  return useAccountSessionStore(true);
}

/** @internal Tests only: forget everything this module remembers. */
export function resetAccountSessionForTests() {
  generation = 0;
  clearTimeout(expiryTimer);
  state = initial;
  channel?.close();
  channel = null;
  if (following && typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  following = false;
  lastAsked = -Infinity;
  stopRetrying();
  asking = false;
  askAgain = false;
}
