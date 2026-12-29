import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { DEFAULT_ACCOUNT_NAME, defaultPasskeyName } from './passkeyName';
import { base64ToBytes, base64urlToBytes, bytesToBase64, bytesToBase64url } from './base64';
import { readErrorCode, readRefusal } from './httpError';
import { openCeremonyPopup, shouldUsePopup } from './popup';
import {
  ceremonyOptions, checkPrfRequest, deliverPrfOutput, refusePrfOverPopup, takePrfOutput, wipePrfOutput,
  type DexterPrfRequest, type PrfOutputBytes,
} from './prf';
import { sessionTransport, warnSessionTokenIgnored } from './storageNamespace';
import { forPasskeyHeader, samePasskey, stillThisPasskey, whoseAnswer } from './otherPasskey';
import { DEXTER_RP_ID, resolveDexterApiBase, resolveDexterConnectHost } from './trust';
import { ConnectError, type CeremonyPhase } from './types';

export const ACCOUNT_IDENTITY_API_PATH = '/api/connect/account-identity';

/** Application authentication. It does not authorize a Registry instruction. */
export interface AccountIdentitySession {
  readonly accessToken: string;
  readonly expiresAt: number;
  readonly expiresIn: number;
  readonly tokenType: 'Bearer';
}

/**
 * A session Dexter keeps in a cookie this page's script cannot read (`sessionTransport: 'cookie'`). No token is in
 * the page: connect's calls go with the cookie. Application authentication, like the Bearer session.
 */
export interface AccountIdentityCookieSession {
  readonly transport: 'cookie';
  readonly expiresAt: number;
  readonly expiresIn: number;
}

export interface AccountIdentityCredential {
  readonly userHandle: string;
  readonly credentialId: string;
  /** Standard base64, 33-byte compressed P-256 public key. */
  readonly publicKey: string;
  /**
   * Whether the passkey's creation reported the PRF extension enabled, as
   * Dexter stored it: `true`, `false`, or `null` when the creation said
   * nothing. Seal only when it is `true`. connect sets it on every sign-in,
   * enrolment and session read.
   */
  readonly prfEnabled?: boolean | null;
}

/** The API's `prfEnabled`, untouched: `true`, `false`, or `null` for anything else (the creation said nothing). */
export function prfEnabledFrom(value: unknown): boolean | null {
  return value === true || value === false ? value : null;
}

export interface AccountIdentityResult {
  readonly profile: 'account-identity-v1';
  /** A Bearer session (its token is in the page), or a cookie session (no token): `transport` says which. */
  readonly session: AccountIdentitySession | AccountIdentityCookieSession;
  readonly credential: AccountIdentityCredential;
}

export interface AccountRefusalRequest {
  readonly request_id: string;
  readonly decline_token: string;
}

export interface AccountAccessResult extends AccountIdentityResult {
  /** First-party proof valid only for refusing the original connection request. */
  readonly refusalProof: AccountIdentitySession;
}

interface AccountIdentityConfig {
  /** Compatibility options accept only the canonical Dexter origins. */
  readonly apiBase?: string;
  readonly connectHost?: string;
  readonly transport?: 'auto' | 'popup' | 'inline';
  readonly onPhase?: (phase: CeremonyPhase) => void;
  /**
   * Evaluate the passkey's PRF on the page's own `prf.inputs` in this
   * ceremony and receive the output in memory. Pass it only for an explicit
   * unlock the person asked for (or at creation); a plain sign-in never asks
   * for PRF. A PRF input in the server's options is ignored. Inline on
   * `https://dexter.cash` only: with the popup transport the call fails with
   * `prf_requires_first_party` before any window opens. The output is never
   * part of the result, never posted and never stored.
   */
  readonly prf?: DexterPrfRequest;
}

export interface SignInAccountIdentityConfig extends AccountIdentityConfig {
  readonly targetUserHandle?: string;
}

export interface EnrollAccountIdentityConfig extends AccountIdentityConfig {
  /** Display label for the credential in the device's passkey picker. */
  readonly name?: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function canonicalBase64url(value: unknown, exactLength?: number): value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 1400) return false;
  try {
    const bytes = base64urlToBytes(value);
    return bytes.length > 0 && bytes.length <= 1024 &&
      (exactLength === undefined || bytes.length === exactLength) && bytesToBase64url(bytes) === value;
  } catch { return false; }
}

