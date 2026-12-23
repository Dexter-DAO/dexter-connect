// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, click, keydown, flush, type RenderHandle } from './testRender';
import { DexterAccountControl } from './DexterAccountControl';
import { ConnectError } from './types';
import { resetAccountNamesForTests } from './accountName';

const session = vi.hoisted(() => ({ signOut: vi.fn(async () => undefined) }));
vi.mock('./accountIdentity', () => ({ signInAccountIdentity: vi.fn(), signOutAccountIdentity: session.signOut }));
const overview = vi.hoisted(() => vi.fn());
vi.mock('./accountOperations', () => ({ getAccountOverview: overview }));
const balance = vi.hoisted(() => vi.fn(() => ({
  amount: '$236.00' as string | null, loading: false, partial: false, balances: null, error: null as string | null,
  refresh: vi.fn(async () => undefined),
})));
vi.mock('./useAccountPortfolio', () => ({ useAccountPortfolio: balance }));
vi.mock('framer-motion', async (original) => ({ ...await original<typeof import('framer-motion')>(), useReducedMotion: () => true }));

let view: RenderHandle | undefined;
// The Account's name is remembered for the page; each test starts from a fresh page.
afterEach(async () => { await view?.unmount(); view = undefined; vi.clearAllMocks(); resetAccountNamesForTests(); });

const identity = {
  profile: 'account-identity-v1' as const,
  session: { accessToken: 'token-abc', expiresAt: 2_000_000_000, expiresIn: 600, tokenType: 'Bearer' as const },
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
};
const me = (owner: string | null, passkey: string | null = 'My laptop') => ({
  account: null, network: 'test', unsettled: null, receiveReady: true,
  owner: { name: owner, kind: 'person' }, passkey: { name: passkey, createdAt: null },
});

function byText(selector: string, label: string): HTMLElement {
  const found = Array.from(view!.container.querySelectorAll<HTMLElement>(selector))
    .find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === label);
  if (!found) throw new Error(`Missing ${selector} ${label}`);
  return found;
}
const heading = () => view!.container.querySelector('h3')?.textContent;
async function open(label = 'Open Dexter Account') { await click(byText('button', label)); await flush(); }

