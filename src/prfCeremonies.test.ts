// @vitest-environment happy-dom
//
// The passkey PRF extension at every ceremony connect runs: inputs reach the
// browser as bytes, the output reaches the calling page only through
// `prf.onOutput`, and it appears in no request, message, log line, storage
// write or result, in any encoding.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({
  startAuthentication: vi.fn(), startRegistration: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true),
}));
vi.mock('@simplewebauthn/browser', () => webauthn);

import { enrollAccountIdentity, signInAccountIdentity, type AccountIdentityResult } from './accountIdentity';
import { openAccount } from './accountOperations';
import { signAccountChallenge } from './accountChallenge';
import { runHostedCeremony } from './hosted';
import { bytesToBase64, bytesToBase64url } from './base64';
import { DexterPrfOutput } from './index';

const bytes = (length: number, seed: number) => Uint8Array.from({ length }, (_, i) => (i * seed + 11) & 255);
const IN1 = bytes(32, 17);
const IN2 = bytes(32, 29);
const OUT1 = bytes(32, 37);
const OUT2 = bytes(32, 53);
const b64u = bytesToBase64url;

const userHandle = b64u(new Uint8Array(16).fill(1));
const credentialId = b64u(new Uint8Array(32).fill(3));
const challenge = b64u(new Uint8Array(32).fill(4));
const identityResult = {
  profile: 'account-identity-v1',
  session: { accessToken: 'signed-identity-session', expiresAt: 2_000_000_000, expiresIn: 2_592_000, tokenType: 'Bearer' },
  credential: { userHandle, credentialId, publicKey: bytesToBase64(new Uint8Array([2, ...new Uint8Array(32).fill(5)])), prfEnabled: true },
};
const identity = identityResult as AccountIdentityResult;
const loginOptions = (extensions?: unknown) => ({
  challenge, rpId: 'dexter.cash', userVerification: 'required', ...(extensions === undefined ? {} : { extensions }),
});
const enrollOptions = (extensions?: unknown) => ({
  challenge, rp: { id: 'dexter.cash', name: 'Dexter' },
  user: { id: userHandle, name: 'generated', displayName: 'generated' },
  authenticatorSelection: { userVerification: 'required', residentKey: 'required' },
  pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  ...(extensions === undefined ? {} : { extensions }),
});
const serverEval = { prf: { eval: { first: b64u(IN1), second: b64u(IN2) } } };

type Form = 'base64url' | 'ArrayBuffer' | 'Uint8Array';
const FORMS: readonly Form[] = ['base64url', 'ArrayBuffer', 'Uint8Array'];
function results(form: Form) {
  if (form === 'base64url') return { first: b64u(OUT1), second: b64u(OUT2) };
  if (form === 'ArrayBuffer') return { first: new Uint8Array(OUT1).buffer, second: new Uint8Array(OUT2).buffer };
  return { first: new Uint8Array(OUT1), second: new Uint8Array(OUT2) };
}
const assertion = (form?: Form) => ({
  id: credentialId, rawId: credentialId, type: 'public-key' as const,
  response: { clientDataJSON: 'YQ', authenticatorData: 'Yg', signature: 'Yw', userHandle },
  clientExtensionResults: form ? { prf: { results: results(form) } } : {},
});
const registration = (form?: Form) => ({
  id: credentialId, rawId: credentialId, type: 'public-key' as const,
  response: { clientDataJSON: 'YQ', attestationObject: 'Yg' },
  clientExtensionResults: form ? { credProps: { rk: true }, prf: { enabled: true, results: results(form) } } : {},
});

// ── Everything that leaves the ceremony, recorded ─────────────────────────────
let records: Array<{ where: string; value: unknown }>;
let replies: Response[];
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const record = (where: string) => (...args: unknown[]) => { records.push({ where, value: args }); };

function bytesOf(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}
const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const latin1 = (b: Uint8Array) => String.fromCharCode(...b);