function validPublicKey(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 44) return false;
  try {
    const bytes = base64ToBytes(value);
    return bytes.length === 33 && (bytes[0] === 2 || bytes[0] === 3) && bytesToBase64(bytes) === value;
  } catch { return false; }
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Still ahead by this page's clock. connect takes the expiry Dexter states and sets no limit of its own. */
function ahead(expiresAt: number): boolean {
  return expiresAt * 1000 > Date.now();
}

/** The Bearer shape: a token with no whitespace, and the expiry Dexter states in whole seconds. */
function bearerShape(session: unknown): AccountIdentitySession {
  if (!record(session) || typeof session.accessToken !== 'string' || session.accessToken.length === 0 ||
      /\s/.test(session.accessToken) || session.tokenType !== 'Bearer' ||
      !positiveInteger(session.expiresAt) || !positiveInteger(session.expiresIn)) {
    throw new ConnectError('account_identity_result_malformed');
  }
  return Object.freeze({
    accessToken: session.accessToken, expiresAt: session.expiresAt, expiresIn: session.expiresIn, tokenType: 'Bearer',
  });
}

/** An Account session: the Bearer shape, still ahead by this page's clock. */
function normalizeSession(session: unknown): AccountIdentitySession {
  const bearer = bearerShape(session);
  if (!ahead(bearer.expiresAt)) throw new ConnectError('account_identity_result_malformed');
  return bearer;
}

/** A cookie session: Dexter set the cookie and its answer carries only when the session ends, by the same rule. */
function normalizeCookieSession(session: Record<string, unknown>): AccountIdentityCookieSession {
  if (!positiveInteger(session.expiresAt) || !positiveInteger(session.expiresIn) || !ahead(session.expiresAt)) {
    throw new ConnectError('account_identity_result_malformed');
  }
  return Object.freeze({ transport: 'cookie', expiresAt: session.expiresAt, expiresIn: session.expiresIn });
}

/**
 * With `cookie` (this page asked for one) the session is always a cookie session: `post` has already dropped any token
 * Dexter sent back, and `normalizeCookieSession` reads only the expiry. Without it, the Bearer session as always.
 */
function sessionFrom(session: unknown, cookie: boolean): AccountIdentitySession | AccountIdentityCookieSession {
  if (!cookie) return normalizeSession(session);
  if (!record(session)) throw new ConnectError('account_identity_result_malformed');
  return normalizeCookieSession(session);
}

/**
 * With the session cookie, a token in Dexter's answer is never kept: the answer is copied without it (of the session,
 * only its expiry) and the route is named in a warning. The request's refusal proof is not a session and stays.
 */
function withoutSessionToken(value: unknown, path: string): unknown {
  if (!record(value)) return value;
  const { session } = value;
  if (value.accessToken === undefined && !(record(session) && session.accessToken !== undefined)) return value;
  warnSessionTokenIgnored(path);
  const { accessToken: _ignored, session: _withToken, ...rest } = value;
  return { ...rest, session: record(session) ? { expiresAt: session.expiresAt, expiresIn: session.expiresIn } : session };
}

function normalizeResult(value: unknown, cookie = false): AccountIdentityResult {
  if (!record(value) || value.profile !== 'account-identity-v1' || !record(value.credential)) {
    throw new ConnectError('account_identity_result_malformed');
  }
  const { credential } = value;
  if (!canonicalBase64url(credential.userHandle, 16) ||
      !canonicalBase64url(credential.credentialId) || !validPublicKey(credential.publicKey)) {
    throw new ConnectError('account_identity_result_malformed');
  }
  // The public popup may return this object to another origin. Pick identity fields explicitly.
  return Object.freeze({
    profile: 'account-identity-v1', session: sessionFrom(value.session, cookie),
    credential: Object.freeze({
      userHandle: credential.userHandle, credentialId: credential.credentialId, publicKey: credential.publicKey,
      prfEnabled: prfEnabledFrom(credential.prfEnabled),
    }),
  });
}

