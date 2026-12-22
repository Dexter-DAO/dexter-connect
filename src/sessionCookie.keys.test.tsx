// @vitest-environment happy-dom
//
// 13. The two places that used the session token as a name, not as a credential: the account control's React key
// and the portfolio's cache key. For a cookie session (no token) both are made from the passkey's userHandle and the
// session's expiresAt: they differ between passkeys and between sessions, and are stable for one session.
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountIdentityResult } from './accountIdentity';
import { fetchAccountPortfolio } from './accountPortfolio';
import { DexterAccountControl } from './DexterAccountControl';
import { useAccountPortfolio } from './useAccountPortfolio';
import { render, type RenderHandle } from './testRender';

vi.mock('./accountPortfolio', () => ({
  fetchAccountPortfolio: vi.fn(async () => ({ amount: '$1.00', partial: false, balances: null })),
}));
vi.mock('framer-motion', async (original) => ({ ...await original<typeof import('framer-motion')>(), useReducedMotion: () => true }));

const A = 'AAAAAAAAAAAAAAAAAAAAAA', B = 'AQEBAQEBAQEBAQEBAQEBAQ';
const LATER = 2_000_000_000;
const cookieSession = (userHandle: string, expiresAt: number): AccountIdentityResult => ({
  profile: 'account-identity-v1',
  session: { transport: 'cookie', expiresAt, expiresIn: 600 },
  credential: { userHandle, credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
});

let view: RenderHandle | undefined;
let mounts = 0;
beforeEach(() => { mounts = 0; vi.mocked(fetchAccountPortfolio).mockClear(); });
afterEach(async () => { await view?.unmount(); view = undefined; });

function Summary() {
  useEffect(() => { mounts++; }, []);
  return <p>summary</p>;
}
const control = (identity: AccountIdentityResult) => <DexterAccountControl accountIdentity={identity}
  accountName="Fieldnote" open onOpenChange={() => undefined} renderSummary={() => <Summary/>}/>;

function Portfolio({ selected }: { selected: AccountIdentityResult }) {
  useAccountPortfolio(selected);
  return null;
}

describe('13. the control\'s and the portfolio\'s keys for cookie sessions', () => {
  it('the control\'s key is stable for one session and differs for another session or another passkey', async () => {
    view = await render(control(cookieSession(A, LATER)));
    expect(mounts).toBe(1);
    await view.rerender(control(cookieSession(A, LATER)));
    expect(mounts).toBe(1);
    await view.rerender(control(cookieSession(A, LATER + 60)));
    expect(mounts).toBe(2);
    await view.rerender(control(cookieSession(B, LATER + 60)));
    expect(mounts).toBe(3);
  });

  it('the portfolio\'s key is stable for one session and differs for another session or another passkey', async () => {
    view = await render(<Portfolio selected={cookieSession(A, LATER)}/>);
    expect(fetchAccountPortfolio).toHaveBeenCalledTimes(1);
    await view.rerender(<Portfolio selected={cookieSession(A, LATER)}/>);
    expect(fetchAccountPortfolio).toHaveBeenCalledTimes(1);
    await view.rerender(<Portfolio selected={cookieSession(A, LATER + 60)}/>);
    expect(fetchAccountPortfolio).toHaveBeenCalledTimes(2);
    await view.rerender(<Portfolio selected={cookieSession(B, LATER + 60)}/>);
    expect(fetchAccountPortfolio).toHaveBeenCalledTimes(3);
  });
});
