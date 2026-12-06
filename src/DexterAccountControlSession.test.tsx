// @vitest-environment happy-dom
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
vi.mock('./useAccountPortfolio', () => ({ useAccountPortfolio: () => ({
  amount: '$1.00', loading: false, partial: false, balances: null, error: null, refresh: vi.fn(async () => undefined),
}) }));
vi.mock('framer-motion', async (original) => ({ ...await original<typeof import('framer-motion')>(), useReducedMotion: () => true }));

import { DexterAccountControl } from './DexterAccountControl';
import { resetAccountNamesForTests } from './accountName';
import { resetAccountSessionForTests, useDexterAccountSession, type DexterAccountSessionState } from './accountSession';

const identity = {
  profile: 'account-identity-v1' as const,
  session: { accessToken: 'token-abc', expiresAt: 4_102_444_800, expiresIn: 600, tokenType: 'Bearer' as const },
  credential: { userHandle: 'A'.repeat(22), credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
};

let view: RenderHandle | undefined;
afterEach(async () => {
  await view?.unmount(); view = undefined; vi.clearAllMocks(); vi.unstubAllGlobals();
  resetAccountNamesForTests(); resetAccountSessionForTests(); sessionStorage.clear();
});
const button = (label: string) => Array.from(view!.container.querySelectorAll('button'))
  .find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === label)!;

describe('Account mode on the browser\'s own sign-in', () => {
  it('needs no wiring: it reads, names and signs out the session useDexterAccountSession keeps', async () => {
    vi.stubGlobal('fetch', vi.fn());
    overview.mockResolvedValue({ owner: { name: 'Branch', kind: 'person' }, passkey: null });
    let store!: DexterAccountSessionState;
    function Page() { store = useDexterAccountSession(); return null; }
    const onSignOut = vi.fn();
    view = await render(<><Page/><DexterAccountControl onSignOut={onSignOut}/></>);
    await flush();
    await click(button('Open Dexter Account'));
    expect(view.container.querySelector('.dx-account-choices')).not.toBeNull();
    await act(async () => store.accept(identity));
    await flush(); await flush();
    expect(view.container.querySelector('h3')!.textContent).toBe('Branch');
    expect(view.container.textContent).toContain('$1.00');
    await click(button('Sign out'));
    await flush();
    expect(session.signOut).toHaveBeenCalledWith({ identity });
    expect(store.identity).toBeNull();
    expect(onSignOut).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem('dexter.account.credential-session.v1')).toBeNull();
  });

  it('leaves the browser\'s session alone when the host passes its own', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    sessionStorage.setItem('dexter.account.credential-session.v1', 'saved');
    view = await render(<DexterAccountControl accountIdentity={null}/>);
    await flush();
    expect(fetch).not.toHaveBeenCalled();
  });
});
