import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountIdentityResult } from './accountIdentity';
import { fetchAccountPortfolio, summarizeAccountBalances } from './accountPortfolio';
import type { AccountBalances } from './accountOperations';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const DEVNET_USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const OTHER = 'GUaY2Z2aBRfyJd5hjBsyziGNq6BPaSq5fb1zJSMZNpt2';
const WALLET = '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch';

const identity: AccountIdentityResult = {
  profile: 'account-identity-v1',
  session: { accessToken: 'token-abc', expiresAt: Math.floor(Date.now() / 1000) + 600, expiresIn: 600, tokenType: 'Bearer' },
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
};

function balances(tokens: Array<{ mint: string; amount: string; decimals?: number }>, lamports = '0') {
  return {
    wallet: WALLET, sol: { lamports }, slot: 5, commitment: 'confirmed',
    tokens: tokens.map(({ mint, amount, decimals = 6 }) => ({ mint, symbol: null, decimals, amount })),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('account portfolio read from the Dexter Account', () => {
  it('reads the Account balances with the Account session, not the Vault portfolio route', async () => {
    fetchMock.mockResolvedValue(json(balances([{ mint: USDC, amount: '1150000' }])));
    const result = await fetchAccountPortfolio(identity);
    expect(result).toMatchObject({ amount: '$1.15', partial: false });
    expect(result.balances?.wallet).toBe(WALLET);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.dexter.cash/api/account/v1/balances');
    expect(url).not.toContain('passkey-vault');
    expect(init).toMatchObject({ method: 'GET', credentials: 'omit', cache: 'no-store' });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-abc');
  });

  it('fails when the Account API refuses the read', async () => {
    fetchMock.mockResolvedValue(json({ error: 'unauthorized' }, 401));
    await expect(fetchAccountPortfolio(identity)).rejects.toThrow();
  });

  it('stops after twelve seconds even when fetch ignores cancellation', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_url: unknown, init: RequestInit) => {
      signal = init.signal as AbortSignal;
      return new Promise<Response>(() => undefined);
    });
    const result = expect(fetchAccountPortfolio(identity)).rejects.toMatchObject({ name: 'TimeoutError' });
    await vi.advanceTimersByTimeAsync(12_000);
    await result;
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels when the caller changes Account or unmounts', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    const result = expect(fetchAccountPortfolio(identity, { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await result;
  });
});

describe('summarizing Account balances', () => {
  const summarize = (value: ReturnType<typeof balances>) => summarizeAccountBalances(value as unknown as AccountBalances);

  it('shows an empty Account as an actual zero', () => {
    expect(summarize(balances([]))).toMatchObject({ amount: '$0.00', partial: false });
  });

  it('counts USDC at a dollar and marks other holdings as partial', () => {
    expect(summarize(balances([{ mint: USDC, amount: '2500000' }], '1000000')))
      .toMatchObject({ amount: '$2.50', partial: true });
    expect(summarize(balances([{ mint: USDC, amount: '2500000' }, { mint: OTHER, amount: '7' }])))
      .toMatchObject({ amount: '$2.50', partial: true });
  });

  it('ignores zero balances of other tokens', () => {
    expect(summarize(balances([{ mint: USDC, amount: '1000000' }, { mint: OTHER, amount: '0' }])))
      .toMatchObject({ amount: '$1.00', partial: false });
  });

  it('counts the devnet USDC mint on a test network', () => {
    expect(summarize(balances([{ mint: DEVNET_USDC, amount: '42000000' }])))
      .toMatchObject({ amount: '$42.00', partial: false });
  });

  it('does not turn unpriced holdings into a zero balance', () => {
    expect(summarize(balances([{ mint: OTHER, amount: '5' }], '1'))).toMatchObject({ amount: null, partial: true });
  });

  it.each([
    ['9007199254740993995000', '$9,007,199,254,740,994.00'],
    ['1005000', '$1.01'],
    ['123', '$0.00012'],
    ['9999', '$0.01'],
    ['1234567890000', '$1,234,567.89'],
  ])('formats %s smallest units without floating-point conversion', (amount, formatted) => {
    expect(summarize(balances([{ mint: USDC, amount }])).amount).toBe(formatted);
  });
});

describe('summarizing priced Account balances', () => {
  const amount = (value: string, mint = DEVNET_USDC) => ({ amount: value, mint, decimals: 6, symbol: null, name: null, verified: false });
  const priced = (holdings: AccountBalances['holdings'], totalUsd: string | null, pricedTotalUsd: string | null): AccountBalances =>
    ({ ...balances([]), tokens: [], holdings, totalUsd, pricedTotalUsd });

  it('shows the API total when every holding is priced, SOL included', () => {
    expect(summarizeAccountBalances(priced([
      { amount: amount('2500000'), priceUsd: '1', valueUsd: '2.5' },
      { amount: { ...amount('10000000', 'SOL'), decimals: 9 }, priceUsd: '150', valueUsd: '1.5' },
    ], '4', '4'))).toMatchObject({ amount: '$4.00', partial: false });
  });

  it('shows the priced part and marks it partial when something has no price', () => {
    expect(summarizeAccountBalances(priced([
      { amount: amount('2500000'), priceUsd: '1', valueUsd: '2.5' },
      { amount: amount('7', OTHER), priceUsd: null, valueUsd: null },
    ], null, '2.5'))).toMatchObject({ amount: '$2.50', partial: true });
  });

  it('shows no amount when only unpriced holdings are held, and zero for an empty Account', () => {
    expect(summarizeAccountBalances(priced([{ amount: amount('7', OTHER), priceUsd: null, valueUsd: null }], null, '0')))
      .toMatchObject({ amount: null, partial: true });
    expect(summarizeAccountBalances(priced([], '0', '0'))).toMatchObject({ amount: '$0.00', partial: false });
  });
});
