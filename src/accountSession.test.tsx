// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, flush, type RenderHandle } from './testRender';
import type { AccountIdentityResult } from './accountIdentity';

const signOutMock = vi.hoisted(() => vi.fn(async (_config: unknown) => undefined));
vi.mock('./accountIdentity', async (original) => ({
  ...await original<typeof import('./accountIdentity')>(), signOutAccountIdentity: signOutMock,
}));

import { useDexterAccountSession, resetAccountSessionForTests, type DexterAccountSessionState } from './accountSession';

const KEY = 'dexter.account.credential-session.v1';
function identity(): AccountIdentityResult {
  return { profile: 'account-identity-v1',
    session: { accessToken: 'only-for-dexter', tokenType: 'Bearer', expiresAt: Math.floor(Date.now() / 1000) + 300, expiresIn: 300 },
    credential: { userHandle: 'A'.repeat(22), credentialId: 'test-credential', publicKey: 'A'.repeat(44) } };
}

let view: RenderHandle | undefined;
let latest: DexterAccountSessionState;
function Probe() {
  latest = useDexterAccountSession();
  return <span>{latest.loading ? 'loading' : latest.identity?.credential.credentialId ?? 'guest'}</span>;
}
const shown = () => view!.container.textContent;

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); resetAccountSessionForTests(); });
afterEach(async () => { await view?.unmount(); view = undefined; vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('useDexterAccountSession', () => {
  it('carries the session answer\'s prfEnabled: true, false, or null when the creation said nothing', async () => {
    for (const [sent, read] of [[true, true], [false, false], [undefined, null]] as const) {
      resetAccountSessionForTests();
      sessionStorage.setItem(KEY, 'only-for-dexter');
      const item = identity();
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        profile: item.profile, credential: { ...item.credential, prfEnabled: sent }, expiresAt: item.session.expiresAt,
      }))));
      view = await render(<Probe/>);
      await flush(); await flush(); await flush();
      expect(latest.identity?.credential.prfEnabled).toBe(read);
      await view.unmount(); view = undefined;
    }
  });

  it('restores a saved token only after Dexter\'s fixed session endpoint confirms it', async () => {
    sessionStorage.setItem(KEY, 'only-for-dexter');
    const item = identity();
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({
      profile: item.profile, credential: item.credential, expiresAt: item.session.expiresAt,
    })));
    vi.stubGlobal('fetch', fetch);
    view = await render(<Probe/>);
    await flush(); await flush(); await flush();
    expect(shown()).toBe('test-credential');
    expect(fetch).toHaveBeenCalledWith('https://api.dexter.cash/api/connect/account-identity/session',
      expect.objectContaining({ credentials: 'omit', redirect: 'error', headers: { Authorization: 'Bearer only-for-dexter' } }));
    expect(localStorage.length).toBe(0);
    await act(async () => latest.clear());
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(shown()).toBe('guest');
  });

  it('settles signed out with nothing saved, without asking Dexter', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    view = await render(<Probe/>);
    await flush();
    expect(shown()).toBe('guest');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('forgets a saved token Dexter no longer accepts', async () => {
    sessionStorage.setItem(KEY, 'stale');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    view = await render(<Probe/>);
    await flush(); await flush();
    expect(shown()).toBe('guest');
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('a late answer cannot undo a sign-out', async () => {
    sessionStorage.setItem(KEY, 'only-for-dexter');
    let reply!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { reply = resolve; })));
    view = await render(<Probe/>);
    await act(async () => latest.clear());
    const item = identity();
    await act(async () => reply(new Response(JSON.stringify({ profile: item.profile, credential: item.credential, expiresAt: item.session.expiresAt }))));
    await flush();
    expect(shown()).toBe('guest');
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('keeps a request\'s refusal proof out of the shared sign-in and storage', async () => {
    vi.stubGlobal('fetch', vi.fn());
    view = await render(<Probe/>);
    const withProof = { ...identity(), refusalProof: { accessToken: 'private-request-proof' } };
    await act(async () => latest.accept(withProof as AccountIdentityResult));
    expect(latest.identity && 'refusalProof' in latest.identity).toBe(false);
    // C12: the token, and its sign-in's passkey id beside it; never the proof.
    expect(sessionStorage.length).toBe(2);
    expect(sessionStorage.getItem(KEY)).toBe('only-for-dexter');
    expect(sessionStorage.getItem('dexter.account.credential-session-passkey.v1')).toBe(latest.identity!.credential.credentialId);
    expect(localStorage.length).toBe(0);
  });

  it('refuses an expired sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn());
    view = await render(<Probe/>);
    const expired = identity();
    await act(async () => latest.accept({ ...expired, session: { ...expired.session, expiresAt: 1 } }));
    expect(shown()).toBe('guest');
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('signs out on Dexter\'s servers, then forgets the session even when the server can\'t be reached', async () => {
    vi.stubGlobal('fetch', vi.fn());
    view = await render(<Probe/>);
    const item = identity();
    await act(async () => latest.accept(item));
    signOutMock.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'account_identity_unavailable' }));
    await act(async () => latest.signOut());
    expect(signOutMock).toHaveBeenCalledWith({ identity: item });
    expect(shown()).toBe('guest');
  });

  it('stays signed in when signing out everywhere fails, so it can try again', async () => {
    vi.stubGlobal('fetch', vi.fn());
    view = await render(<Probe/>);
    await act(async () => latest.accept(identity()));
    signOutMock.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'account_identity_unavailable' }));
    await expect(latest.signOutEverywhere()).rejects.toThrow('down');
    expect(shown()).toBe('test-credential');
    await act(async () => latest.signOutEverywhere());
    expect(signOutMock).toHaveBeenLastCalledWith(expect.objectContaining({ everywhere: true }));
    expect(shown()).toBe('guest');
  });

  it('shares one sign-in across every reader on the page', async () => {
    vi.stubGlobal('fetch', vi.fn());
    let other!: DexterAccountSessionState;
    function Second() { other = useDexterAccountSession(); return null; }
    view = await render(<><Probe/><Second/></>);
    await act(async () => latest.accept(identity()));
    expect(other.identity?.credential.credentialId).toBe('test-credential');
  });
});
