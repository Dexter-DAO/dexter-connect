// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { DexterRefusedPasskey } from './DexterRefusedPasskey';
import { holdingAmount, readWalletHoldings, refusedPasskey, refusedPasskeyMessage } from './refusedPasskey';
import { click, render, type RenderHandle } from './testRender';
import { ConnectError } from './types';
import { setActiveWallet } from './walletStore';

const ADDRESS = 'So11111111111111111111111111111111111111112', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', OTHER = '11111111111111111111111111111111';
const row = (mint: string, amount: string, decimals = 6) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { amount, decimals } } } } } });
/** The chain: SOL, and the token accounts of the first and second token program. */
function chain(lamports: unknown, first: unknown[] = [], second: unknown[] = [], fail?: string) {
  const calls: Array<{ method: string; params: any[] }> = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const call = JSON.parse(String(init.body)); calls.push(call);
    if (call.method === fail) return new Response(JSON.stringify({ error: { code: -32005 } }), { status: 200 });
    const value = call.method === 'getBalance' ? lamports : call.params[1].programId.startsWith('Tokenkeg') ? first : second;
    return new Response(JSON.stringify({ result: { value } }), { status: 200 });
  }));
  return calls;
}
let view: RenderHandle | undefined;
afterEach(async () => { await view?.unmount(); view = undefined; vi.unstubAllGlobals(); window.localStorage.clear(); });
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); };
const words = () => view!.container.textContent!.replace(/\.dx[^]*?\}(?=[A-Z])/, '');
const button = (label: string) => [...view!.container.querySelectorAll('button')].find(item => item.textContent === label);
const show = async (props: Partial<Parameters<typeof DexterRefusedPasskey>[0]> = {}) => {
  view = await render(<DexterRefusedPasskey refusal={{ kind: 'wallet', address: ADDRESS }} onCreateAccount={vi.fn()} onUseAnother={vi.fn()} {...props}/>);
  await flush();
};

describe('what a refusal carries', () => {
  it('names the two refusals and nothing else', () => {
    expect(refusedPasskey(new ConnectError('credential_unknown'))).toEqual({ kind: 'unknown' });
    expect(refusedPasskey(new ConnectError('account_identity_wallet_passkey'))).toEqual({ kind: 'wallet', address: null });
    for (const other of [new ConnectError('user_cancelled'), new Error('x'), null, undefined]) { expect(refusedPasskey(other)).toBeNull(); expect(refusedPasskeyMessage(other)).toBeNull(); }
  });
  it('takes the address Dexter names; else the one this browser saved for that very passkey; never a malformed one', () => {
    const refused = (details: Record<string, unknown>) => refusedPasskey(new ConnectError('account_identity_wallet_passkey', undefined, details));
    expect(refused({ wallet: { address: ADDRESS } })).toEqual({ kind: 'wallet', address: ADDRESS });
    expect(refused({ wallet: { address: 'https://not-an-address' } })).toEqual({ kind: 'wallet', address: null });
    setActiveWallet({ handle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: 'Y3JlZGVudGlhbC1pZA', receiveAddress: ADDRESS });
    expect(refused({ wallet: null, credentialId: 'Y3JlZGVudGlhbC1pZA' })).toEqual({ kind: 'wallet', address: ADDRESS });
    expect(refused({ wallet: null, credentialId: 'YW5vdGhlci1rZXk' })).toEqual({ kind: 'wallet', address: null });
  });
});