/** Every text form a recorded value can take, recursively. */
function texts(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 10 || value === null || value === undefined) return out;
  if (typeof value === 'string') { out.push(value); return out; }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const b = bytesOf(value);
    out.push(hex(b), latin1(b), Array.from(b).join(','));
    return out;
  }
  if (typeof value === 'object') {
    try { out.push(JSON.stringify(value) ?? ''); } catch { /* cyclic */ }
    try { out.push(String(value)); } catch { /* no string form */ }
    try { out.push(JSON.stringify(structuredClone(value)) ?? ''); } catch { /* not cloneable */ }
    for (const entry of Object.values(value as Record<string, unknown>)) texts(entry, out, depth + 1);
    return out;
  }
  out.push(String(value));
  return out;
}

/** The output in every encoding it could be carried in. */
function encodings(output: Uint8Array): string[] {
  const base64 = bytesToBase64(output);
  return [
    latin1(output), hex(output), hex(output).toUpperCase(), base64, base64.replace(/=+$/, ''), b64u(output),
    Array.from(output).join(','), `"0":${output[0]},"1":${output[1]},"2":${output[2]}`,
  ];
}

function expectNoOutputAnywhere(extra: Record<string, unknown> = {}): void {
  const storage = { local: { ...localStorage }, session: { ...sessionStorage }, cookie: document.cookie };
  const all = [...records, { where: 'storage', value: storage },
    ...Object.entries(extra).map(([where, value]) => ({ where, value }))];
  expect(all.length).toBeGreaterThan(0);
  for (const { where, value } of all) {
    const haystack = texts(value).join('\n');
    for (const output of [OUT1, OUT2]) {
      for (const encoded of encodings(output)) {
        if (haystack.includes(encoded)) throw new Error(`PRF output found in ${where} as ${JSON.stringify(encoded).slice(0, 40)}`);
      }
    }
  }
}

function fetchBodies(): string[] {
  return records.filter(entry => entry.where === 'fetch').map(entry => String((entry.value as [string, RequestInit])[1]?.body ?? ''));
}

beforeEach(() => {
  records = []; replies = [];
  localStorage.clear(); sessionStorage.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://dexter.cash/account');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    records.push({ where: 'fetch', value: [url, init] });
    const reply = replies.shift();
    if (!reply) throw new Error(`unexpected request ${url}`);
    return reply;
  }));
  vi.spyOn(window, 'postMessage').mockImplementation(record('window.postMessage'));
  Object.defineProperty(window, 'opener', { configurable: true, value: { postMessage: record('opener.postMessage') } });
  if (typeof BroadcastChannel !== 'undefined') {
    vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation(record('BroadcastChannel.postMessage'));
  }
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'] as const) {
    vi.spyOn(console, method).mockImplementation(record(`console.${method}`));
  }
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    records.push({ where: 'storage.setItem', value: [key, value] });
    setItem.call(this, key, value);
  });
  webauthn.browserSupportsWebAuthn.mockReturnValue(true);
  webauthn.startAuthentication.mockReset();
  webauthn.startRegistration.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function received() {
  const onOutput = vi.fn();
  return { onOutput, holder: () => onOutput.mock.calls[0]?.[0] as DexterPrfOutput | undefined };
}

describe('the leak recorder itself', () => {
  it('finds the output in every encoding and channel it watches', () => {
    const forms: unknown[] = [
      ...encodings(OUT1), new Uint8Array(OUT1), new Uint8Array(OUT2).buffer, { nested: { deep: [new Uint8Array(OUT1)] } },
      JSON.stringify({ results: { first: new Uint8Array(OUT1) } }),
    ];
    for (const value of forms) {
      for (const channel of ['fetch', 'window.postMessage', 'console.log', 'storage.setItem']) {
        records = [{ where: channel, value: [value] }];
        expect(() => expectNoOutputAnywhere()).toThrow(/PRF output found/);
      }
    }
    records = [];
    localStorage.setItem('k', b64u(OUT2));
    expect(() => expectNoOutputAnywhere()).toThrow(/PRF output found in storage/);
    localStorage.clear();
    records = [];
    expect(() => expectNoOutputAnywhere({ result: { ok: true } })).not.toThrow();
  });
});

