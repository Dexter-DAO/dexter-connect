// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { DexterRefusedPasskey } from './DexterRefusedPasskey';
import { holdingAmount, readWalletAccounts, readWalletHoldings, readWalletWithdrawable, refusedPasskey, refusedPasskeyMessage } from './refusedPasskey';
import { click, render, type RenderHandle } from './testRender';
import { ConnectError } from './types';
import { setActiveWallet } from './walletStore';

const ADDRESS = 'So11111111111111111111111111111111111111112', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', OTHER = '11111111111111111111111111111111', HANDLE = 'AAAAAAAAAAAAAAAAAAAAAA';
const row = (mint: string, amount: string, decimals = 6) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { amount, decimals } } } } } });
/** The Wallet program's account with these roles, each [authority type, permission]: 5 is a passkey, 7 is every right. */
function wallet(...roles: Array<[number, number]>): string {
  const bytes = new Uint8Array(48 + roles.length * 56), view = new DataView(bytes.buffer); bytes[0] = 1; view.setUint16(34, roles.length, true);
  roles.forEach(([type, permission], i) => { const at = 48 + i * 56;
    view.setUint16(at, type, true); view.setUint16(at + 2, 32, true); view.setUint16(at + 4, 1, true); view.setUint32(at + 8, i, true); view.setUint32(at + 12, (i + 1) * 56, true);
    view.setUint16(at + 48, permission, true); view.setUint32(at + 52, 8, true); });
  return btoa(String.fromCharCode(...bytes));
}
const OWNED = wallet([1, 7], [3, 4], [5, 7]), HELD = { status: 503, body: { status: 'paused', code: 'VAULT_PROGRAM_TRANSITION_HELD' } };
const OPEN = { status: 200, body: { hasVault: true, vault: { swigAddress: OTHER, receiveAddress: ADDRESS } } };
/** The chain: SOL, and the token accounts of the first and second token program; and Dexter's answer about the Wallet. */
function chain(lamports: unknown, first: unknown[] = [], second: unknown[] = [], fail?: string, dexter: { status: number; body: unknown } = HELD, account: string | null = OWNED) {
  const calls: Array<{ method: string; params: any[] }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes('/api/passkey-vault-anon/status')) { calls.push({ method: 'status', params: [new URL(url).searchParams.get('user_handle')] }); return new Response(JSON.stringify(dexter.body), { status: dexter.status }); }
    const call = JSON.parse(String(init.body)); calls.push(call);
    if (call.method === 'getAccountInfo' && call.method !== fail) return new Response(JSON.stringify({ result: { value: account === null ? null : { data: [account, 'base64'] } } }));
    if (call.method === fail) return new Response(JSON.stringify({ error: { code: -32005 } }), { status: 200 });
    const value = call.method === 'getBalance' ? lamports : call.params[1].programId.startsWith('Tokenkeg') ? first : second;
    return new Response(JSON.stringify({ result: { value } }), { status: 200 });
  }));
  return calls;
}
let view: RenderHandle | undefined;
// Only the waits between two tries are played forward; nothing here waits for real.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(async () => { vi.useRealTimers(); await view?.unmount(); view = undefined; vi.unstubAllGlobals(); window.localStorage.clear(); });
const flush = async (ms = 20) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
/** Past every quiet try. */
const PATIENCE = 10_100;
const refuses = async (read: Promise<unknown>) => { const refused = expect(read).rejects.toThrow('wallet_holdings_unread'); await vi.advanceTimersByTimeAsync(PATIENCE); await refused; };
const words = () => view!.container.textContent!.replace(/\.dx[^]*?\}(?=[A-Z])/, '');
const button = (label: string) => [...view!.container.querySelectorAll('button')].find(item => item.textContent === label);
const show = async (props: Partial<Parameters<typeof DexterRefusedPasskey>[0]> = {}) => {
  view = await render(<DexterRefusedPasskey refusal={{ kind: 'wallet', address: ADDRESS, userHandle: HANDLE }} onCreateAccount={vi.fn()} onUseAnother={vi.fn()} {...props}/>);
  await flush();
};

