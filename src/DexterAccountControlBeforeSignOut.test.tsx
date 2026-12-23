// @vitest-environment happy-dom
//
// C7: the control lets the app act BEFORE the session ends, on every ending the control starts itself (Sign out, and a
// session the Account API no longer accepts): `onBeforeSignOut` is called and awaited first, before the request to
// Dexter and before the control forgets the session; a hook that throws or rejects never stops the sign-out.
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, click, flush, type RenderHandle } from './testRender';

const session = vi.hoisted(() => ({ signOut: vi.fn(async (_config: unknown) => undefined) }));
vi.mock('./accountIdentity', async (original) => ({
  ...await original<typeof import('./accountIdentity')>(), signOutAccountIdentity: session.signOut,
}));
const overview = vi.hoisted(() => vi.fn());
vi.mock('./accountOperations', async (original) => ({
  ...await original<typeof import('./accountOperations')>(), getAccountOverview: overview,
}));
const portfolio = vi.hoisted(() => ({ error: null as string | null }));
vi.mock('./useAccountPortfolio', () => ({ useAccountPortfolio: () => ({
  amount: '$1.00', loading: false, partial: false, balances: null, error: portfolio.error, refresh: vi.fn(async () => undefined),
}) }));
vi.mock('framer-motion', async (original) => ({ ...await original<typeof import('framer-motion')>(), useReducedMotion: () => true }));

import { DexterAccountControl } from './DexterAccountControl';
import { resetAccountNamesForTests } from './accountName';
import { currentAccountSession, resetAccountSessionForTests, useDexterAccountSession, type DexterAccountSessionState } from './accountSession';
import { ConnectError } from './types';

const identity = {
  profile: 'account-identity-v1' as const,
  session: { accessToken: 'token-abc', expiresAt: 4_102_444_800, expiresIn: 600, tokenType: 'Bearer' as const },
  credential: { userHandle: 'A'.repeat(22), credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
};

let view: RenderHandle | undefined;
afterEach(async () => {
  await view?.unmount(); view = undefined; vi.clearAllMocks(); vi.unstubAllGlobals();
  resetAccountNamesForTests(); resetAccountSessionForTests(); sessionStorage.clear();
  portfolio.error = null;
  session.signOut.mockImplementation(async () => undefined);
});
const button = (label: string) => Array.from(view!.container.querySelectorAll('button'))
  .find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === label)!;

/** Whether the browser's own sign-in still holds the session, read live. */
const isSignedIn = () => currentAccountSession() !== null;
let store!: DexterAccountSessionState;
function Page() { store = useDexterAccountSession(); return null; }

/** The control on the browser's own sign-in, signed in and open. */
async function signedIn(props: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn());
  overview.mockResolvedValue({ owner: { name: 'Branch', kind: 'person' }, passkey: null });
  view = await render(<><Page/><DexterAccountControl {...props}/></>);
  await flush();
  await click(button('Open Dexter Account'));
  await act(async () => store.accept(identity));
  await flush(); await flush();
  expect(isSignedIn()).toBe(true);
}