function normalizeAccessResult(value: unknown, cookie = false): AccountAccessResult {
  const identity = normalizeResult(value, cookie);
  // The refusal proof lives minutes and Dexter checks its expiry by its own clock when it is used. Read here by
  // shape only: a page whose clock runs fast must not lose the whole sign-in over it.
  const refusalProof = bearerShape(record(value) ? value.refusalProof : undefined);
  if ('accessToken' in identity.session && refusalProof.accessToken === identity.session.accessToken) {
    throw new ConnectError('account_identity_result_malformed');
  }
  return Object.freeze({ ...identity, refusalProof });
}

function bindRefusalRequest(request: AccountRefusalRequest): AccountRefusalRequest {
  assertInlineOrigin();
  if (window.top !== window || window.location.pathname !== '/tabs/setup' ||
      !record(request) || typeof request.request_id !== 'string' || typeof request.decline_token !== 'string' ||
      !/^vpair_[a-f0-9]{1,80}$/.test(request.request_id) ||
      !/^[a-f0-9]{64}$/.test(request.decline_token) ||
      new URL(window.location.href).searchParams.get('request_id') !== request.request_id) {
    throw new ConnectError('account_request_mismatch');
  }
  return Object.freeze({ request_id: request.request_id, decline_token: request.decline_token });
}

/** With `cookie`, the completing request asks Dexter to set the session cookie, which needs `credentials: 'include'`. */
async function post(apiBase: string, endpoint: string, body: Record<string, unknown>, cookie = false): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${apiBase}${ACCOUNT_IDENTITY_API_PATH}/${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(cookie ? { ...body, sessionTransport: 'cookie' } : body),
      credentials: cookie ? 'include' : 'omit', cache: 'no-store', redirect: 'error',
    });
  } catch {
    // Never retry a completed WebAuthn submission automatically. The server may
    // already have consumed it; another sign-in can recover the identity.
    throw new ConnectError(endpoint === 'login' || endpoint === 'enroll'
      ? 'account_identity_request_uncertain' : 'account_identity_unavailable');
  }
  if (!response.ok) {
    const { code, body: refused } = await readRefusal(response);
    if (endpoint === 'enroll' && !(
      (response.status === 400 && code === 'account_identity_verification_failed') ||
      (response.status === 409 && ['challenge_unavailable', 'credential_exists', 'credential_changed'].includes(code))
    )) {
      throw new ConnectError('account_identity_request_uncertain');
    }
    // An old Wallet's passkey, its key proven: Dexter may name the Wallet's address beside the code.
    throw code === 'account_identity_wallet_passkey' ? new ConnectError(code, undefined, { wallet: refused.wallet ?? null }) : new ConnectError(code);
  }
  let parsed: unknown;
  try { parsed = await response.json(); }
  catch {
    throw new ConnectError(endpoint === 'enroll'
      ? 'account_identity_request_uncertain' : 'account_identity_result_malformed');
  }
  return cookie ? withoutSessionToken(parsed, `${ACCOUNT_IDENTITY_API_PATH}/${endpoint}`) : parsed;
}

function enrollmentResult<T extends AccountIdentityResult>(value: unknown, decode: (value: unknown, cookie: boolean) => T,
  cookie: boolean, expected?: { credentialId: string; userHandle: string }): T {
  try {
    const result = decode(value, cookie);
    // C19: by bytes, through the one helper.
    if (expected && (!samePasskey(result.credential.credentialId, expected.credentialId) ||
        result.credential.userHandle !== expected.userHandle)) {
      throw new ConnectError('account_identity_credential_mismatch');
    }
    return result;
  } catch {
    // A successful submission may already have persisted the credential even
    // when its reply cannot safely authenticate this caller. Recover by sign-in.
    throw new ConnectError('account_identity_request_uncertain');
  }
}

function assertInlineOrigin(): void {
  if (typeof window === 'undefined' || window.location.origin !== 'https://dexter.cash') {
    throw new ConnectError('hosted_ceremony_origin_required');
  }
  if (!browserSupportsWebAuthn()) throw new ConnectError('webauthn_unsupported');
}

function loginOptions(value: unknown): PublicKeyCredentialRequestOptionsJSON {
  if (!record(value) || !record(value.options)) throw new ConnectError('account_identity_challenge_malformed');
  const options = value.options;
  if (!canonicalBase64url(options.challenge) || base64urlToBytes(options.challenge).length < 16 ||
      options.rpId !== DEXTER_RP_ID || options.userVerification !== 'required') {
    throw new ConnectError('account_identity_challenge_malformed');
  }
  return options as unknown as PublicKeyCredentialRequestOptionsJSON;
}