describe('what a refusal carries', () => {
  it('names the two refusals and nothing else', () => {
    expect(refusedPasskey(new ConnectError('credential_unknown'))).toEqual({ kind: 'unknown' });
    expect(refusedPasskey(new ConnectError('account_identity_wallet_passkey'))).toEqual({ kind: 'wallet', address: null, userHandle: null });
    for (const other of [new ConnectError('user_cancelled'), new Error('x'), null, undefined]) { expect(refusedPasskey(other)).toBeNull(); expect(refusedPasskeyMessage(other)).toBeNull(); }
  });
  it('takes the address Dexter names; else the one this browser saved for that very passkey; never a malformed one', () => {
    const refused = (details: Record<string, unknown>) => refusedPasskey(new ConnectError('account_identity_wallet_passkey', undefined, details));
    expect(refused({ wallet: { address: ADDRESS }, userHandle: HANDLE })).toEqual({ kind: 'wallet', address: ADDRESS, userHandle: HANDLE });
    expect(refused({ wallet: { address: 'https://not-an-address' }, userHandle: '../status' })).toEqual({ kind: 'wallet', address: null, userHandle: null });
    setActiveWallet({ handle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: 'Y3JlZGVudGlhbC1pZA', receiveAddress: ADDRESS });
    expect(refused({ wallet: null, credentialId: 'Y3JlZGVudGlhbC1pZA' })).toEqual({ kind: 'wallet', address: ADDRESS, userHandle: HANDLE });
    expect(refused({ wallet: null, credentialId: 'YW5vdGhlci1rZXk' })).toEqual({ kind: 'wallet', address: null, userHandle: null });
  });
});

describe('what the Wallet holds', () => {
  it('adds up SOL and every token of both programs, known ones first, and counts nothing that is empty', async () => {
    const calls = chain(214_000_000, [row(OTHER, '7', 0), row(USDC, '1000000000'), row(USDC, '240500000')], [row(ADDRESS, '0')]);
    expect((await readWalletHoldings(ADDRESS)).map(item => [item.symbol, holdingAmount(item)])).toEqual([['USDC', '1,240.50'], ['SOL', '0.214'], [null, '7']]);
    expect(calls.map(call => call.method).sort()).toEqual(['getBalance', 'getTokenAccountsByOwner', 'getTokenAccountsByOwner']);
  });
  it('never shows a part as the whole: any failed read fails it all', async () => {
    for (const fail of ['getBalance', 'getTokenAccountsByOwner']) { chain(1, [row(USDC, '5')], [], fail); await refuses(readWalletHoldings(ADDRESS)); }
  });
  it('never rounds an amount up', () => { expect(holdingAmount({ amount: 1_999_999n, decimals: 6 })).toBe('1.999999'); expect(holdingAmount({ amount: 5n, decimals: 9 })).toBe('0.000000005'); });
});

describe('whether its owner can withdraw', () => {
  it('is what the account on chain says: the owner\'s passkey on it with every right', async () => {
    const says = async (account: string | null) => { chain(0, [], [], undefined, OPEN, account); return readWalletWithdrawable(OTHER); };
    expect(await says(OWNED)).toBe(true); expect(await says(wallet([5, 7]))).toBe(true);
    for (const no of [null, wallet([1, 7], [3, 7]), wallet([5, 4]), wallet(), btoa('short'), OWNED.slice(0, 120)]) expect(await says(no)).toBe(false);
    chain(0, [], [], 'getAccountInfo', OPEN); await refuses(readWalletWithdrawable(OTHER));
  });
});

