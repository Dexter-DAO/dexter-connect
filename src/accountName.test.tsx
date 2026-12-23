// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, flush, type RenderHandle } from './testRender';
import { ConnectError } from './types';
import type { AccountOverview } from './accountOperations';

const ops = vi.hoisted(() => ({ overview: vi.fn(), setOwnerName: vi.fn() }));
vi.mock('./accountOperations', async (original) => ({
  ...await original<typeof import('./accountOperations')>(), getAccountOverview: ops.overview, setOwnerName: ops.setOwnerName,
}));

import { accountNameFrom, rememberOverviewName, resetAccountNamesForTests, saveAccountName, useDexterAccountName } from './accountName';
import { resetAccountSessionForTests, useDexterAccountSession, type DexterAccountSessionState } from './accountSession';

const identity = {
  profile: 'account-identity-v1' as const,
  session: { accessToken: 'token-abc', expiresAt: 4_102_444_800, expiresIn: 600, tokenType: 'Bearer' as const },
  credential: { userHandle: 'A'.repeat(22), credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
};
const overview = (extra: Partial<AccountOverview> = {}) => ({ owner: null, passkey: null, ...extra }) as AccountOverview;

let view: RenderHandle | undefined;
afterEach(async () => {
  await view?.unmount(); view = undefined; vi.clearAllMocks(); vi.unstubAllGlobals();
  resetAccountNamesForTests(); resetAccountSessionForTests(); sessionStorage.clear();
});

describe('the Account name', () => {
  it('prefers the owner\'s name, then the passkey\'s, and never a stand-in', () => {
    expect(accountNameFrom(overview({ owner: { name: 'Branch', kind: 'person' }, passkey: { name: 'Phone', createdAt: null } }))).toBe('Branch');
    expect(accountNameFrom(overview({ passkey: { name: 'Phone', createdAt: null } }))).toBe('Phone');
    expect(accountNameFrom(overview({ owner: { name: 'Dexter Wallet', kind: 'person' } }))).toBeNull();
    expect(accountNameFrom(overview({ passkey: { name: 'Dexter', createdAt: null } }))).toBeNull();
    expect(accountNameFrom(overview({ passkey: { name: 'Dexter Account', createdAt: null } }))).toBe('Dexter Account');
    expect(accountNameFrom(overview())).toBeNull();
  });

  it('reports how a save went without throwing', async () => {
    ops.setOwnerName.mockResolvedValueOnce({ owner: { name: 'A', kind: 'person' } });
    expect(await saveAccountName(identity, 'A')).toBe('stored');
    for (const [code, outcome] of [['http_404', 'passkey-only'], ['http_405', 'passkey-only'], ['not_found', 'passkey-only'],
      // C9: wrong_step is not the name's fault: not yet.
      ['wrong_step', 'not-yet'], ['not_this_passkey', 'not-this-passkey'], ['invalid_credential_id', 'failed'], ['invalid_name', 'refused'], ['http_409', 'refused'], ['account_unavailable', 'failed']] as const) {
      ops.setOwnerName.mockRejectedValueOnce(new ConnectError(code));
      expect(await saveAccountName(identity, 'A')).toBe(outcome);
    }
  });

  it('reads the overview once per sign-in, and takes a name the page already knows', async () => {
    ops.overview.mockResolvedValue(overview({ passkey: { name: 'Laptop', createdAt: null } }));
    const seen: Array<string | null> = [];
    function Reader() { seen.push(useDexterAccountName(identity)); return null; }
    view = await render(<><Reader/><Reader/></>);
    await flush(); await flush();
    expect(ops.overview).toHaveBeenCalledOnce();
    expect(seen.at(-1)).toBe('Laptop');
    await act(async () => rememberOverviewName(identity.credential.credentialId, overview({ owner: { name: 'Branch', kind: 'person' } })));
    expect(seen.at(-1)).toBe('Branch');
  });

  it('reads nothing for null', async () => {
    function Reader() { useDexterAccountName(null); return null; }
    view = await render(<Reader/>);
    await flush();
    expect(ops.overview).not.toHaveBeenCalled();
  });

  it('forgets the browser\'s sign-in when the Account no longer accepts it', async () => {
    vi.stubGlobal('fetch', vi.fn());
    ops.overview.mockRejectedValue(new ConnectError('account_session_expired'));
    let session!: DexterAccountSessionState;
    function Reader() { session = useDexterAccountSession(); useDexterAccountName(); return null; }
    view = await render(<Reader/>);
    await act(async () => session.accept(identity));
    await flush(); await flush();
    expect(ops.overview).toHaveBeenCalledOnce();
    expect(session.identity).toBeNull();
  });
});
