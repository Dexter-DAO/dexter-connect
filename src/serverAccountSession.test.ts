import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_IDENTITY_SESSION_URL, authenticateAccountRequest, verifyAccountIdentitySession } from './server';
import { DEXTER_API_BASE } from './trust';
import { ACCOUNT_IDENTITY_API_PATH } from './accountIdentity';

const credential = { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44), prfEnabled: true };
const later = Math.floor(Date.now() / 1000) + 3600;
/** What dexter-api's GET /api/connect/account-identity/session answers for a good session. */
const good = { profile: 'account-identity-v1', credential, expiresAt: later, jti: 'ab'.repeat(16) };
const answer = (body: unknown, status = 200) => vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));

describe('verifyAccountIdentitySession', () => {
  it('asks only Dexter\'s fixed session endpoint, and returns the principal, credential and expiry', async () => {
    expect(ACCOUNT_IDENTITY_SESSION_URL).toBe(`${DEXTER_API_BASE}${ACCOUNT_IDENTITY_API_PATH}/session`);
    const fetch = answer(good);
    expect(await verifyAccountIdentitySession('token-abc', { fetch })).toEqual({
      isSignedIn: true, principal: credential.userHandle, credential, expiresAt: later, sessionId: 'ab'.repeat(16),
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.dexter.cash/api/connect/account-identity/session');
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' });
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer token-abc');
  });

  it('passes the credential\'s prfEnabled through: true, false, or null when the creation said nothing', async () => {
    for (const [sent, read] of [[true, true], [false, false], [null, null], [undefined, null], ['yes', null]] as const) {
      const result = await verifyAccountIdentitySession('t', { fetch: answer({ ...good, credential: { ...credential, prfEnabled: sent } }) });
      expect(result).toMatchObject({ isSignedIn: true, credential: { prfEnabled: read } });
    }
  });

  it('accepts a session minted before session ids', async () => {
    const result = await verifyAccountIdentitySession('t', { fetch: answer({ ...good, jti: null }) });
    expect(result).toMatchObject({ isSignedIn: true, sessionId: null });
  });

  it('says no_token without calling Dexter', async () => {
    const fetch = answer(good);
    expect(await verifyAccountIdentitySession('', { fetch })).toEqual({ isSignedIn: false, reason: 'no_token' });
    expect(await verifyAccountIdentitySession(undefined, { fetch })).toEqual({ isSignedIn: false, reason: 'no_token' });
    expect(await verifyAccountIdentitySession('two words', { fetch })).toEqual({ isSignedIn: false, reason: 'invalid' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('is invalid when Dexter refuses it: forged, signed out, or the passkey changed', async () => {
    const result = await verifyAccountIdentitySession('t', { fetch: answer({ error: 'account_identity_session_invalid' }, 401) });
    expect(result).toEqual({ isSignedIn: false, reason: 'invalid' });
  });

  it('is invalid when the answer is malformed', async () => {
    for (const body of [
      'not json', { ...good, profile: 'other' }, { ...good, credential: { ...credential, userHandle: 'short' } },
      { ...good, credential: { ...credential, publicKey: 'x' } }, { ...good, expiresAt: '1' }, { ...good, jti: 'nope' },
    ]) {
      expect(await verifyAccountIdentitySession('t', { fetch: answer(body) })).toEqual({ isSignedIn: false, reason: 'invalid' });
    }
  });

  it('is expired once its expiry has passed', async () => {
    const result = await verifyAccountIdentitySession('t', { fetch: answer({ ...good, expiresAt: 1_000 }) });
    expect(result).toEqual({ isSignedIn: false, reason: 'expired' });
  });

  it('is unavailable, not signed out, when Dexter can\'t be reached or fails', async () => {
    const down = vi.fn(async () => { throw new TypeError('fetch failed'); });
    expect(await verifyAccountIdentitySession('t', { fetch: down })).toEqual({ isSignedIn: false, reason: 'unavailable' });
    expect(await verifyAccountIdentitySession('t', { fetch: answer({}, 503) })).toEqual({ isSignedIn: false, reason: 'unavailable' });
    const controller = new AbortController();
    controller.abort();
    const honours = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      return new Response(JSON.stringify(good));
    });
    expect(await verifyAccountIdentitySession('t', { fetch: honours, signal: controller.signal }))
      .toEqual({ isSignedIn: false, reason: 'unavailable' });
  });
});

describe('authenticateAccountRequest', () => {
  it('reads the Bearer token from a fetch Request or a node headers bag', async () => {
    const fetch = answer(good);
    const request = new Request('https://app.example/api', { headers: { Authorization: 'Bearer token-abc' } });
    expect(await authenticateAccountRequest(request, { fetch })).toMatchObject({ isSignedIn: true, principal: credential.userHandle });
    expect(await authenticateAccountRequest({ headers: { authorization: 'Bearer token-abc' } }, { fetch }))
      .toMatchObject({ isSignedIn: true });
    expect(await authenticateAccountRequest({ headers: {} }, { fetch })).toEqual({ isSignedIn: false, reason: 'no_token' });
  });
});
