// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, click, flush, type, type RenderHandle } from './testRender';
import type { AccountIdentityResult } from './accountIdentity';
import type { AccountStepView } from './accountOperations';

const ids = vi.hoisted(() => ({ enroll: vi.fn(), signIn: vi.fn(), enrollAccess: vi.fn(), signInAccess: vi.fn() }));
vi.mock('./accountIdentity', async (original) => ({
  ...await original<typeof import('./accountIdentity')>(),
  enrollAccountIdentity: ids.enroll, signInAccountIdentity: ids.signIn,
  enrollAccountAccess: ids.enrollAccess, signInAccountAccess: ids.signInAccess,
}));
// C6: connect's own send of the typed name is the fill (fillOwnerName); setOwnerName, the plain PATCH, is a Rename only.
const ops = vi.hoisted(() => ({
  setOwnerName: vi.fn(async (_config: unknown) => ({ owner: { name: 'x', kind: 'person' } })),
  fillOwnerName: vi.fn(async (_config: unknown) => ({ kind: 'filled', owner: { name: 'x', kind: 'person' } })),
}));
vi.mock('./accountOperations', async (original) => ({
  ...await original<typeof import('./accountOperations')>(), setOwnerName: ops.setOwnerName, fillOwnerName: ops.fillOwnerName,
}));

import { DexterAccountEntry, ERROR_NOT_AN_ACCOUNT, NOT_A_DEXTER_ACCOUNT_CODES } from './DexterAccountEntry';
import { ConnectError } from './types';
import { useDexterAccountSession, resetAccountSessionForTests } from './accountSession';
import { resetAccountNamesForTests, saveNameAfterOpeningStep } from './accountName';