describe('what Dexter knows of the Wallet', () => {
  it('tells "Dexter serves no Wallet just now" from "Dexter has none for this passkey", and from no answer', async () => {
    chain(0, [], [], undefined, HELD); expect(await readWalletAccounts(HANDLE)).toEqual({ swigAddress: null, address: null, held: true });
    chain(0, [], [], undefined, { status: 200, body: { hasVault: false } }); expect(await readWalletAccounts(HANDLE)).toBeNull();
    chain(0, [], [], undefined, { status: 503, body: {} }); await expect(readWalletAccounts(HANDLE)).rejects.toThrow('wallet_holdings_unread');
  });
});

describe('the screen', () => {
  const lead = () => [...view!.container.querySelectorAll('.dx-refused-lead')].map(item => item.textContent);
  const PENDING = 'Your assets remain at your Wallet address. Withdrawals are not yet available on dexter.cash.';
  it('for a Wallet that is served: Withdraw assets leads, and the page is handed the address', async () => {
    const calls = chain(0, [row(USDC, '1240500000')], [], undefined, OPEN);
    const onWithdraw = vi.fn(); await show({ onWithdraw });
    expect(words()).toContain('Dexter Wallet has been replaced by Dexter Account');
    expect(words()).toContain('USDC1,240.50'); expect(words()).toContain('Withdraw these assets using your existing passkey.');
    expect(words()).not.toContain('not yet available'); expect(lead()).toEqual(['Withdraw assets']);
    await click(button('Withdraw assets')!); expect(onWithdraw).toHaveBeenCalledWith(ADDRESS);
    expect(calls.find(call => call.method === 'status')!.params).toEqual([HANDLE]);
  });
  it('for one that is not yet: the waiting words, whether Dexter holds all Wallets back or this one has no passkey on it', async () => {
    for (const [dexter, account] of [[HELD, OWNED], [OPEN, null], [OPEN, wallet([1, 7])], [{ status: 200, body: { hasVault: false } }, OWNED]] as const) {
      chain(0, [row(USDC, '1')], [], undefined, dexter, account); await show({ onWithdraw: vi.fn() });
      expect(button('Withdraw assets')).toBeUndefined(); expect(words()).toContain(PENDING); expect(lead()).toEqual(['Create Dexter Account']); await view!.unmount(); view = undefined;
    }
  });
  it('never says "not yet" for "unknown": a failed answer about the Wallet says so and can be asked again', async () => {
    chain(0, [row(USDC, '1')], [], undefined, { status: 502, body: {} }); await show({ onWithdraw: vi.fn() });
    expect(words()).not.toContain('not yet available'); expect(button('Try again')).toBeDefined();
    chain(0, [row(USDC, '1')], [], undefined, OPEN); await click(button('Try again')!); await flush(); expect(lead()).toEqual(['Withdraw assets']);
  });
  it('asks again by itself when a read is refused, and says nothing of it when the next one answers', async () => {
    const refused = chain(0, [row(USDC, '1240500000')], [], 'getBalance', OPEN); await show({ onWithdraw: vi.fn() }); await flush(3_900);
    expect(words()).not.toMatch(/couldn’t load|not yet available/); expect(button('Try again')).toBeUndefined();
    const answered = chain(0, [row(USDC, '1240500000')], [], undefined, OPEN); await flush(6_100);
    expect(words()).toContain('USDC1,240.50'); expect(lead()).toEqual(['Withdraw assets']);
    // Dexter's own answer is asked for once, however often a read is tried.
    expect([refused, answered].map(calls => calls.filter(call => call.method === 'status').length)).toEqual([1, 0]);
    expect(refused.filter(call => call.method === 'getBalance').length).toBe(2);
  });
  it('waits while the Wallet opens, and says so when it does not', async () => {
    chain(0, [row(USDC, '1240500000')], [], undefined, OPEN);
    let fail!: (cause: unknown) => void; const onWithdraw = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    await show({ onWithdraw }); await click(button('Withdraw assets')!);
    expect([...view!.container.querySelectorAll('button')].every(item => item.disabled)).toBe(true);
    await act(async () => { fail(new ConnectError('user_cancelled')); });
    expect(view!.container.querySelector('[role="alert"]')!.textContent).toBe('The passkey prompt closed. You can try again.'); expect(button('Withdraw assets')!.disabled).toBe(false);
    await click(button('Withdraw assets')!); await act(async () => { fail(new Error('503')); });
    expect(view!.container.querySelector('[role="alert"]')!.textContent).toBe('We couldn’t open your Wallet. Try again.');
  });
  it('before they are: says so, draws no Withdraw button, and Create Dexter Account leads', async () => {
    chain(0, [row(USDC, '1')]); await show();
    expect(button('Withdraw assets')).toBeUndefined(); expect(words()).toContain(PENDING); expect(lead()).toEqual(['Create Dexter Account']);
  });
  it('says that nothing was found only after every read answered with nothing', async () => {
    const none = 'No SOL or tokens were found at this address.', unread = 'We couldn’t load your Wallet’s assets. They remain at your Wallet address.';
    chain(0, [], [], undefined, OPEN); await show({ onWithdraw: vi.fn() });
    expect(words()).toContain(none); expect(button('Withdraw assets')).toBeUndefined(); expect(lead()).toEqual(['Create Dexter Account']); await view!.unmount();
    chain(0, [], [], 'getBalance', OPEN); await show({ onWithdraw: vi.fn() }); await flush(PATIENCE);
    expect(words()).not.toContain(none); expect(words()).toContain(unread); expect(button('Withdraw assets')).toBeUndefined(); expect(lead()).toEqual(['Create Dexter Account']);
    const again = chain(0, [row(USDC, '1240500000')], [], undefined, OPEN); await click(button('Try again')!); await flush();
    expect(again.some(call => call.method === 'status')).toBe(false);
    expect(words()).toContain('USDC1,240.50'); expect(lead()).toEqual(['Withdraw assets']);
  });
  it('without a known address: no holdings and no link, and the line stands alone', async () => {
    const refusal = { kind: 'wallet', address: null, userHandle: null } as const; chain(0);
    await show({ refusal });
    expect(words()).toContain(PENDING); expect(view!.container.querySelector('.dx-refused-wallet')).toBeNull(); expect(view!.container.querySelector('a')).toBeNull(); await view!.unmount();
    // Named by its passkey, an old Wallet is found even when the refusal and this browser can't give its address.
    chain(0, [row(USDC, '1240500000')], [], undefined, OPEN);
    const onWithdraw = vi.fn(); await show({ refusal: { ...refusal, userHandle: HANDLE }, onWithdraw });
    expect(words()).toContain('USDC1,240.50'); expect(lead()).toEqual(['Withdraw assets']); await click(button('Withdraw assets')!); expect(onWithdraw).toHaveBeenCalledWith(ADDRESS);
  });
  it('links the Wallet on Solscan beside its balances', async () => {
    chain(1, [row(USDC, '1')]); await show();
    const link = view!.container.querySelector('.dx-refused-walletHead a')!;
    expect([link.textContent, link.getAttribute('href')]).toEqual(['View Wallet on Solscan', `https://solscan.io/account/${ADDRESS}`]);
  });
  it('never says why the Wallet was replaced, and gives no deadline', async () => {
    chain(1, [row(USDC, '1')], [], undefined, OPEN); await show({ onWithdraw: vi.fn() });
    expect(words()).not.toMatch(/because|vulnerab|incident|breach|upgrade|deadline|before (jan|feb|the end)|days left|could not verify/i);
    await view!.unmount(); await show({ refusal: { kind: 'unknown' } });
    expect(words()).toContain('This passkey is not linked to a Dexter Account. Use another passkey or create a Dexter Account.'); expect(lead()).toEqual(['Use another passkey']);
  });
});