// ── Sign-in ───────────────────────────────────────────────────────────────────
const pageInputs = { first: IN1, second: IN2 };
const malformedServerPrf = { prf: { eval: { first: `${b64u(IN2)}=` }, evalByCredential: 'x', other: 1 } };

describe('sign-in (signInAccountIdentity)', () => {
  it.each(FORMS)('evaluates only the page\'s bytes and keeps a %s output out of the login body', async (form) => {
    const answer = assertion(form);
    webauthn.startAuthentication.mockResolvedValue(answer);
    // The server also sends an input: it is never evaluated.
    replies.push(json({ options: loginOptions({ ...serverEval, credProps: true }) }), json(identityResult));
    const page = received();
    const result = await signInAccountIdentity({ prf: { inputs: pageInputs, onOutput: page.onOutput } });

    const { optionsJSON } = webauthn.startAuthentication.mock.calls[0][0];
    expect(optionsJSON.extensions).toEqual({ credProps: true, prf: { eval: { first: IN1, second: IN2 } } });
    expect(optionsJSON.extensions.prf.eval.first).toBeInstanceOf(Uint8Array);
    expect(optionsJSON.challenge).toBe(challenge);

    expect(page.onOutput).toHaveBeenCalledOnce();
    expect(page.holder()).toBeInstanceOf(DexterPrfOutput);
    expect(page.holder()?.first).toEqual(OUT1);
    expect(page.holder()?.second).toEqual(OUT2);

    const login = JSON.parse(fetchBodies()[1]);
    expect(login.credential.clientExtensionResults).toEqual({ prf: {} });
    expect((answer.clientExtensionResults as { prf: object }).prf).not.toHaveProperty('results');
    expect(result).toEqual(identityResult);
    expectNoOutputAnywhere({ result, credentialObject: answer });
  });

  it.each([['well-formed', serverEval], ['malformed', malformedServerPrf]])(
    'never evaluates a %s server PRF input at a plain sign-in, and does not throw', async (_label, extensions) => {
      webauthn.startAuthentication.mockResolvedValue(assertion());
      replies.push(json({ options: loginOptions({ ...extensions, credProps: true }) }), json(identityResult));
      await signInAccountIdentity();
      expect(webauthn.startAuthentication.mock.calls[0][0].optionsJSON).toStrictEqual(
        { ...loginOptions(), extensions: { credProps: true } });
    });

  it('strips an output the passkey returned unasked, and delivers nothing', async () => {
    webauthn.startAuthentication.mockResolvedValue(assertion('base64url'));
    replies.push(json({ options: loginOptions() }), json(identityResult));
    const result = await signInAccountIdentity();
    expect(webauthn.startAuthentication.mock.calls[0][0].optionsJSON).not.toHaveProperty('extensions');
    expect(JSON.parse(fetchBodies()[1]).credential.clientExtensionResults).toEqual({ prf: {} });
    expectNoOutputAnywhere({ result });
  });

  it.each([
    ['15-byte input', { inputs: { first: bytes(15, 3) }, onOutput: () => {} }],
    ['base64url text', { inputs: { first: b64u(IN1) }, onOutput: () => {} }],
    ['no inputs', { onOutput: () => {} }],
  ])('refuses a page request with %s before any request or prompt', async (_label, prf) => {
    await expect(signInAccountIdentity({ prf: prf as never })).rejects.toBeInstanceOf(Error);
    await expect(signInAccountIdentity({ prf: prf as never })).rejects.toMatchObject({ code: expect.stringMatching(/^prf_(input|request)_malformed$/) });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    expect(fetchBodies()).toEqual([]);
  });

  it('delivers nothing when the server refuses the sign-in', async () => {
    webauthn.startAuthentication.mockResolvedValue(assertion('base64url'));
    replies.push(json({ options: loginOptions() }),
      new Response(JSON.stringify({ error: 'account_identity_verification_failed' }), { status: 400 }));
    const page = received();
    await expect(signInAccountIdentity({ prf: { inputs: pageInputs, onOutput: page.onOutput } }))
      .rejects.toMatchObject({ code: 'account_identity_verification_failed' });
    expect(page.onOutput).not.toHaveBeenCalled();
    expectNoOutputAnywhere();
  });
});