function enrollmentOptions(value: unknown): PublicKeyCredentialCreationOptionsJSON {
  if (!record(value) || !record(value.options)) throw new ConnectError('account_identity_challenge_malformed');
  const options = value.options;
  if (!canonicalBase64url(options.challenge) || base64urlToBytes(options.challenge).length < 16 ||
      !record(options.rp) || options.rp.id !== DEXTER_RP_ID ||
      !record(options.user) || !canonicalBase64url(options.user.id, 16) ||
      !record(options.authenticatorSelection) || options.authenticatorSelection.userVerification !== 'required' ||
      options.authenticatorSelection.residentKey !== 'required' ||
      !Array.isArray(options.pubKeyCredParams) || options.pubKeyCredParams.length !== 1 ||
      !record(options.pubKeyCredParams[0]) || options.pubKeyCredParams[0].type !== 'public-key' ||
      options.pubKeyCredParams[0].alg !== -7) {
    throw new ConnectError('account_identity_challenge_malformed');
  }
  return options as unknown as PublicKeyCredentialCreationOptionsJSON;
}

function ceremonyError(cause: unknown): ConnectError {
  if (cause instanceof Error && (cause.name === 'NotAllowedError' || cause.name === 'AbortError')) {
    return new ConnectError('user_cancelled');
  }
  return new ConnectError('webauthn_failed');
}

let ceremonyInProgress = false;

async function serializeCeremony<T>(run: () => Promise<T>): Promise<T> {
  if (ceremonyInProgress) throw new ConnectError('account_identity_ceremony_in_progress');
  ceremonyInProgress = true;
  try { return await run(); }
  finally { ceremonyInProgress = false; }
}

/** Sign in with an existing credential. The caller owns session persistence. */
export async function signInAccountIdentity(config: SignInAccountIdentityConfig = {}): Promise<AccountIdentityResult> {
  return signIn(config, normalizeResult);
}

/** Authenticate the active first-party request with a fresh passkey assertion. */
export async function signInAccountAccess(config: Pick<SignInAccountIdentityConfig, 'targetUserHandle' | 'onPhase' | 'prf'> & {
  readonly accountRequest: AccountRefusalRequest;
}): Promise<AccountAccessResult> {
  return signIn({ targetUserHandle: config.targetUserHandle, onPhase: config.onPhase, prf: config.prf, transport: 'inline' },
    normalizeAccessResult, bindRefusalRequest(config.accountRequest));
}

async function signIn<T extends AccountIdentityResult>(config: SignInAccountIdentityConfig,
  decode: (value: unknown, cookie: boolean) => T, accountRequest?: AccountRefusalRequest): Promise<T> {
  const context = accountRequest ? { accountRequest } : {};
  const { targetUserHandle, transport, onPhase } = config;
  const apiBase = resolveDexterApiBase(config.apiBase);
  const connectHost = resolveDexterConnectHost(config.connectHost);
  if (targetUserHandle !== undefined && !canonicalBase64url(targetUserHandle, 16)) {
    throw new ConnectError('invalid_target_account');
  }
  const prf = checkPrfRequest(config.prf);
  const popup = shouldUsePopup(transport);
  if (popup) refusePrfOverPopup(prf);
  // Read before the first await. Only this page's own inline sign-in asks for the cookie: a popup's result comes
  // from the hosted page, which answers another origin with a token.
  const cookie = !popup && sessionTransport() === 'cookie';
  return serializeCeremony(async () => {
    let result: T;
    let output: PrfOutputBytes | null = null;
    try {
      if (popup) {
        result = decode(await openCeremonyPopup('account-signin', {
          connectHost, ...(targetUserHandle === undefined ? {} : { targetUserHandle }),
        }), false);
      } else {
        assertInlineOrigin();
        onPhase?.('challenge');
        // A server's PRF input is never evaluated; the page's inputs are the only ones.
        const optionsJSON = ceremonyOptions(loginOptions(await post(apiBase, 'login-challenge', context)), prf, 'get');
        onPhase?.('passkey');
        let credential;
        try { credential = await startAuthentication({ optionsJSON }); }
        catch (cause) { throw ceremonyError(cause); }
        // Before anything serialises the answer: the output stays on this page.
        output = takePrfOutput(credential);
        onPhase?.('verifying');
        let answer: unknown;
        try { answer = await post(apiBase, 'login', { credential, ...context }, cookie); }
        catch (cause) {
          // Which passkey was refused stays with the refusal: a browser that used that Wallet here can still name its address.
          if (cause instanceof ConnectError && cause.code === 'account_identity_wallet_passkey') {
            throw new ConnectError(cause.code, undefined, { ...cause.details, credentialId: credential.id });
          }
          throw cause;
        }
        result = decode(answer, cookie);
        if (!samePasskey(result.credential.credentialId, credential.id) ||
            (credential.response.userHandle && result.credential.userHandle !== credential.response.userHandle)) {
          throw new ConnectError('account_identity_credential_mismatch');
        }
      }
      if (targetUserHandle !== undefined && result.credential.userHandle !== targetUserHandle) {
        throw new ConnectError('target_account_mismatch');
      }
      deliverPrfOutput(output, prf);
      output = null;
      return result;
    } finally {
      wipePrfOutput(output);
    }
  });
}

