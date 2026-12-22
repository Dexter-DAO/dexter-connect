// @vitest-environment happy-dom
//
// The account control's Sign out with a cookie session. Only Dexter can end a cookie session and clear its cookie,
// so when Dexter could not be reached the control stays signed in, and Sign out can be pressed again. A Bearer
// session is forgotten whatever Dexter answers, as always.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountIdentityResult } from './accountIdentity';
import { DexterAccountControl } from './DexterAccountControl';
import { resetAccountSessionForTests } from './accountSession';
import { configureDexterConnect, resetConnectSettingsForTests } from './storageNamespace';
import { click, flush, render, type RenderHandle } from './testRender';

vi.mock('framer-motion', async (original) => ({ ...await original<typeof import('framer-motion')>(), useReducedMotion: () => true }));

const credential = { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) };
const expiresAt = Math.floor(Date.now() / 1000) + 3600;
const cookieIdentity: AccountIdentityResult = {
  profile: 'account-identity-v1', credential, session: { transport: 'cookie', expiresAt, expiresIn: 3600 },
};
const bearerIdentity: AccountIdentityResult = {
  profile: 'account-identity-v1', credential,
  session: { tokenType: 'Bearer', accessToken: 'token-abc', expiresAt, expiresIn: 3600 },
};

let view: RenderHandle | undefined;
beforeEach(() => { resetConnectSettingsForTests(); resetAccountSessionForTests(); configureDexterConnect({ sessionTransport: 'cookie' }); });
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  resetAccountSessionForTests();
  resetConnectSettingsForTests();
  vi.unstubAllGlobals();
});

async function pressSignOut() {
  await click(view!.container.querySelector('.dx-account-signOut'));
  for (let i = 0; i < 4; i++) await flush();
}
const control = (identity: AccountIdentityResult, onSignOut: () => void) => <DexterAccountControl accountIdentity={identity}
  accountName="Fieldnote" open onOpenChange={() => undefined} onSignOut={onSignOut} renderSummary={() => <p>summary</p>}/>;

describe('the account control\'s Sign out with the setting on', () => {
  it('stays signed in when Dexter could not end a cookie session, and signs out once it can', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const onSignOut = vi.fn();
    view = await render(control(cookieIdentity, onSignOut));
    await pressSignOut();
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'DELETE', credentials: 'include' });
    expect(onSignOut).not.toHaveBeenCalled();
    expect(view.container.querySelector('.dx-account-signOut')?.textContent).toBe('Sign out');
    await pressSignOut();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('forgets a Bearer session whatever Dexter answers, as today', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', fetch);
    const onSignOut = vi.fn();
    view = await render(control(bearerIdentity, onSignOut));
    await pressSignOut();
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'DELETE', credentials: 'omit' });
    expect(onSignOut).toHaveBeenCalledOnce();
  });
});

// MAIN COORDINATOR, Dec 22, 2:19 AM: the control says when it could not sign out, in connect's own words.
const COULD_NOT_SIGN_OUT = 'Couldn’t sign out. Try again.';
const alertText = () => Array.from(view!.container.querySelectorAll('[role="alert"]')).map(node => node.textContent);

describe('the control says when it could not sign out', () => {
  it('a failed cookie sign-out shows the sentence beside Sign out, and the control stays signed in', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')));
    const onSignOut = vi.fn();
    view = await render(control(cookieIdentity, onSignOut));
    expect(alertText()).toEqual([]);
    await pressSignOut();
    expect(alertText()).toEqual([COULD_NOT_SIGN_OUT]);
    const sentence = view.container.querySelector('[role="alert"]')!;
    expect(sentence.className).toBe('dx-account-error');
    expect(sentence.previousElementSibling?.className).toBe('dx-account-signOut');
    expect(onSignOut).not.toHaveBeenCalled();
    expect(view.container.querySelector('.dx-account-signOut')?.textContent).toBe('Sign out');
  });

  it('goes away on the next press, and a sign-out that succeeds signs out with it gone', async () => {
    let answer!: (response: Response) => void;
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(new Promise<Response>(resolve => { answer = resolve; }));
    vi.stubGlobal('fetch', fetch);
    const onSignOut = vi.fn();
    view = await render(control(cookieIdentity, onSignOut));
    await pressSignOut();
    expect(alertText()).toEqual([COULD_NOT_SIGN_OUT]);
    await pressSignOut();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(alertText()).toEqual([]);
    answer(new Response(null, { status: 204 }));
    for (let i = 0; i < 4; i++) await flush();
    expect(onSignOut).toHaveBeenCalledOnce();
    expect(alertText()).toEqual([]);
  });

  it('a Bearer session\'s failed sign-out still forgets as today and shows nothing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')));
    const onSignOut = vi.fn();
    view = await render(control(bearerIdentity, onSignOut));
    await pressSignOut();
    expect(onSignOut).toHaveBeenCalledOnce();
    expect(alertText()).toEqual([]);
    expect(view.container.textContent).not.toContain(COULD_NOT_SIGN_OUT);
  });
});
