'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { ACCOUNT_IDENTITY_API_PATH, prfEnabledFrom, signOutAccountIdentity, type AccountIdentityResult } from './accountIdentity';
import { storageName } from './storageNamespace';
import { DEXTER_API_BASE } from './trust';

/**
 * The browser's Dexter Account sign-in. One store per page: every component
 * that reads it sees the same sign-in. Only the session token is kept, in
 * sessionStorage, and it is checked with Dexter before it is used again.
 */
/** The session token's sessionStorage key when no storage namespace is set (storageNamespace.ts). */
export const ACCOUNT_SESSION_STORAGE_KEY = 'dexter.account.credential-session.v1';
const SESSION_KEY = ACCOUNT_SESSION_STORAGE_KEY;
const sessionEndpoint = () => `${DEXTER_API_BASE}${ACCOUNT_IDENTITY_API_PATH}/session`;

type Snapshot = { readonly identity: AccountIdentityResult | null; readonly loading: boolean };
const initial: Snapshot = Object.freeze({ identity: null, loading: true });
let state: Snapshot = initial;
let generation = 0;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function setState(next: Snapshot) {
  state = next;
  for (const listener of listeners) listener();
}
function save(token: string | null) {
  try {
    if (token) sessionStorage.setItem(storageName(SESSION_KEY), token);
    else sessionStorage.removeItem(storageName(SESSION_KEY));
  } catch { /* In private browsing the current page still works. */ }
}

function clear() {
  generation++;
  clearTimeout(expiryTimer);
  save(null);
  setState({ identity: null, loading: false });
}

function accept(result: AccountIdentityResult) {
  // A request-specific proof belongs only to the active review, never to the site's shared session.
  const identity: AccountIdentityResult = {
    profile: result.profile, credential: result.credential, session: result.session,
  };
  const remaining = identity.session.expiresAt * 1000 - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) { clear(); return; }
  generation++;
  clearTimeout(expiryTimer);
  save('accessToken' in identity.session ? identity.session.accessToken : null);
  setState({ identity, loading: false });
  const scheduleExpiry = () => {
    const left = identity.session.expiresAt * 1000 - Date.now();
    if (left <= 0) { clear(); return; }
    expiryTimer = setTimeout(scheduleExpiry, Math.min(left, 2_147_483_647));
  };
  scheduleExpiry();
}

async function restore() {
  if (state !== initial || generation !== 0) return;
  const attempt = ++generation;
  let token: string | null = null;
  try { token = sessionStorage.getItem(storageName(SESSION_KEY)); } catch { /* Storage may be unavailable. */ }
  if (!token) { setState({ identity: null, loading: false }); return; }
  try {
    const response = await fetch(sessionEndpoint(), {
      headers: { Authorization: 'Bearer ' + token }, credentials: 'omit', redirect: 'error',
      cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10_000),
    });
    if (generation !== attempt) return;
    if (response.status === 401) { clear(); return; }
    if (!response.ok) throw new Error('session_unavailable');
    const body = await response.json();
    if (generation !== attempt) return;
    if (body?.profile !== 'account-identity-v1' || !Number.isSafeInteger(body.expiresAt)
      || typeof body.credential?.userHandle !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(body.credential.userHandle)
      || typeof body.credential?.credentialId !== 'string' || !/^[A-Za-z0-9_-]{1,1400}$/.test(body.credential.credentialId)
      || typeof body.credential?.publicKey !== 'string' || !/^[A-Za-z0-9+/]{44}$/.test(body.credential.publicKey)) {
      clear(); return;
    }
    accept({ profile: body.profile, credential: {
      userHandle: body.credential.userHandle, credentialId: body.credential.credentialId, publicKey: body.credential.publicKey,
      prfEnabled: prfEnabledFrom(body.credential.prfEnabled),
    }, session: { tokenType: 'Bearer', accessToken: token,
      expiresAt: body.expiresAt, expiresIn: body.expiresAt - Math.floor(Date.now() / 1000) } });
  } catch {
    if (generation === attempt) setState({ identity: null, loading: false });
  }
}

/**
 * Sign out of this device: the session ends on Dexter's servers, then this
 * device forgets it. A server that can't be reached doesn't keep anyone
 * signed in here.
 */
async function signOut() {
  const identity = state.identity;
  if (identity) await signOutAccountIdentity({ identity }).catch(() => undefined);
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
  /** True until a saved sign-in has been checked with Dexter. */
  readonly loading: boolean;
  /** Keep a sign-in from Sign in or Create. Ends itself when the session expires. */
  readonly accept: (identity: AccountIdentityResult) => void;
  /** Forget the sign-in on this device only, without telling Dexter. */
  readonly clear: () => void;
  /** End this session on Dexter's servers, then forget it here. */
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
 */
export function useDexterAccountSession(): DexterAccountSessionState {
  return useAccountSessionStore(true);
}

/** @internal Tests only: forget everything this module remembers. */
export function resetAccountSessionForTests() {
  generation = 0;
  clearTimeout(expiryTimer);
  state = initial;
}
