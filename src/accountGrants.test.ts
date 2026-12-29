// @vitest-environment happy-dom
//
// Identity grants (the API's contract sections 1 and 2): create, the owner's one
// prompt through the shared passkey step, revoke, list, the typed refusals,
// and the one-time secret that never outlives the approve call.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);

import type { AccountIdentityResult } from './accountIdentity';
import { approveGrant, createGrant, listGrants, revokeGrant, type AccountGrantCreated } from './accountOperations';
import { base58Encode } from './base58';
import { bytesToBase64, bytesToBase64url } from './base64';

const CREDENTIAL = 'Y3JlZGVudGlhbC1pZA';
const identity: AccountIdentityResult = {
  profile: 'account-identity-v1',
  session: { accessToken: 'token-abc', expiresAt: Math.floor(Date.now() / 1000) + 600, expiresIn: 600, tokenType: 'Bearer' },
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: CREDENTIAL, publicKey: 'A'.repeat(44) },
};
const TAB = 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm';
const OFFER = '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch';
const CHALLENGE = new Uint8Array(32).fill(3);
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 7) & 255);
const OUT = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255);
const request = { scope: 'tab', cluster: TAB, tab: TAB, termsDigest: 'ab'.repeat(32), opens: ['identity'], publication: null,
  recipientPublicKey: { crv: 'P-256', kty: 'EC', x: 'x', y: 'y' }, ownerPrincipal: TAB, secretCommitment: 'cd'.repeat(32),
  authorityGeneration: 1, expiresAtUnixMs: 1_800_000_000_000 };
const binding = { ...request, schema: 'dexter-case-disclosure-grant/v4', id: 'b5f3c1d2-0000-4000-8000-000000000001',
  recipientKeyFingerprint: 'fp', createdAtUnixMs: 1_700_000_000_000 };
const publicKey = { challenge: bytesToBase64url(CHALLENGE), rpId: 'dexter.cash', allowCredentials: [{ type: 'public-key', id: CREDENTIAL }],
  userVerification: 'required', timeout: 120000 };

let calls: Array<{ url: string; method: string; raw: string }>;
let replies: Response[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const path = (url: string) => url.split('/v1')[1];

beforeEach(() => {
  calls = []; replies = [];
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://dexter.cash/account/tabs');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET', raw: init.body ? String(init.body) : '' });
    const reply = replies.shift();
    if (!reply) throw new Error(`unexpected request ${url}`);
    return reply;
  }));
  webauthn.startAuthentication.mockReset().mockImplementation(async () => ({
    id: CREDENTIAL, rawId: CREDENTIAL, type: 'public-key',
    response: { authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'c2ln', userHandle: 'dXNlcg' },
    clientExtensionResults: { prf: { results: { first: bytesToBase64url(OUT) } } },
  }));
  webauthn.browserSupportsWebAuthn.mockReturnValue(true);
});
afterEach(() => vi.unstubAllGlobals());

async function created(): Promise<AccountGrantCreated> {
  replies.push(json({ binding, publicKey }, 201));
  const grant = await createGrant({ identity, request, offer: { address: OFFER, version: 3 } });
  if (grant.status !== 'created') throw new Error('no grant');
  calls = [];
  return grant;
}

/** Every encoding the secret could leave in. */
const secretForms = () => [bytesToBase64url(SECRET), bytesToBase64(SECRET), bytesToBase64(SECRET).replace(/=+$/, ''),
  Array.from(SECRET, b => b.toString(16).padStart(2, '0')).join(''), base58Encode(SECRET), Array.from(SECRET).join(',')];