describe('what the Wallet holds', () => {
  it('adds up SOL and every token of both programs, known ones first, and counts nothing that is empty', async () => {
    const calls = chain(214_000_000, [row(OTHER, '7', 0), row(USDC, '1000000000'), row(USDC, '240500000')], [row(ADDRESS, '0')]);
    expect((await readWalletHoldings(ADDRESS)).map(item => [item.symbol, holdingAmount(item)])).toEqual([['USDC', '1,240.50'], ['SOL', '0.214'], [null, '7']]);
    expect(calls.map(call => call.method).sort()).toEqual(['getBalance', 'getTokenAccountsByOwner', 'getTokenAccountsByOwner']);
  });
  it('never shows a part as the whole: any failed read fails it all', async () => {
    for (const fail of ['getBalance', 'getTokenAccountsByOwner']) { chain(1, [row(USDC, '5')], [], fail); await expect(readWalletHoldings(ADDRESS)).rejects.toThrow('wallet_holdings_unread'); }
  });
  it('never rounds an amount up', () => { expect(holdingAmount({ amount: 1_999_999n, decimals: 6 })).toBe('1.999999'); expect(holdingAmount({ amount: 5n, decimals: 9 })).toBe('0.000000005'); });
});

describe('the screen', () => {
  const lead = () => [...view!.container.querySelectorAll('.dx-refused-lead')].map(item => item.textContent);
  const PENDING = 'Your assets remain at your Wallet address. Withdrawals are not yet available on dexter.cash.';
  it('with withdrawals open: Withdraw assets leads, and the page is handed the address', async () => {
    chain(0, [row(USDC, '1240500000')]);
    const onWithdraw = vi.fn(); await show({ onWithdraw });
    expect(words()).toContain('Dexter Wallet has been replaced by Dexter Account');
    expect(words()).toContain('USDC1,240.50'); expect(words()).toContain('Withdraw these assets using your existing passkey.');
    expect(words()).not.toContain('not yet available'); expect(lead()).toEqual(['Withdraw assets']);
    await click(button('Withdraw assets')!); expect(onWithdraw).toHaveBeenCalledWith(ADDRESS);
  });
  it('waits while the Wallet opens, and says so when it does not', async () => {
    chain(0, [row(USDC, '1240500000')]);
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
    chain(0); await show({ onWithdraw: vi.fn() });
    expect(words()).toContain(none); expect(button('Withdraw assets')).toBeUndefined(); expect(lead()).toEqual(['Create Dexter Account']); await view!.unmount();
    chain(0, [], [], 'getBalance'); await show({ onWithdraw: vi.fn() });
    expect(words()).not.toContain(none); expect(words()).toContain(unread); expect(button('Withdraw assets')).toBeUndefined(); expect(lead()).toEqual(['Create Dexter Account']);
    chain(0, [row(USDC, '1240500000')]); await click(button('Try again')!); await flush();
    expect(words()).toContain('USDC1,240.50'); expect(lead()).toEqual(['Withdraw assets']);
  });
  it('without a known address: no holdings and no link, and the line stands alone', async () => {
    const refusal = { kind: 'wallet', address: null } as const; chain(0);
    await show({ refusal });
    expect(words()).toContain(PENDING); expect(view!.container.querySelector('.dx-refused-wallet')).toBeNull(); expect(view!.container.querySelector('a')).toBeNull(); await view!.unmount();
    const onWithdraw = vi.fn(); await show({ refusal, onWithdraw });
    expect(lead()).toEqual(['Withdraw assets']); await click(button('Withdraw assets')!); expect(onWithdraw).toHaveBeenCalledWith(null);
  });
  it('links the Wallet on Solscan beside its balances', async () => {
    chain(1, [row(USDC, '1')]); await show();
    const link = view!.container.querySelector('.dx-refused-walletHead a')!;
    expect([link.textContent, link.getAttribute('href')]).toEqual(['View Wallet on Solscan', `https://solscan.io/account/${ADDRESS}`]);
  });
  it('never says why the Wallet was replaced, and gives no deadline', async () => {
    chain(1, [row(USDC, '1')]); await show({ onWithdraw: vi.fn() });
    expect(words()).not.toMatch(/because|vulnerab|incident|breach|upgrade|deadline|before (jan|feb|the end)|days left|could not verify/i);
    await view!.unmount(); await show({ refusal: { kind: 'unknown' } });
    expect(words()).toContain('This passkey is not linked to a Dexter Account. Use another passkey or create a Dexter Account.'); expect(lead()).toEqual(['Use another passkey']);
  });
});
