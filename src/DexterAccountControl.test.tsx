// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, click, keydown, type as typeText, type RenderHandle } from './testRender';
import { DexterAccountControl } from './DexterAccountControl';
import { ConnectError } from './types';
import type { UseDexterConnection } from './useDexterConnection';

const credentials = vi.hoisted(() => ({ enroll: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }));
vi.mock('./accountIdentity', () => ({ enrollAccountIdentity: credentials.enroll, signInAccountIdentity: credentials.signIn, signOutAccountIdentity: credentials.signOut }));
const creation = vi.hoisted(() => vi.fn());
vi.mock('./enroll', () => ({ createWallet: creation }));
vi.mock('./popup', () => ({ shouldUsePopup: () => false }));
const balance = vi.hoisted(() => vi.fn(() => ({ amount: '$236.00', loading: false, partial: false, refresh: vi.fn(async () => undefined) })));
vi.mock('./useAccountPortfolio', () => ({ useAccountPortfolio: balance }));
vi.mock('framer-motion', async (original) => ({ ...await original<typeof import('framer-motion')>(), useReducedMotion: () => true }));
let view: RenderHandle | undefined;
afterEach(async () => { await view?.unmount(); view = undefined; vi.clearAllMocks(); vi.unstubAllGlobals(); });

function connection(ready = false): UseDexterConnection {
  return {
    model: { intent: 'wallet', stage: ready ? 'ready' : 'connect', primaryAction: ready ? 'use_another_wallet' : 'connect', permissions: {
      capabilities: [], walletIdentityVisible: ready, walletDataVisible: ready, ownerWalletUseEnabled: ready, accountContentVisible: ready, agentAuthorityVisible: false,
    } },
    identity: { kind: ready ? 'bound' : 'none', userHandle: ready ? 'AAAAAAAAAAAAAAAAAAAAAA' : null, walletLabel: ready ? 'BranchWallet' : null,
      hasWallet: ready, hasPasskeyVault: ready, hasAccount: ready, hasAccountAccess: ready, quarantined: false },
    relation: {} as UseDexterConnection['relation'], operation: 'idle', error: null,
    activeWallet: ready ? { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', label: 'BranchWallet', vaultPda: '11111111111111111111111111111111', swigAddress: null,
      walletAddress: '11111111111111111111111111111111', receiveAddress: 'So11111111111111111111111111111111111111112', network: 'solana-mainnet' } : null,
    connect: vi.fn(), useAnotherDexterWallet: vi.fn(), retry: vi.fn(), disconnectDexter: vi.fn(), removeFromThisDevice: vi.fn(),
  };
}
const accountIdentity = {
  profile: 'account-identity-v1' as const,
  session: { accessToken: 'token-abc', expiresAt: 2_000_000_000, expiresIn: 600, tokenType: 'Bearer' as const },
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
};
function button(label: string): HTMLButtonElement {
  const found = Array.from(view!.container.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label);
  if (!found) throw new Error(`Missing button ${label}`);
  return found;
}
async function open() { await click(button('Open Dexter account')); }
function clipboard(writeText: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText }, configurable: true } }));
}

 describe('shared account control', () => {
  it.each([['account_identity_wallet_passkey', 'This passkey is from your Dexter Wallet'], ['credential_unknown', 'This passkey isn’t a Dexter Account passkey']])(
    'answers %s in the header with the one screen, never "could not verify", and goes on to making an Account', async (code, title) => {
    const access = { signedIn: false, loading: false, accept: vi.fn(), clear: vi.fn() };
    credentials.signIn.mockRejectedValueOnce(new ConnectError(code));
    view = await render(<DexterAccountControl connection={connection()} credentialAccess={access}/>);
    await open(); await click(button('Connect Dexter'));
    expect(view.container.querySelector('h2')!.textContent).toBe(title);
    expect(view.container.textContent).not.toMatch(/could not verify|try signing in again/i);
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    await click(button('Make a Dexter Account'));
    expect(view.container.querySelector('h2')!.textContent).toBe('Welcome to Dexter');
    expect(button('Create my Account').disabled).toBe(false);
    await click(button('Close')); await open();
    expect(view.container.textContent).not.toContain(title);
  });

  it('Sign out ends the session on Dexter\'s servers before this browser forgets it, and forgets it even when they do not answer', async () => {
    for (const answer of ['ended', 'unreachable']) {
      const order: string[] = [], access = { signedIn: true, loading: false, accept: vi.fn(), clear: vi.fn(() => { order.push('forgotten here'); }), identity: accountIdentity };
      credentials.signOut.mockImplementationOnce(async () => { order.push('asked Dexter'); if (answer !== 'ended') throw new ConnectError('account_identity_unavailable'); });
      view = await render(<DexterAccountControl connection={connection()} credentialAccess={access}/>);
      await open(); await click(button('Sign out'));
      expect(credentials.signOut).toHaveBeenLastCalledWith({ identity: accountIdentity, signal: expect.any(AbortSignal) });
      expect(order).toEqual(['asked Dexter', 'forgotten here']);
      expect(view.container.querySelector('[role="dialog"]')).toBeNull();
      await view.unmount(); view = undefined;
    }
  });

  it('uses credential ceremonies for the opted-in guest header and preserves the wallet action', async () => {
    const c = connection(), access = { signedIn: false, loading: false, accept: vi.fn(), clear: vi.fn() };
    const result = { profile: 'account-identity-v1' };
    credentials.signIn.mockResolvedValue(result); credentials.enroll.mockResolvedValue(result);
    view = await render(<DexterAccountControl connection={c} credentialAccess={access}/>);
    await open(); await click(button('Connect Dexter'));
    expect(access.accept).toHaveBeenCalledWith(result);
    await open(); await click(button('Create an account')); await click(button('Create my Account'));
    expect(credentials.enroll).toHaveBeenCalledOnce();
    expect(access.accept).toHaveBeenCalledTimes(2);
    expect(creation).not.toHaveBeenCalled(); expect(c.connect).not.toHaveBeenCalled();
    // The panel stays open and says so; the old Wallet's sign-in is offered nowhere to somebody without one here.
    expect([...view.container.querySelectorAll('button')].map(item => item.textContent)).not.toContain('Use an existing wallet');
  });
  it('exposes no wallet summary to an identity-only person and signs out of that profile', async () => {
    const c = connection(), access = { signedIn: true, loading: false, accept: vi.fn(), clear: vi.fn() };
    view = await render(<DexterAccountControl connection={c} credentialAccess={access}/>);
    await open();
    expect(view.container.textContent).toContain('signed in with your passkey');
    expect(balance).not.toHaveBeenCalled();
    expect(view.container.querySelector('a[href*="wallet"]')).toBeNull();
    await click(button('Sign out'));
    expect(access.clear).toHaveBeenCalledOnce(); expect(c.disconnectDexter).not.toHaveBeenCalled();
  });

  it('ships its marks and styling without site asset paths, with one guest panel brand', async () => {
    const c = connection();
    view = await render(<DexterAccountControl connection={c}/>);
    await open();
    expect(view.container.querySelector('.dx-account-identity svg')).not.toBeNull();
    expect(button('Connect Dexter').querySelector('svg')).toBeNull();
    expect(view.container.querySelector('[src^="/assets"]')).toBeNull();
    expect(view.container.querySelector('style')?.textContent).toContain('.dx-account-panel');
    expect(button('Create an account')).toBeTruthy();
    await click(button('Connect Dexter'));
    expect(c.connect).toHaveBeenCalledTimes(1);
    expect(button('Open Dexter account').getAttribute('aria-expanded')).toBe('false');
    expect(balance).not.toHaveBeenCalled();
  });

  it('provides balance and money actions by default and keeps connection actions under the gear', async () => {
    const c = connection(true);
    view = await render(<DexterAccountControl connection={c} accountIdentity={accountIdentity}/>);
    expect(balance).not.toHaveBeenCalled();
    await open();
    expect(balance).toHaveBeenCalledWith(accountIdentity);
    expect(view.container.textContent).toContain('$236.00');
    const money = Array.from(view.container.querySelectorAll('.dx-account-moneyActions a'));
    expect(money.map(a => a.textContent)).toEqual(['Send', 'Receive']);
    for (const a of money) expect(a.getAttribute('href')).toBe('https://dexter.cash/account?dexter_account=AAAAAAAAAAAAAAAAAAAAAA');
    for (const a of Array.from(view.container.querySelectorAll('a'))) expect(a.getAttribute('href')).not.toContain('/wallet');
    expect(view.container.textContent).not.toContain('Switch account');
    await click(button('Account settings'));
    await click(button('Switch account'));
    expect(c.useAnotherDexterWallet).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).not.toMatch(/remove|forget|eject/i);
    await click(button('Disconnect Dexter'));
    expect(c.disconnectDexter).toHaveBeenCalledTimes(1);
    expect(c.removeFromThisDevice).not.toHaveBeenCalled();
  });

  it('reads no balance for the default summary without an Account session', async () => {
    view = await render(<DexterAccountControl connection={connection(true)}/>);
    await open();
    expect(balance).toHaveBeenCalledWith(null);
  });

  it('shows the Account balance to a passkey-only owner when the host passes the Account session', async () => {
    const access = { signedIn: true, loading: false, accept: vi.fn(), clear: vi.fn() };
    view = await render(<DexterAccountControl connection={connection()} credentialAccess={access} accountIdentity={accountIdentity}/>);
    await open();
    expect(balance).toHaveBeenCalledWith(accountIdentity);
    expect(view.container.textContent).toContain('$236.00');
    expect(view.container.querySelector('.dx-account-balance')?.getAttribute('href')).toBe('https://dexter.cash/account?dexter_account=AAAAAAAAAAAAAAAAAAAAAA');
  });

  it('opens the selected wallet from the account name using the host link adapter', async () => {
    const c = connection(true);
    view = await render(<DexterAccountControl connection={c} LinkComponent={props => <a {...props} data-host-link="true"/>}/>);
    await open();
    const link = view.container.querySelector('h3 a')!;
    expect(link.textContent).toBe('BranchWallet');
    expect(link.getAttribute('data-host-link')).toBe('true');
    expect(link.getAttribute('href')).toBe('https://dexter.cash/account?dexter_account=AAAAAAAAAAAAAAAAAAAAAA');
    await click(link);
    expect(button('Open Dexter account').getAttribute('aria-expanded')).toBe('false');
  });

  it('copies the receive address and reports success only after the clipboard accepts it', async () => {
    let finish!: () => void;
    const writeText = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    clipboard(writeText);
    const c = connection(true);
    view = await render(<DexterAccountControl connection={c}/>);
    await open();
    expect(button('Copy receive address').textContent).toContain('So11…1112');
    await click(button('Copy receive address'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(c.activeWallet!.receiveAddress);
    expect(writeText).not.toHaveBeenCalledWith(c.activeWallet!.walletAddress);
    expect(button('Copy receive address').disabled).toBe(true);
    expect(view.container.textContent).not.toContain('Copied');
    await act(async () => finish());
    expect(view.container.querySelector('.dx-account-copyFeedback')?.textContent).toBe('Copied');
    expect(button('Copy receive address').disabled).toBe(false);
  });

  it.each(['switch', 'disconnect', 'verification loss'])('ignores an old clipboard completion after %s', async change => {
    let finish!: () => void;
    const writeText = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    clipboard(writeText);
    const c = connection(true);
    view = await render(<DexterAccountControl connection={c}/>);
    await open();
    await click(button('Copy receive address'));
    let next = connection();
    if (change === 'switch') next = {
      ...c,
      identity: { ...c.identity, userHandle: 'BBBBBBBBBBBBBBBBBBBBBB', walletLabel: 'Other account' },
      activeWallet: { ...c.activeWallet!, userHandle: 'BBBBBBBBBBBBBBBBBBBBBB', receiveAddress: 'SysvarRent111111111111111111111111111111111' },
    };
    if (change === 'verification loss') next = { ...c, model: { ...c.model, stage: 'checking', permissions: connection().model.permissions } };
    await view!.rerender(<DexterAccountControl connection={next}/>);
    await act(async () => finish());
    expect(view!.container.textContent).not.toContain('Copied');
    if (change === 'switch') {
      expect(button('Copy receive address').title).toBe(next.activeWallet!.receiveAddress);
      expect(view!.container.querySelector('h3 a')?.getAttribute('href')).toContain('dexter_account=BBBBBBBBBBBBBBBBBBBBBB');
      expect(button('Copy receive address').disabled).toBe(false);
    } else {
      expect(view!.container.querySelector('.dx-account-copy')).toBeNull();
      expect(view!.container.querySelector('h3 a')).toBeNull();
    }
  });

  it.each(['Switch account', 'Disconnect Dexter'])('withdraws wallet header actions during %s', async action => {
    const c = connection(true);
    let finish!: () => void;
    if (action === 'Switch account') c.useAnotherDexterWallet = vi.fn(() => new Promise<Awaited<ReturnType<UseDexterConnection['useAnotherDexterWallet']>>>(resolve => { finish = () => resolve({} as never); }));
    else c.disconnectDexter = vi.fn(() => new Promise<boolean>(resolve => { finish = () => resolve(true); }));
    view = await render(<DexterAccountControl connection={c}/>);
    await open();
    await click(button('Account settings'));
    await click(button(action));
    expect(view.container.querySelector('.dx-account-copy')).toBeNull();
    expect(view.container.querySelector('h3 a')).toBeNull();
    await act(async () => finish());
  });

  it('keeps clipboard failure distinct from success and lets the user retry', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
    clipboard(writeText);
    view = await render(<DexterAccountControl connection={connection(true)}/>);
    await open();
    await click(button('Copy receive address'));
    expect(view.container.querySelector('.dx-account-copyFeedback')?.textContent).toBe('Copy failed. Try again.');
    expect(view.container.textContent).not.toContain('Copied');
    expect(button('Copy receive address').disabled).toBe(false);
    await click(button('Copy receive address'));
    expect(view.container.querySelector('.dx-account-copyFeedback')?.textContent).toBe('Copied');
  });

  it('reports an unavailable clipboard without claiming the address was copied', async () => {
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: undefined, configurable: true } }));
    view = await render(<DexterAccountControl connection={connection(true)}/>);
    await open();
    await click(button('Copy receive address'));
    expect(view.container.querySelector('.dx-account-copyFeedback')?.textContent).toBe('Copy failed. Try again.');
    expect(view.container.textContent).not.toContain('Copied');
  });

  it('never substitutes the control address when the receive address is absent', async () => {
    const c = connection(true);
    view = await render(<DexterAccountControl connection={{ ...c, activeWallet: { ...c.activeWallet!, receiveAddress: null } }}/>);
    await open();
    expect(view.container.querySelector('.dx-account-copy')).toBeNull();
    expect(view.container.querySelector('h3 a')).not.toBeNull();
  });

  it('shows welcome only on creation with equal Sign in and Create choices', async () => {
    const c = connection();
    view = await render(<DexterAccountControl connection={c}/>);
    await open();
    expect(view.container.querySelector('h2')).toBeNull();
    await click(button('Create an account'));
    const heading = view.container.querySelector('h2')!;
    expect(heading.textContent).toBe('Welcome to Dexter');
    expect(view.container.querySelector('[role="dialog"]')?.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(document.activeElement).toBe(heading);
    const create = button('Create my Account');
    const signIn = button('Sign in');
    const hint = 'Either way, your device asks for a passkey.';
    expect(document.getElementById(create.getAttribute('aria-describedby')!)?.textContent).toBe(hint);
    expect(document.getElementById(signIn.getAttribute('aria-describedby')!)?.textContent).toBe(hint);
    expect(signIn.closest('.dx-cwp__choices')).toBe(create.closest('.dx-cwp__choices'));
    expect(view.container.textContent).not.toContain('Sign in instead');
    expect(view.container.querySelector('details')?.open).toBe(false);
    await click(button('Close'));
    expect(document.activeElement).toBe(button('Open Dexter account'));
    expect(creation).not.toHaveBeenCalled();
    expect(c.connect).not.toHaveBeenCalled();
    await open();
    await click(button('Create an account'));
    await click(button('Sign in'));
    expect(c.connect).toHaveBeenCalledOnce();
    expect(credentials.enroll).not.toHaveBeenCalled();
  });

  it.each([false, true])('leaves the next focus or reopened menu alone after late sign-in (reopen=%s)', async reopen => {
    let finish!: () => void;
    const c = connection();
    c.connect = vi.fn(() => new Promise<Awaited<ReturnType<typeof c.connect>>>(resolve => { finish = () => resolve({} as never); }));
    view = await render(<DexterAccountControl connection={c}/>);
    await open();
    await click(button('Connect Dexter'));
    const field = document.createElement('input');
    view.container.append(field);
    await act(async () => field.focus());
    expect(button('Open Dexter account').getAttribute('aria-expanded')).toBe('false');
    if (reopen) await open();
    await act(async () => finish());
    if (reopen) expect(button('Close Dexter account').getAttribute('aria-expanded')).toBe('true');
    else expect(document.activeElement).toBe(field);
  });

  it('creates a Dexter Account, never a closed Vault wallet, and says where it works', async () => {
    credentials.enroll.mockResolvedValue({ profile: 'account-identity-v1' });
    const c = connection();
    view = await render(<DexterAccountControl connection={c}/>);
    await open();
    await click(button('Create an account'));
    await click(view.container.querySelector('summary'));
    await typeText(view.container.querySelector('input'), 'Branch');
    await click(button('Create my Account'));
    expect(credentials.enroll).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'Branch' }));
    expect(creation).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain("Your Dexter Account is ready. It works at dexter.cash; this app can't use it yet.");
    expect(c.connect).not.toHaveBeenCalled();
  });

  it('lets a wallet-only connection finish host sign-in with its exact account', async () => {
    const ready = connection(true);
    const walletOnly = { ...ready, model: { ...ready.model, permissions: { ...ready.model.permissions, accountContentVisible: false } } };
    view = await render(<DexterAccountControl connection={walletOnly}/>);
    await open();
    await click(button('Account settings'));
    await click(button('Sign in to this app'));
    expect(walletOnly.connect).toHaveBeenCalledExactlyOnceWith({ userHandle: 'AAAAAAAAAAAAAAAAAAAAAA' });
  });

  it('withdraws private data when verification is lost, even with retained profile and menu items', async () => {
    const c = connection(true);
    const props = { profile: { name: 'Owner', email: 'private@example.com' }, items: [{ id:'seller', label:'Your servers', href:'/origins', requires:'account' as const }] };
    view = await render(<DexterAccountControl connection={c} {...props}/>);
    await open();
    expect(view.container.textContent).toContain('Your servers');
    const guest = connection();
    const checking: UseDexterConnection = { ...guest, model: { ...guest.model, stage: 'checking' } };
    await view.rerender(<DexterAccountControl connection={checking} {...props}/>);
    expect(view.container.textContent).not.toContain('$236.00');
    expect(view.container.textContent).not.toContain('private@example.com');
    expect(view.container.textContent).not.toContain('Your servers');
    expect(view.container.textContent).toContain('Checking your connection...');
  });

  it('uses configured app destinations and supports disabling hosted links', async () => {
    view = await render(<DexterAccountControl connection={connection(true)} navigation={{ money: {href:'/money'}, send:false, profile:false }} />);
    await open();
    expect(view.container.querySelector('a[href="/money"]')).not.toBeNull();
    expect(view.container.querySelector('h3 a')?.getAttribute('href')).toBe('/money');
    expect(view.container.querySelector('a[href$="/withdraw"]')).toBeNull();
    expect(view.container.querySelector('a[href$="/profile"]')).toBeNull();
    await view.rerender(<DexterAccountControl connection={connection(true)} navigation={{ money: false }}/>);
    expect(view.container.querySelector('h3 a')).toBeNull();
  });

  it('can use a host portfolio reader without making a second SDK request', async () => {
    view = await render(<DexterAccountControl connection={connection(true)} renderSummary={()=><div>Host balance</div>}/>);
    await open();
    expect(view.container.textContent).toContain('Host balance');
    expect(balance).not.toHaveBeenCalled();
    expect(view.container.querySelector('h3 a')?.getAttribute('href')).toContain('dexter_account=AAAAAAAAAAAAAAAAAAAAAA');
    expect(button('Copy receive address').title).toBe(connection(true).activeWallet!.receiveAddress);
  });

  it('has instance-specific IDs and restores focus after Escape', async () => {
    view = await render(<><DexterAccountControl connection={connection()}/><DexterAccountControl connection={connection()}/></>);
    const triggers = Array.from(view.container.querySelectorAll('button'));
    expect(triggers[0].getAttribute('aria-controls')).not.toBe(triggers[1].getAttribute('aria-controls'));
    await click(triggers[0]);
    await act(async () => button('Connect Dexter').focus());
    await keydown(window.document.body, 'Escape');
    expect(document.activeElement).toBe(triggers[0]);
  });
});