/** Enroll a passkey and authenticate its identity without creating a wallet. */
export async function enrollAccountIdentity(config: EnrollAccountIdentityConfig = {}): Promise<AccountIdentityResult> {
  return enroll(config, normalizeResult);
}

/** Enroll on the original first-party request and obtain its distinct refusal proof. */
export async function enrollAccountAccess(config: Pick<EnrollAccountIdentityConfig, 'name' | 'onPhase' | 'prf'> & {
  readonly accountRequest: AccountRefusalRequest;
}): Promise<AccountAccessResult> {
  return enroll({ name: config.name, onPhase: config.onPhase, prf: config.prf, transport: 'inline' },
    normalizeAccessResult, bindRefusalRequest(config.accountRequest));
}

async function enroll<T extends AccountIdentityResult>(config: EnrollAccountIdentityConfig,
  decode: (value: unknown, cookie: boolean) => T, accountRequest?: AccountRefusalRequest): Promise<T> {
  const context = accountRequest ? { accountRequest } : {};
  const { transport, onPhase } = config;
  const apiBase = resolveDexterApiBase(config.apiBase);
  const connectHost = resolveDexterConnectHost(config.connectHost);
  if (config.name !== undefined && (typeof config.name !== 'string' || config.name.trim().length > 80)) {
    throw new ConnectError('invalid_account_identity_name');
  }
  const typed = config.name?.trim();
  const name = typed && typed !== DEFAULT_ACCOUNT_NAME ? typed : defaultPasskeyName();
  const prf = checkPrfRequest(config.prf);
  const popup = shouldUsePopup(transport);
  if (popup) refusePrfOverPopup(prf);
  // As for sign-in: read before the first await, and only this page's own inline creation asks for the cookie.
  const cookie = !popup && sessionTransport() === 'cookie';
  return serializeCeremony(async () => {
    if (popup) {
      let value: unknown;
      try { value = await openCeremonyPopup('account-enroll', { connectHost, name }); }
      catch (cause) {
        if (cause instanceof ConnectError && [
          'popup_blocked', 'not_browser', 'user_cancelled', 'account_identity_verification_failed',
          'challenge_unavailable', 'credential_exists', 'credential_changed', 'account_identity_unavailable',
          'account_identity_challenge_malformed', 'webauthn_unsupported', 'webauthn_failed',
          // The hosted page refused this site before any passkey step (its origin is not on Dexter's list): nothing
          // was created, so the outcome is certain and the site is told why.
          'opener_not_listed',
        ].includes(cause.code)) throw cause;
        // Timeout, closure or a transport failure cannot establish whether the
        // hosted enrollment committed. A new creation must not be the recovery.
        throw new ConnectError('account_identity_request_uncertain');
      }
      return enrollmentResult(value, decode, false);
    }
    assertInlineOrigin();
    onPhase?.('challenge');
    const options = enrollmentOptions(await post(apiBase, 'enroll-challenge', context));
    const expectedUserHandle = options.user.id;
    // The server's `prf: {}` switches PRF on for the new passkey; any input it carries is never evaluated.
    const optionsJSON = ceremonyOptions({
      ...options, rp: { ...options.rp, name: 'Dexter' }, user: { ...options.user, name, displayName: name },
    }, prf, 'create');
    onPhase?.('passkey');
    let credential;
    try { credential = await startRegistration({ optionsJSON }); }
    catch (cause) { throw ceremonyError(cause); }
    // Some authenticators evaluate PRF at creation. The output stays on this page; `prf.enabled` goes on.
    let output = takePrfOutput(credential);
    try {
      onPhase?.('verifying');
      const result = enrollmentResult(await post(apiBase, 'enroll', { credential, ...context }, cookie), decode, cookie, {
        credentialId: credential.id, userHandle: expectedUserHandle,
      });
      deliverPrfOutput(output, prf);
      output = null;
      return result;
    } finally {
      wipePrfOutput(output);
    }
  });
}