describe('Account mode', () => {
  it('offers Sign in and Create side by side when signed out, both to the Dexter Account', async () => {
    view = await render(<DexterAccountControl accountIdentity={null}/>);
    await open();
    expect(heading()).toBe('Dexter Account');
    const choices = view.container.querySelector('.dx-account-choices')!;
    const links = Array.from(choices.querySelectorAll('a'));
    expect(links.map(link => [link.textContent, link.getAttribute('href'), link.className])).toEqual([
      ['Sign in', 'https://dexter.cash/account', ''], ['Create', 'https://dexter.cash/account', ''],
    ]);
    expect(view.container.textContent).not.toMatch(/wallet|Sign out/i);
    expect(overview).not.toHaveBeenCalled();
    expect(balance).not.toHaveBeenCalled();
  });

  it('shows the owner\'s name, the dollar balance and the Account\'s places when signed in', async () => {
    overview.mockResolvedValue(me('Branch'));
    view = await render(<DexterAccountControl accountIdentity={identity} onSignOut={vi.fn()}/>);
    await open();
    expect(heading()).toBe('Branch');
    expect(balance).toHaveBeenCalledWith(identity);
    expect(view.container.textContent).toContain('$236.00');
    for (const label of ['Send', 'Receive', 'Agents']) {
      const href = new URL(byText('a', label).getAttribute('href')!);
      expect(`${href.origin}${href.pathname}`).toBe('https://dexter.cash/account');
    }
    expect(view.container.textContent).not.toMatch(/Connect a wallet|Dexter Wallet|Solana|devnet|mainnet/i);
    expect(view.container.querySelector('.dx-account-choices')).toBeNull();
  });

  it('falls back to the passkey\'s name, and never to a stand-in like Dexter Wallet', async () => {
    overview.mockResolvedValue(me(null));
    view = await render(<DexterAccountControl accountIdentity={identity}/>);
    await open();
    expect(heading()).toBe('My laptop');
    await view.unmount();
    resetAccountNamesForTests();
    overview.mockResolvedValue(me('Dexter Wallet', 'Dexter'));
    view = await render(<DexterAccountControl accountIdentity={identity}/>);
    await open();
    expect(heading()).toBe('Dexter Account');
  });

  it('uses the host\'s name when it passes one, without reading /me', async () => {
    view = await render(<DexterAccountControl accountIdentity={identity} accountName="Acme Treasury"/>);
    await open();
    expect(heading()).toBe('Acme Treasury');
    expect(overview).not.toHaveBeenCalled();
  });

  it('signs out on Dexter\'s servers, then lets the host forget the session, and returns focus', async () => {
    overview.mockResolvedValue(me('Branch'));
    const order: string[] = [];
    session.signOut.mockImplementation(async () => { order.push('server'); });
    const onSignOut = vi.fn(() => { order.push('host'); });
    view = await render(<DexterAccountControl accountIdentity={identity} onSignOut={onSignOut}/>);
    await open();
    await click(byText('button', 'Sign out'));
    await flush();
    expect(session.signOut).toHaveBeenCalledWith({ identity });
    expect(order).toEqual(['server', 'host']);
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(byText('button', 'Open Dexter Account'));
  });

  it('still forgets the session when the server could not be reached', async () => {
    overview.mockResolvedValue(me('Branch'));
    session.signOut.mockRejectedValueOnce(new ConnectError('account_identity_unavailable'));
    const onSignOut = vi.fn();
    view = await render(<DexterAccountControl accountIdentity={identity} onSignOut={onSignOut}/>);
    await open();
    await click(byText('button', 'Sign out'));
    await flush();
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('signs out when the Account API no longer accepts the session', async () => {
    overview.mockResolvedValue(me('Branch'));
    balance.mockReturnValueOnce({ ...balance(), amount: null, error: 'unauthorized' });
    const onSignOut = vi.fn();
    view = await render(<DexterAccountControl accountIdentity={identity} onSignOut={onSignOut}/>);
    await open();
    expect(onSignOut).toHaveBeenCalled();
  });

  it('links to finish opening an Account that is not set up yet', async () => {
    overview.mockResolvedValue(me(null));
    balance.mockReturnValue({ ...balance(), amount: null, error: 'wrong_step' });
    view = await render(<DexterAccountControl accountIdentity={identity}/>);
    await open();
    expect(byText('a', 'Open your Dexter Account').getAttribute('href')).toMatch(/^https:\/\/dexter\.cash\/account/);
    balance.mockReset();
  });

  it('says it is checking while the host reads its stored session', async () => {
    view = await render(<DexterAccountControl accountIdentity={identity} accountLoading/>);
    await open();
    expect(view.container.textContent).toContain('Checking your sign-in...');
    expect(balance).not.toHaveBeenCalled();
  });

  it('shows the host\'s own places, gated as the host asked', async () => {
    const items = [
      { id: 'servers', label: 'Your servers', href: '/origins', requires: 'host' as const },
      { id: 'mine', label: 'Only signed in', href: '/mine', requires: 'account' as const },
      { id: 'old', label: 'Wallet only', href: '/old', requires: 'wallet' as const },
    ];
    view = await render(<DexterAccountControl accountIdentity={null} items={items}/>);
    await open();
    expect(view.container.textContent).toContain('Your servers');
    expect(view.container.textContent).not.toContain('Only signed in');
    expect(view.container.textContent).not.toContain('Wallet only');
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    view = await render(<DexterAccountControl accountIdentity={null}/>);
    const trigger = byText('button', 'Open Dexter Account');
    trigger.focus();
    await open();
    expect(byText('button', 'Close Dexter Account').getAttribute('aria-expanded')).toBe('true');
    await keydown(window.document.body, 'Escape');
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
