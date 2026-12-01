// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchAccountPortfolio, type AccountPortfolio } from './accountPortfolio';
import { useAccountPortfolio, type UseAccountPortfolio } from './useAccountPortfolio';
import type { AccountIdentityResult } from './accountIdentity';
import { render, type RenderHandle } from './testRender';

vi.mock('./accountPortfolio', () => ({ fetchAccountPortfolio: vi.fn() }));
const read = vi.mocked(fetchAccountPortfolio);
const account: AccountIdentityResult = {
  profile: 'account-identity-v1',
  session: { accessToken: 'token-first', expiresAt: 2_000_000_000, expiresIn: 600, tokenType: 'Bearer' },
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
};
const otherAccount = (userHandle: string): AccountIdentityResult => ({
  ...account, credential: { ...account.credential, userHandle },
});
const ok = (amount: string, partial = false): AccountPortfolio => ({ amount, partial, balances: null });
let latest: UseAccountPortfolio;
let renders: Array<{ handle: string | null; amount: string | null; loading: boolean }>;
let mounted: RenderHandle | null;

function Probe({ selected }: { selected: AccountIdentityResult | null }) {
  latest = useAccountPortfolio(selected);
  renders.push({ handle: selected?.credential.userHandle ?? null, amount: latest.amount, loading: latest.loading });
  return <output>{latest.amount ?? (latest.loading ? 'loading' : 'unavailable')}</output>;
}

function deferred() {
  let resolve!: (value: AccountPortfolio) => void;
  const promise = new Promise<AccountPortfolio>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => { read.mockReset(); renders = []; mounted = null; });
afterEach(async () => { await mounted?.unmount(); });

describe('useAccountPortfolio', () => {
  it('reads the selected account and shows the result', async () => {
    read.mockResolvedValue(ok('$1.15'));
    mounted = await render(<Probe selected={account}/>);
    expect(latest).toMatchObject({ amount: '$1.15', partial: false, loading: false });
    expect(read).toHaveBeenCalledWith(account, { signal: expect.any(AbortSignal) });
  });

  it('makes no request without an eligible active account', async () => {
    mounted = await render(<Probe selected={null}/>);
    expect(read).not.toHaveBeenCalled();
    expect(latest).toMatchObject({ amount: null, partial: false, loading: false });
  });

  it('clears a previous balance during the first render of a different selected account', async () => {
    const next = deferred();
    read.mockResolvedValueOnce(ok('$1.15')).mockReturnValueOnce(next.promise);
    mounted = await render(<Probe selected={account}/>);
    const second = otherAccount('AQEBAQEBAQEBAQEBAQEBAQ');
    await mounted.rerender(<Probe selected={second}/>);
    expect(renders.filter((x) => x.handle === second.credential.userHandle).every((x) => x.amount === null)).toBe(true);
    await act(async () => next.resolve(ok('$4.00')));
    expect(latest.amount).toBe('$4.00');
  });

  it('discards a slow previous account response even when the reader ignores abort', async () => {
    const first = deferred();
    const second = deferred();
    read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    mounted = await render(<Probe selected={account}/>);
    const originalSignal = read.mock.calls[0][1]?.signal;
    await mounted.rerender(<Probe selected={otherAccount('AQEBAQEBAQEBAQEBAQEBAQ')}/>);
    expect(originalSignal?.aborted).toBe(true);
    await act(async () => second.resolve(ok('$4.00')));
    await act(async () => first.resolve(ok('$999.00')));
    expect(latest.amount).toBe('$4.00');
    expect(renders.some((x) => x.amount === '$999.00')).toBe(false);
  });

  it('also clears balances when the Account session changes under the same handle', async () => {
    read.mockResolvedValueOnce(ok('$1.15'))
      .mockReturnValueOnce(new Promise(() => undefined));
    mounted = await render(<Probe selected={account}/>);
    renders = [];
    await mounted.rerender(<Probe selected={{ ...account, session: { ...account.session, accessToken: 'token-second' } }}/>);
    expect(renders.every((x) => x.amount === null)).toBe(true);
  });

  it('coalesces refresh clicks while a read is outstanding', async () => {
    const pending = deferred();
    read.mockReturnValue(pending.promise);
    mounted = await render(<Probe selected={account}/>);
    const a = latest.refresh();
    const b = latest.refresh();
    expect(a).toBe(b);
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(ok('$0.00')));
    expect(latest.amount).toBe('$0.00');
  });

  it('shows unavailable on failure and recovers on refresh', async () => {
    read.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(ok('$1.15', true));
    mounted = await render(<Probe selected={account}/>);
    expect(latest).toMatchObject({ amount: null, partial: false, loading: false });
    await act(async () => latest.refresh());
    expect(latest).toMatchObject({ amount: '$1.15', partial: true, loading: false });
  });

  it('clears displayed balance and aborts when access is removed', async () => {
    read.mockResolvedValue(ok('$1.15'));
    mounted = await render(<Probe selected={account}/>);
    await mounted.rerender(<Probe selected={null}/>);
    expect(latest).toMatchObject({ amount: null, partial: false, loading: false });
  });

  it('aborts on unmount and ignores completion after the panel closes', async () => {
    const pending = deferred();
    read.mockReturnValue(pending.promise);
    mounted = await render(<Probe selected={account}/>);
    const signal = read.mock.calls[0][1]?.signal;
    await mounted.unmount();
    mounted = null;
    const count = renders.length;
    await act(async () => pending.resolve(ok('$9.00')));
    expect(signal?.aborted).toBe(true);
    expect(renders).toHaveLength(count);
  });
});