describe('C7: onBeforeSignOut runs first on every ending the control starts', () => {
  it('runs, and is awaited, before the request to Dexter and before the session is forgotten; onSignOut after', async () => {
    const order: string[] = [];
    let finish: () => void = () => undefined;
    const onBeforeSignOut = vi.fn(() => new Promise<void>(resolve => {
      order.push(`before (signed in: ${isSignedIn()})`);
      finish = resolve;
    }));
    session.signOut.mockImplementation(async () => { order.push(`request (signed in: ${isSignedIn()})`); });
    const onSignOut = vi.fn(() => { order.push(`onSignOut (signed in: ${isSignedIn()})`); });
    await signedIn({ onBeforeSignOut, onSignOut });
    await click(button('Sign out'));
    await flush();
    // The hook has not finished: nothing else has happened yet.
    expect(order).toEqual(['before (signed in: true)']);
    expect(session.signOut).not.toHaveBeenCalled();
    expect(isSignedIn()).toBe(true);
    await act(async () => { finish(); });
    await flush();
    expect(order).toEqual(['before (signed in: true)', 'request (signed in: true)', 'onSignOut (signed in: false)']);
    expect(onBeforeSignOut).toHaveBeenCalledOnce();
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('runs when Dexter\'s sign-out then fails; the token session is still forgotten and onSignOut still runs', async () => {
    const onBeforeSignOut = vi.fn(async () => undefined);
    const onSignOut = vi.fn();
    session.signOut.mockImplementation(async () => { throw new ConnectError('account_unavailable'); });
    await signedIn({ onBeforeSignOut, onSignOut });
    await click(button('Sign out'));
    await flush();
    expect(onBeforeSignOut).toHaveBeenCalledOnce();
    expect(session.signOut).toHaveBeenCalledOnce();
    expect(isSignedIn()).toBe(false);
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it.each([
    ['throws', () => { throw new Error('the app failed'); }],
    ['rejects', async () => { throw new Error('the app failed'); }],
  ])('a hook that %s does not stop the sign-out', async (_name, hook) => {
    const onBeforeSignOut = vi.fn(hook);
    const onSignOut = vi.fn();
    await signedIn({ onBeforeSignOut, onSignOut });
    await click(button('Sign out'));
    await flush();
    expect(onBeforeSignOut).toHaveBeenCalledOnce();
    expect(session.signOut).toHaveBeenCalledWith({ identity });
    expect(isSignedIn()).toBe(false);
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('a session the Account API no longer accepts: the hook runs before the control forgets it, then onSignOut', async () => {
    const order: string[] = [];
    const onBeforeSignOut = vi.fn(async () => { order.push(`before (signed in: ${isSignedIn()})`); });
    const onSignOut = vi.fn(() => { order.push(`onSignOut (signed in: ${isSignedIn()})`); });
    await signedIn({ onBeforeSignOut, onSignOut });
    portfolio.error = 'unauthorized';
    await view!.rerender(<><Page/><DexterAccountControl onBeforeSignOut={onBeforeSignOut} onSignOut={onSignOut}/></>);
    await flush(); await flush();
    expect(order).toEqual(['before (signed in: true)', 'onSignOut (signed in: false)']);
    expect(session.signOut).not.toHaveBeenCalled();
  });

  // C12: the hook is told whose session and why.
  it('is told { credentialId, reason: \'pressed\' } for Sign out', async () => {
    const onBeforeSignOut = vi.fn(async (_ending: unknown) => undefined);
    await signedIn({ onBeforeSignOut });
    await click(button('Sign out'));
    await flush();
    expect(onBeforeSignOut).toHaveBeenCalledWith({ credentialId: identity.credential.credentialId, reason: 'pressed' });
  });

  it('is told { credentialId, reason: \'ended\' } for a session the Account API stopped accepting', async () => {
    const onBeforeSignOut = vi.fn(async (_ending: unknown) => undefined);
    const onSignOut = vi.fn();
    await signedIn({ onBeforeSignOut, onSignOut });
    portfolio.error = 'unauthorized';
    await view!.rerender(<><Page/><DexterAccountControl onBeforeSignOut={onBeforeSignOut} onSignOut={onSignOut}/></>);
    await flush(); await flush();
    expect(onBeforeSignOut).toHaveBeenCalledWith({ credentialId: identity.credential.credentialId, reason: 'ended' });
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('a hook that takes no argument still works', async () => {
    let ran = 0;
    const onSignOut = vi.fn();
    await signedIn({ onBeforeSignOut: () => { ran += 1; }, onSignOut });
    await click(button('Sign out'));
    await flush();
    expect(ran).toBe(1);
    expect(isSignedIn()).toBe(false);
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  // C8: a sign-out cannot be held, and after the wait only the session that ended is forgotten.
  it('a hook that never settles: the sign-out goes on after 3 seconds', async () => {
    const onBeforeSignOut = vi.fn(() => new Promise<void>(() => undefined));
    const onSignOut = vi.fn();
    await signedIn({ onBeforeSignOut, onSignOut });
    await click(button('Sign out'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_500)); });
    expect(session.signOut).not.toHaveBeenCalled();
    expect(isSignedIn()).toBe(true);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)); });
    await flush();
    expect(session.signOut).toHaveBeenCalledWith({ identity });
    expect(isSignedIn()).toBe(false);
    expect(onSignOut).toHaveBeenCalledOnce();
  }, 10_000);

  it('Sign out: the same passkey\'s session renewed during the wait is still signed out, and onSignOut runs', async () => {
    let finish: () => void = () => undefined;
    const onBeforeSignOut = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const onSignOut = vi.fn();
    await signedIn({ onBeforeSignOut, onSignOut });
    await click(button('Sign out'));
    await flush();
    // The store renews the same person's session (another token) while the hook runs.
    await act(async () => store.accept({ ...identity, session: { ...identity.session, accessToken: 'token-renewed' } }));
    await act(async () => { finish(); });
    await flush(); await flush();
    expect(session.signOut).toHaveBeenCalledWith({ identity });
    expect(isSignedIn()).toBe(false);
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('Sign out: another passkey\'s sign-in that arrives during the wait stays, and onSignOut is not called', async () => {
    let finish: () => void = () => undefined;
    const onBeforeSignOut = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const onSignOut = vi.fn();
    await signedIn({ onBeforeSignOut, onSignOut });
    await click(button('Sign out'));
    await flush();
    const other = { ...identity, session: { ...identity.session, accessToken: 'token-other' },
      credential: { ...identity.credential, credentialId: 'b3RoZXItcGFzc2tleQ' } };
    await act(async () => store.accept(other));
    await act(async () => { finish(); });
    await flush(); await flush();
    expect(currentAccountSession()?.credential.credentialId).toBe('b3RoZXItcGFzc2tleQ');
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it('a session the API stopped accepting, renewed (same passkey, another token) during the wait: the live one stays, onSignOut is not called', async () => {
    let finish: () => void = () => undefined;
    const onBeforeSignOut = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const onSignOut = vi.fn();
    await signedIn({ onBeforeSignOut, onSignOut });
    portfolio.error = 'unauthorized';
    await view!.rerender(<><Page/><DexterAccountControl onBeforeSignOut={onBeforeSignOut} onSignOut={onSignOut}/></>);
    await flush();
    expect(onBeforeSignOut).toHaveBeenCalledOnce();
    // Someone signs in again during the wait.
    portfolio.error = null;
    const next = { ...identity, session: { ...identity.session, accessToken: 'token-next' } };
    await act(async () => store.accept(next));
    await act(async () => { finish(); });
    await flush(); await flush();
    expect(currentAccountSession()?.session).toMatchObject({ accessToken: 'token-next' });
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it('without the hook, onSignOut is exactly as before: after the request, once, with the session forgotten', async () => {
    const onSignOut = vi.fn();
    await signedIn({ onSignOut });
    await click(button('Sign out'));
    await flush();
    expect(session.signOut).toHaveBeenCalledWith({ identity });
    expect(isSignedIn()).toBe(false);
    expect(onSignOut).toHaveBeenCalledOnce();
  });
});