// ── Creation ──────────────────────────────────────────────────────────────────
describe('creation (enrollAccountIdentity)', () => {
  it('passes the server\'s prf: {} through unchanged and posts prf.enabled', async () => {
    webauthn.startRegistration.mockResolvedValue({ ...registration(), clientExtensionResults: { prf: { enabled: true } } });
    const options = enrollOptions({ credProps: true, prf: {} });
    replies.push(json({ options }), json(identityResult));
    await enrollAccountIdentity({ name: 'Laptop' });
    expect(webauthn.startRegistration.mock.calls[0][0].optionsJSON.extensions).toStrictEqual({ credProps: true, prf: {} });
    expect(JSON.parse(fetchBodies()[1]).credential.clientExtensionResults).toEqual({ prf: { enabled: true } });
  });

  it.each([['well-formed', serverEval], ['malformed', malformedServerPrf]])(
    'keeps PRF switched on but never evaluates a %s server input at creation', async (_label, extensions) => {
      webauthn.startRegistration.mockResolvedValue(registration());
      replies.push(json({ options: enrollOptions({ credProps: true, ...extensions }) }), json(identityResult));
      await enrollAccountIdentity({ name: 'Laptop' });
      expect(webauthn.startRegistration.mock.calls[0][0].optionsJSON.extensions).toStrictEqual({ credProps: true, prf: {} });
    });

  it.each(FORMS)('evaluates the page\'s bytes at creation and keeps a %s output out of the enroll body', async (form) => {
    webauthn.startRegistration.mockResolvedValue(registration(form));
    replies.push(json({ options: enrollOptions({ credProps: true, ...serverEval }) }), json(identityResult));
    const page = received();
    const result = await enrollAccountIdentity({ name: 'Laptop', prf: { inputs: pageInputs, onOutput: page.onOutput } });
    expect(webauthn.startRegistration.mock.calls[0][0].optionsJSON.extensions)
      .toEqual({ credProps: true, prf: { eval: { first: IN1, second: IN2 } } });
    expect(JSON.parse(fetchBodies()[1]).credential.clientExtensionResults).toEqual({ credProps: { rk: true }, prf: { enabled: true } });
    expect(page.holder()?.second).toEqual(OUT2);
    expectNoOutputAnywhere({ result });
  });
});