/**
 * Sign out of the Dexter Account. Ends this session on Dexter's servers, or
 * with `everywhere` every session of the same passkey, on every device. The
 * API answers 204, also for a session that was already signed out. A session
 * the API no longer accepts (expired) counts as signed out, except with
 * `everywhere`, which needs a live session to reach the others. The caller
 * then forgets the session it stored. A cookie session (with `sessionTransport:
 * 'cookie'`) is ended the same way, and Dexter's answer clears the cookie.
 */
export async function signOutAccountIdentity(config: {
  readonly identity: AccountIdentityResult;
  readonly everywhere?: boolean;
  readonly apiBase?: string;
  readonly signal?: AbortSignal;
}): Promise<void> {
  const apiBase = resolveDexterApiBase(config.apiBase);
  const session = config.identity?.session;
  const isObject = session !== null && typeof session === 'object';
  // A cookie session goes with the cookie and says it is JSON; it is honoured only with the setting on.
  const cookie = sessionTransport() === 'cookie' && isObject && 'transport' in session && session.transport === 'cookie';
  const token = isObject && 'accessToken' in session ? session.accessToken : undefined;
  if (!cookie && (typeof token !== 'string' || token.length === 0 || /\s/.test(token))) {
    throw new ConnectError('account_session_required');
  }
  const everywhere = config.everywhere === true;
  const forPasskey = config.identity.credential?.credentialId;
  let response: Response;
  try {
    response = await fetch(`${apiBase}${ACCOUNT_IDENTITY_API_PATH}/session${everywhere ? '?scope=all' : ''}`, {
      method: 'DELETE',
      headers: {
        ...(cookie ? { Accept: 'application/json', 'Content-Type': 'application/json' }
          : { Accept: 'application/json', Authorization: `Bearer ${token}` }),
        // C18: the sign-out says whose session it is for, so a store that knows ends nobody else's.
        ...(typeof forPasskey === 'string' ? forPasskeyHeader(forPasskey) : {}),
      },
      credentials: cookie ? 'include' : 'omit', cache: 'no-store', redirect: 'error', signal: config.signal,
    });
  } catch {
    if (config.signal?.aborted) throw new ConnectError('user_cancelled');
    throw new ConnectError('account_identity_unavailable');
  }
  // C18: answered for another passkey's session: the browser is now signed in as someone else. The one comparison (C19).
  const whose = typeof forPasskey === 'string' ? await whoseAnswer(response, forPasskey) : 'this';
  if (whose !== 'this' && typeof forPasskey === 'string') {
    const refused = whose === 'refused';
    // Ask whose session it is, so the tab follows; wait for it, so what the page is told after is true.
    const still = await stillThisPasskey(forPasskey);
    // The store's own refusal: nothing was done, and this person has no session left here, so a plain sign-out is DONE
    // for them. Sign out everywhere could not be done for them. Still this person's after the asking: not done.
    if (refused && !everywhere && !still) return;
    throw new ConnectError('not_this_passkey', undefined, refused ? undefined : Object.freeze({ written: 'unknown' }));
  }
  if (response.status === 204) return;
  if (response.status === 401 && !everywhere) return;
  throw new ConnectError(response.ok ? 'account_identity_result_malformed' : await readErrorCode(response));
}