const identity: AccountIdentityResult = {
  profile: 'account-identity-v1',
  session: { accessToken: 'token-abc', expiresAt: 4_102_444_800, expiresIn: 600, tokenType: 'Bearer' },
  credential: { userHandle: 'A'.repeat(22), credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
};
const step = (phase: AccountStepView['phase']): AccountStepView => ({
  step: 'create-account', summary: '', statement: null, stepsRemaining: 2, details: null, connection: null, tab: null,
  stopAll: null, signature: null, phase,
});

let view: RenderHandle | undefined;
beforeEach(() => { sessionStorage.clear(); resetAccountSessionForTests(); resetAccountNamesForTests(); });
afterEach(async () => { await view?.unmount(); view = undefined; vi.clearAllMocks(); });

function button(label: string): HTMLButtonElement {
  const found = Array.from(view!.container.querySelectorAll('button')).find(node => node.textContent?.trim() === label);
  if (!found) throw new Error(`Missing button ${label}`);
  return found;
}
const heading = () => view!.container.querySelector('h1');
const input = () => view!.container.querySelector('input')!;
async function submitName() {
  const form = view!.container.querySelector('form')!;
  await act(async () => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
  await flush();
}

describe('DexterAccountEntry', () => {
  it('offers Sign in and Create side by side as the same orange button, each a 44px+ native button', async () => {
    view = await render(<DexterAccountEntry/>);
    const choices = view.container.querySelector('.dx-entry-choices')!;
    const buttons = Array.from(choices.querySelectorAll('button'));
    expect(buttons.map(node => node.textContent)).toEqual(['Sign in', 'Create my Account']);
    // One style for both: same class, so the same size, weight, hover, pressed, focus, disabled and busy looks.
    expect(buttons.map(node => node.className)).toEqual(['dx-acct-primary', 'dx-acct-primary']);
    for (const node of buttons) {
      expect(node.type).toBe('button');
      expect(node.getAttribute('aria-describedby')).toBe(view.container.querySelector('.dx-acct-hint')!.id);
    }
    expect(view.container.textContent).toContain('Either way, your device asks for a passkey.');
    const css = view.container.querySelector('style')!.textContent!;
    expect(css).toMatch(/\.dx-entry-choices\{display:grid;grid-template-columns:repeat\(2,minmax\(0,12\.5rem\)\)/);
    expect(css).toMatch(/min-height:48px/);
    expect(css).toMatch(/min-height:44px/);
    expect(css).toMatch(/:focus-visible\{outline:3px solid #994018/);
    expect(css).toMatch(/prefers-reduced-motion:reduce/);
    // No dark-filled button anywhere on the screen.
    expect(css).not.toContain('dx-acct-dark');
    expect(css).not.toMatch(/background:#2b1b12/);
    expect(view.container.querySelector('.dx-acct-dark')).toBeNull();
    expect(view.container.textContent).not.toMatch(/Face ID|wallet|Solana|devnet|mainnet|demo|sandbox/i);
  });

  it('disables both buttons alike while a passkey is pending', async () => {
    let finish: (value: unknown) => void = () => {};
    ids.signIn.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    view = await render(<DexterAccountEntry/>);
    await click(button('Sign in'));
    const buttons = Array.from(view.container.querySelectorAll('.dx-entry-choices button'));
    expect(buttons.map(node => [node.className, (node as HTMLButtonElement).disabled])).toEqual([
      ['dx-acct-primary', true], ['dx-acct-primary', true],
    ]);
    finish(identity);
    await flush();
  });

  it('puts focus on the heading, moves it to the naming step, and returns it to Create on Back', async () => {
    view = await render(<DexterAccountEntry/>);
    expect(document.activeElement).toBe(heading());
    expect(heading()!.textContent).toBe('Welcome to Dexter');
    await click(button('Create my Account'));
    expect(heading()!.textContent).toBe('Name your Account');
    expect(document.activeElement).toBe(heading());
    expect(ids.enroll).not.toHaveBeenCalled();
    await click(button('Back'));
    expect(heading()!.textContent).toBe('Welcome to Dexter');
    expect(document.activeElement).toBe(button('Create my Account'));
  });

  it('asks for the Account\'s name, prefilled, and gives it to the passkey', async () => {
    ids.enroll.mockResolvedValueOnce(identity);
    let signedIn: AccountIdentityResult | null = null;
    function Probe() { signedIn = useDexterAccountSession().identity; return null; }
    view = await render(<><DexterAccountEntry/><Probe/></>);
    await click(button('Create my Account'));
    const field = input();
    expect(field.value).toBe('Dexter Account');
    expect(field.closest('label')!.textContent).toContain('Account name');
    const hint = document.getElementById(field.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toBe('This is the name your phone or browser shows when it asks which passkey to use.');
    await type(field, '  Branch  ');
    // Enter in the field submits the form.
    await submitName();
    expect(ids.enroll).toHaveBeenCalledWith({ name: 'Branch', transport: 'inline' });
    expect(signedIn).toEqual(identity);
    expect(sessionStorage.getItem('dexter.account.credential-session.v1')).toBe('token-abc');
  });

  it('gives an emptied name the default, never a bare "Dexter"', async () => {
    ids.enroll.mockResolvedValueOnce(identity);
    const onSignedIn = vi.fn();
    view = await render(<DexterAccountEntry onSignedIn={onSignedIn}/>);
    await click(button('Create my Account'));
    await type(input(), '   ');
    await submitName();
    expect(ids.enroll).toHaveBeenCalledWith({ name: 'Dexter Account', transport: 'inline' });
    expect(onSignedIn).toHaveBeenCalledWith(identity);
    expect(sessionStorage.getItem('dexter.account.credential-session.v1')).toBeNull();
  });

  it('saves the name only after the first opening step is prepared, once', async () => {
    ids.enroll.mockResolvedValueOnce(identity);
    view = await render(<DexterAccountEntry onSignedIn={vi.fn()}/>);
    await click(button('Create my Account'));
    await type(input(), 'Branch');
    await submitName();
    // Before the opening's first step is prepared, the API refuses a name: nothing is sent.
    expect(ops.fillOwnerName).not.toHaveBeenCalled();
    saveNameAfterOpeningStep(identity, step('preparing'));
    expect(ops.fillOwnerName).not.toHaveBeenCalled();
    saveNameAfterOpeningStep(identity, step('ready'));
    expect(ops.fillOwnerName).toHaveBeenCalledOnce();
    expect(ops.fillOwnerName).toHaveBeenCalledWith({ identity, name: 'Branch', forCredentialId: identity.credential.credentialId });
    await flush();
    saveNameAfterOpeningStep(identity, step('passkey'));
    saveNameAfterOpeningStep(identity, step('confirmed'));
    expect(ops.fillOwnerName).toHaveBeenCalledOnce();
    expect(ops.setOwnerName).not.toHaveBeenCalled();
  });

  it('never keeps or sends the default left untouched (C6)', async () => {
    ids.enroll.mockResolvedValueOnce(identity);
    view = await render(<DexterAccountEntry onSignedIn={vi.fn()}/>);
    await click(button('Create my Account'));
    await submitName();
    expect(ids.enroll).toHaveBeenCalledWith({ name: 'Dexter Account', transport: 'inline' });
    expect(localStorage.getItem(`dexter.account.typed-name.v1:${identity.credential.credentialId}`)).toBeNull();
    saveNameAfterOpeningStep(identity, step('ready'));
    expect(ops.fillOwnerName).not.toHaveBeenCalled();
    expect(ops.setOwnerName).not.toHaveBeenCalled();
  });

  it('never saves a name for Sign in', async () => {
    ids.signIn.mockResolvedValueOnce(identity);
    view = await render(<DexterAccountEntry onSignedIn={vi.fn()}/>);
    await click(button('Sign in'));
    await flush();
    expect(ids.signIn).toHaveBeenCalledWith({ transport: 'inline' });
    saveNameAfterOpeningStep(identity, step('ready'));
    expect(ops.fillOwnerName).not.toHaveBeenCalled();
    expect(ops.setOwnerName).not.toHaveBeenCalled();
  });

  it('turns to Sign in only when the passkey already exists', async () => {
    ids.enroll.mockRejectedValueOnce(Object.assign(new Error('exists'), { code: 'credential_exists' }));
    view = await render(<DexterAccountEntry onSignedIn={vi.fn()}/>);
    await click(button('Create my Account'));
    await submitName();
    expect(heading()!.textContent).toBe('Welcome to Dexter');
    expect(view.container.querySelector('[role="alert"]')!.textContent).toBe('Sign in with the passkey you created to finish setting up your Account.');
    expect(button('Create my Account').disabled).toBe(true);
    expect(button('Sign in').disabled).toBe(false);
  });

  it('maps both refusals of a passkey that isn\'t a Dexter Account\'s', () => {
    expect([...NOT_A_DEXTER_ACCOUNT_CODES].sort()).toEqual(['account_identity_wallet_passkey', 'credential_unknown']);
  });

  it.each(['account_identity_wallet_passkey', 'credential_unknown'])('answers %s with its own line and Create, for ordinary and request sign-in', async code => {
    const request = { request_id: 'vpair_' + 'a'.repeat(36), decline_token: 'b'.repeat(64) };
    for (const onRequest of [false, true]) {
      (onRequest ? ids.signInAccess : ids.signIn).mockRejectedValueOnce(new ConnectError(code));
      view = await render(onRequest ? <DexterAccountEntry accountRequest={request} onAccess={vi.fn()}/> : <DexterAccountEntry onSignedIn={vi.fn()}/>);
      await click(button('Sign in'));
      await flush();
      expect(view.container.querySelector('[role="alert"]')!.textContent).toBe(ERROR_NOT_AN_ACCOUNT);
      expect(button('Create my Account').disabled).toBe(false);
      expect(document.activeElement).toBe(button('Create my Account'));
      await view.unmount(); view = undefined;
    }
  });

  it('says when the chosen passkey isn\'t a Dexter Account\'s, and keeps Create visible and focused', async () => {
    ids.signIn.mockRejectedValueOnce(new ConnectError('credential_unknown'));
    view = await render(<DexterAccountEntry onSignedIn={vi.fn()}/>);
    await click(button('Sign in'));
    await flush();
    expect(view.container.querySelector('[role="alert"]')!.textContent).toBe(ERROR_NOT_AN_ACCOUNT);
    expect(ERROR_NOT_AN_ACCOUNT).toBe('This passkey isn’t for a Dexter Account. Create your Account, or choose another passkey.');
    const create = button('Create my Account');
    expect(create.disabled).toBe(false);
    expect(document.activeElement).toBe(create);
    // The line sits right above the two choices, with Create among them.
    const alert = view.container.querySelector('[role="alert"]')!;
    expect(alert.nextElementSibling!.contains(create)).toBe(true);
    // Create still makes a new passkey: nothing reuses the one just refused.
    await click(create);
    expect(heading()!.textContent).toBe('Name your Account');
    expect(ids.enroll).not.toHaveBeenCalled();
  });

  it('shows the same line on a first-party request\'s sign-in', async () => {
    ids.signInAccess.mockRejectedValueOnce(new ConnectError('credential_unknown'));
    const request = { request_id: 'vpair_' + 'a'.repeat(36), decline_token: 'b'.repeat(64) };
    view = await render(<DexterAccountEntry accountRequest={request} onAccess={vi.fn()}/>);
    await click(button('Sign in'));
    await flush();
    expect(view.container.querySelector('[role="alert"]')!.textContent).toBe(ERROR_NOT_AN_ACCOUNT);
    expect(document.activeElement).toBe(button('Create my Account'));
  });

  it('reopens Create when a passkey from an uncertain Create turns out not to be an Account\'s', async () => {
    ids.enroll.mockRejectedValueOnce(new ConnectError('account_identity_request_uncertain'));
    ids.signIn.mockRejectedValueOnce(new ConnectError('credential_unknown'));
    view = await render(<DexterAccountEntry onSignedIn={vi.fn()}/>);
    await click(button('Create my Account'));
    await submitName();
    expect(button('Create my Account').disabled).toBe(true);
    await click(button('Sign in'));
    await flush();
    expect(view.container.querySelector('[role="alert"]')!.textContent).toBe(ERROR_NOT_AN_ACCOUNT);
    expect(button('Create my Account').disabled).toBe(false);
    expect(document.activeElement).toBe(button('Create my Account'));
  });

  it('keeps the retry line for ordinary sign-in failures, including a failed passkey check', async () => {
    for (const code of ['account_identity_verification_failed', 'account_identity_unavailable', 'webauthn_failed']) {
      ids.signIn.mockRejectedValueOnce(new ConnectError(code));
      view = await render(<DexterAccountEntry onSignedIn={vi.fn()}/>);
      await click(button('Sign in'));
      await flush();
      expect(view.container.querySelector('[role="alert"]')!.textContent).toBe('Your Account could not be verified. Try the passkey again.');
      await view.unmount(); view = undefined;
    }
  });

  it('never shows the not-an-Account line for Create', async () => {
    ids.enroll.mockRejectedValueOnce(new ConnectError('credential_unknown'));
    view = await render(<DexterAccountEntry onSignedIn={vi.fn()}/>);
    await click(button('Create my Account'));
    await submitName();
    expect(view.container.querySelector('[role="alert"]')!.textContent).toBe('Your Account could not be verified. Try the passkey again.');
  });

  it('says when the passkey prompt closed', async () => {
    ids.signIn.mockRejectedValueOnce(Object.assign(new Error('closed'), { code: 'user_cancelled' }));
    view = await render(<DexterAccountEntry/>);
    await click(button('Sign in'));
    await flush();
    expect(view.container.querySelector('[role="alert"]')!.textContent).toBe('The passkey prompt closed. You can try again.');
  });

  it('runs Sign in and Create on a first-party request and hands back its refusal proof', async () => {
    const request = { request_id: 'vpair_' + 'a'.repeat(36), decline_token: 'b'.repeat(64) };
    const access = { ...identity, refusalProof: identity.session };
    ids.enrollAccess.mockResolvedValueOnce(access);
    ids.signInAccess.mockResolvedValueOnce(access);
    const onAccess = vi.fn();
    view = await render(<DexterAccountEntry accountRequest={request} onAccess={onAccess}><p>ChatGPT is asking</p></DexterAccountEntry>);
    expect(view.container.textContent).toContain('ChatGPT is asking');
    await click(button('Sign in'));
    await flush();
    expect(ids.signInAccess).toHaveBeenCalledWith({ accountRequest: request });
    await click(button('Create my Account'));
    await type(input(), 'Work');
    await submitName();
    expect(ids.enrollAccess).toHaveBeenCalledWith({ accountRequest: request, name: 'Work' });
    expect(onAccess).toHaveBeenCalledTimes(2);
    expect(onAccess).toHaveBeenLastCalledWith(access);
    expect(ids.enroll).not.toHaveBeenCalled();
    saveNameAfterOpeningStep(identity, step('ready'));
    expect(ops.fillOwnerName).toHaveBeenCalledWith({ identity, name: 'Work', forCredentialId: identity.credential.credentialId });
    expect(ops.setOwnerName).not.toHaveBeenCalled();
  });

  it('takes a layout className without losing its own look', async () => {
    view = await render(<DexterAccountEntry className="host-layout"/>);
    const root = view.container.querySelector('section')!;
    expect(root.className).toBe('dx-entry host-layout');
    expect(view.container.querySelector('style')!.textContent).toContain(':where(.dx-entry){display:block;min-height:100svh}');
  });
});