// ── Approvals ─────────────────────────────────────────────────────────────────
describe('approvals (the shared approval step)', () => {
  const prepared = (extensions?: unknown) => ({
    operationId: 'op_create-account', step: 'create-account', stepsRemaining: 1, summary: 'Create',
    publicKey: {
      challenge, rpId: 'dexter.cash', allowCredentials: [{ type: 'public-key', id: credentialId }],
      userVerification: 'required', timeout: 120000, ...(extensions === undefined ? {} : { extensions }),
    },
  });
  const account = { principal: 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm', wallet: '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch', status: 'ready', nextStep: null };
  const today = {
    challenge, rpId: 'dexter.cash', allowCredentials: [{ type: 'public-key', id: credentialId }], userVerification: 'required', timeout: 120000,
  };

  it.each(FORMS)('evaluates only the page\'s bytes when it opts in, and keeps a %s output out of complete', async (form) => {
    webauthn.startAuthentication.mockResolvedValue(assertion(form));
    replies.push(json({ account: null }), json(prepared({ credProps: true, ...serverEval })),
      json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null }), json({ account }));
    const page = received();
    let requestsBeforeOutput = -1;
    page.onOutput.mockImplementation(() => { requestsBeforeOutput = fetchBodies().length; });
    const result = await openAccount({ identity, prf: { inputs: pageInputs, onOutput: page.onOutput } });
    expect(webauthn.startAuthentication.mock.calls[0][0].optionsJSON).toStrictEqual(
      { ...today, extensions: { prf: { eval: { first: IN1, second: IN2 } } } });
    expect(fetchBodies()[2]).toBe(JSON.stringify({
      operationId: 'op_create-account',
      assertion: { credentialId, authenticatorData: 'Yg', clientDataJSON: 'YQ', signature: 'Yw', userHandle },
    }));
    expect(page.holder()?.first).toEqual(OUT1);
    // Delivered after the API confirmed the step: /me, prepare and complete had run.
    expect(requestsBeforeOutput).toBe(3);
    expectNoOutputAnywhere({ result });
  });

  it.each([['well-formed', serverEval], ['malformed', malformedServerPrf]])(
    'never evaluates a %s PRF input in the prepared step, and does not throw', async (_label, extensions) => {
      webauthn.startAuthentication.mockResolvedValue(assertion());
      replies.push(json({ account: null }), json(prepared(extensions)),
        json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null }), json({ account }));
      await openAccount({ identity });
      expect(webauthn.startAuthentication.mock.calls[0][0].optionsJSON).toStrictEqual(today);
    });

  it('delivers nothing for a step that does not confirm', async () => {
    webauthn.startAuthentication.mockResolvedValue({ ...assertion('base64url'), id: b64u(new Uint8Array(32).fill(9)) });
    replies.push(json({ account: null }), json(prepared()));
    const page = received();
    await expect(openAccount({ identity, prf: { inputs: pageInputs, onOutput: page.onOutput } }))
      .rejects.toMatchObject({ code: 'account_credential_mismatch' });
    expect(page.onOutput).not.toHaveBeenCalled();
    expectNoOutputAnywhere();
  });
});