describe('identity grants', () => {
  it('creates a tab grant with its offer beside it, and reads back the binding and the approval options', async () => {
    replies.push(json({ binding, publicKey }, 201));
    const grant = await createGrant({ identity, request, offer: { address: OFFER, version: 3 } });
    expect(grant).toMatchObject({ status: 'created', binding: { id: binding.id, scope: 'tab', secretCommitment: 'cd'.repeat(32), authorityGeneration: 1 },
      publicKey: { challenge: bytesToBase64url(CHALLENGE), rpId: 'dexter.cash' } });
    expect(path(calls[0].url)).toBe('/grants');
    expect(JSON.parse(calls[0].raw)).toEqual({ ...request, offer: { address: OFFER, version: 3 } });
  });

  it.each([
    ['principal_not_active', 409, { state: 'paused' }, { status: 'principal-not-active', state: 'paused' }],
    ['grant_recipient_term_missing', 409, {}, { status: 'recipient-term-missing' }],
    ['grant_terms_mismatch', 409, {}, { status: 'terms-mismatch' }],
  ])('turns create\'s %s into a result', async (error, status, extra, expected) => {
    replies.push(json({ error, ...extra }, status));
    expect(await createGrant({ identity, request, offer: { address: OFFER, version: 3 } })).toEqual(expected);
  });

  it('approves with the owner\'s passkey: four assertion fields, the envelope, the secret, and no PRF output', async () => {
    const grant = await created();
    replies.push(json({ grantId: binding.id, state: 'approved', approvedAt: '2026-12-06T08:00:00.000Z' }));
    const secret = new Uint8Array(SECRET);
    const phases: string[] = [];
    const result = await approveGrant({ identity, grant, challenge: CHALLENGE, envelope: { sealed: 'envelope' }, secret,
      onStep: view => phases.push(view.phase) });
    expect(result).toEqual({ status: 'approved', grantId: binding.id, approvedAt: '2026-12-06T08:00:00.000Z' });
    expect(path(calls[0].url)).toBe(`/grants/${binding.id}/approve`);
    const body = JSON.parse(calls[0].raw);
    expect(Object.keys(body.assertion).sort()).toEqual(['authenticatorData', 'clientDataJSON', 'credentialId', 'signature']);
    expect(body).toMatchObject({ envelope: { sealed: 'envelope' }, secret: bytesToBase64url(SECRET) });
    expect(calls[0].raw).not.toContain('clientExtensionResults');
    expect(calls[0].raw).not.toContain(bytesToBase64url(OUT));
    expect(phases).toEqual(['passkey', 'sending', 'confirmed']);
    // The page's own array is left as it was; connect's copy is zeroed.
    expect(secret).toEqual(SECRET);
    expect(webauthn.startAuthentication.mock.calls[0][0].optionsJSON.challenge).toBe(bytesToBase64url(CHALLENGE));
  });

  it('refuses a challenge the page did not compute from the binding, before the passkey is asked', async () => {
    const grant = await created();
    await expect(approveGrant({ identity, grant, challenge: new Uint8Array(32).fill(4), envelope: {}, secret: SECRET }))
      .rejects.toMatchObject({ code: 'account_challenge_refused' });
    await expect(approveGrant({ identity, grant, challenge: CHALLENGE, envelope: {}, secret: new Uint8Array(31) }))
      .rejects.toMatchObject({ code: 'invalid_grant_request' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it.each([
    ['grant_generation_stale', 409, { status: 'generation-stale' }],
    ['grant_approved', 409, { status: 'already', state: 'approved' }],
    ['principal_not_active', 409, { status: 'principal-not-active', state: null }],
  ])('turns approve\'s %s into a result', async (error, status, expected) => {
    const grant = await created();
    replies.push(json({ error }, status));
    expect(await approveGrant({ identity, grant, challenge: CHALLENGE, envelope: {}, secret: SECRET })).toEqual(expected);
  });

  it('never puts the secret in an approve failure\'s error', async () => {
    const grant = await created();
    // The API's deliberate one answer for a wrong secret, envelope or assertion; even if it echoed the secret back.
    replies.push(json({ error: 'grant_approval_invalid', message: `bad ${bytesToBase64url(SECRET)}`, secret: bytesToBase64url(SECRET) }, 400));
    let caught: unknown;
    try { await approveGrant({ identity, grant, challenge: CHALLENGE, envelope: {}, secret: SECRET }); }
    catch (error) { caught = error; }
    expect(caught).toMatchObject({ code: 'grant_approval_invalid' });
    const error = caught as Error & Record<string, unknown>;
    const seen = [error.message, String(error), error.stack ?? '', JSON.stringify(error), JSON.stringify(Object.getOwnPropertyNames(error).map(k => error[k]))].join('\n');
    for (const form of secretForms()) expect(seen).not.toContain(form);
    // A lost reply is no different.
    replies.push(new Response('not json', { status: 502 }));
    caught = undefined;
    try { await approveGrant({ identity, grant, challenge: CHALLENGE, envelope: {}, secret: SECRET }); }
    catch (thrown) { caught = thrown; }
    const again = caught as Error;
    for (const form of secretForms()) expect(`${again.message}${again.stack}${JSON.stringify(again)}`).not.toContain(form);
  });

  it('revokes with no prompt and lists the owner\'s grants for a Tab', async () => {
    replies.push(json({ grantId: binding.id, state: 'revoked', revokedAt: '2026-12-06T09:00:00.000Z' }));
    expect(await revokeGrant({ identity, grantId: binding.id })).toEqual({ status: 'revoked', grantId: binding.id, revokedAt: '2026-12-06T09:00:00.000Z' });
    replies.push(json({ error: 'grant_already_revoked' }, 409));
    expect(await revokeGrant({ identity, grantId: binding.id })).toEqual({ status: 'already', state: 'revoked' });
    replies.push(json({ grants: [{ binding, state: 'approved', approvedAt: '2026-12-06T08:00:00.000Z', revokedAt: null }] }));
    const listed = await listGrants({ identity, tab: TAB });
    expect(listed[0]).toMatchObject({ state: 'approved', binding: { id: binding.id } });
    expect(calls.map(entry => `${entry.method} ${path(entry.url)}`)).toEqual([
      `POST /grants/${binding.id}/revoke`, `POST /grants/${binding.id}/revoke`, `GET /grants?tab=${TAB}`,
    ]);
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });
});