// ── Challenge signing ─────────────────────────────────────────────────────────
describe('challenge signing (signAccountChallenge)', () => {
  it.each(FORMS)('evaluates the page\'s inputs and keeps a %s output out of the result', async (form) => {
    webauthn.startAuthentication.mockResolvedValue(assertion(form));
    const page = received();
    const result = await signAccountChallenge({
      challenge: new Uint8Array(32).fill(4), rpId: 'dexter.cash', allowCredentialIds: [credentialId],
      prf: { onOutput: page.onOutput, inputs: { first: IN1, second: IN2 } },
    });
    expect(webauthn.startAuthentication.mock.calls[0][0].optionsJSON.extensions).toEqual({ prf: { eval: { first: IN1, second: IN2 } } });
    expect(result).toEqual({
      status: 'signed',
      assertion: { credentialId, authenticatorData: 'Yg', clientDataJSON: 'YQ', signature: 'Yw', userHandle },
    });
    expect(page.holder()?.first).toEqual(OUT1);
    expectNoOutputAnywhere({ result });
  });

  it('asks for no PRF without the page\'s request', async () => {
    webauthn.startAuthentication.mockResolvedValue(assertion());
    await signAccountChallenge({ challenge: new Uint8Array(32).fill(4) });
    expect(webauthn.startAuthentication.mock.calls[0][0].optionsJSON).not.toHaveProperty('extensions');
  });

  it('refuses a malformed request in its own result shape, without prompting', async () => {
    const result = await signAccountChallenge({
      challenge: new Uint8Array(32).fill(4), prf: { onOutput: vi.fn(), inputs: { first: bytes(8, 1) } },
    });
    expect(result).toEqual({ status: 'refused', reason: 'invalid_prf_request', detail: 'prf_input_malformed' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('delivers nothing for a credential the page did not allow', async () => {
    webauthn.startAuthentication.mockResolvedValue({ ...assertion('ArrayBuffer'), id: 'b3RoZXI' });
    const page = received();
    const result = await signAccountChallenge({
      challenge: new Uint8Array(32).fill(4), allowCredentialIds: [credentialId], prf: { onOutput: page.onOutput, inputs: { first: IN1 } },
    });
    expect(result).toMatchObject({ status: 'refused', reason: 'credential_not_allowed' });
    expect(page.onOutput).not.toHaveBeenCalled();
  });
});

// ── The popup: never across a window boundary ─────────────────────────────────
describe('the hosted popup', () => {
  it('refuses a PRF request over the popup transport before any window opens', async () => {
    const open = vi.spyOn(window, 'open');
    await expect(signInAccountIdentity({ transport: 'popup', prf: { inputs: pageInputs, onOutput: vi.fn() } }))
      .rejects.toMatchObject({ code: 'prf_requires_first_party' });
    await expect(enrollAccountIdentity({ transport: 'popup', prf: { inputs: pageInputs, onOutput: vi.fn() } }))
      .rejects.toMatchObject({ code: 'prf_requires_first_party' });
    // A third-party site's default transport is the popup.
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://merchant.example/checkout');
    await expect(signInAccountIdentity({ prf: { inputs: pageInputs, onOutput: vi.fn() } })).rejects.toMatchObject({ code: 'prf_requires_first_party' });
    expect(open).not.toHaveBeenCalled();
    expect(records.filter(entry => entry.where === 'fetch')).toEqual([]);
  });

  it('popup page: never asks for PRF, and strips any output from what it posts back to the opener', async () => {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://dexter.cash/connect?op=account-signin');
    // The server asks and the passkey answers with output anyway: neither reaches the opener.
    webauthn.startAuthentication.mockResolvedValue(assertion('base64url'));
    replies.push(json({ options: loginOptions(serverEval) }), json(identityResult));
    const result = await runHostedCeremony({ operation: 'account-signin' });
    expect(webauthn.startAuthentication.mock.calls[0][0].optionsJSON.extensions).toEqual({});
    expect(result).toEqual(identityResult);
    // What dexter-fe's /connect page then posts to the opener (app/connect/page.tsx).
    (window.opener as Window).postMessage({
      v: 1, type: 'dexter-connect:result', requestId: 'r1', op: 'account-signin', ok: true,
      result: { profile: result.profile, credential: result.credential, session: result.session },
    }, 'https://merchant.example');
    expect(JSON.parse(fetchBodies()[1]).credential.clientExtensionResults).toEqual({ prf: {} });
    expectNoOutputAnywhere({ result });
  });

  it('popup page: refuses a hosted request that carries prf', async () => {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://dexter.cash/connect');
    await expect(runHostedCeremony({ operation: 'account-signin', prf: { inputs: pageInputs, onOutput: vi.fn() } } as never))
      .rejects.toMatchObject({ code: 'prf_requires_first_party' });
    expect(records.filter(entry => entry.where === 'fetch')).toEqual([]);
  });

  it('opener: keeps only identity fields from a popup result, so extension output in it is dropped', async () => {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://merchant.example/checkout');
    const popup = { closed: false, close: vi.fn(), postMessage: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    const pending = signInAccountIdentity();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    const requestId = new URL(vi.mocked(window.open).mock.calls[0][0] as string).searchParams.get('requestId');
    const send = (data: unknown) => window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://dexter.cash', source: popup as unknown as WindowProxy, data,
    }));
    send({ v: 1, type: 'dexter-connect:hello', requestId, op: 'account-signin' });
    send({
      v: 1, type: 'dexter-connect:result', requestId, op: 'account-signin', ok: true,
      result: {
        ...identityResult, prf: { first: b64u(OUT1) },
        credential: { ...identityResult.credential, clientExtensionResults: { prf: { results: { first: b64u(OUT1), second: b64u(OUT2) } } } },
      },
    });
    const result = await pending;
    expect(result).toEqual(identityResult);
    expectNoOutputAnywhere({ result });
  });
});
