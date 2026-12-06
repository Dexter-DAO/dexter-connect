// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, click, flush, type RenderHandle } from './testRender';
import type { AccountStepView } from './accountOperations';

const overview = vi.hoisted(() => vi.fn());
vi.mock('./accountOperations', async (original) => ({
  ...await original<typeof import('./accountOperations')>(), getAccountOverview: overview,
}));

import { DexterAccountApproval, useDexterApprovalGate, type DexterApprovalGate } from './DexterAccountApproval';
import { rememberAccountName, resetAccountNamesForTests } from './accountName';
import { resetAccountSessionForTests, useDexterAccountSession, type DexterAccountSessionState } from './accountSession';

const identity = {
  profile: 'account-identity-v1' as const,
  session: { accessToken: 'token-abc', expiresAt: 4_102_444_800, expiresIn: 600, tokenType: 'Bearer' as const },
  credential: { userHandle: 'A'.repeat(22), credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
};
const step = (phase: AccountStepView['phase'], stepsRemaining: number | null = null): AccountStepView => ({
  step: 'approve-send', summary: '', statement: null, stepsRemaining, details: null, connection: null, tab: null,
  stopAll: null, signature: null, phase,
});

let view: RenderHandle | undefined;
afterEach(async () => {
  await view?.unmount(); view = undefined; vi.clearAllMocks();
  resetAccountNamesForTests(); resetAccountSessionForTests(); sessionStorage.clear();
});
const approveButton = () => view!.container.querySelector<HTMLButtonElement>('.dx-approval button')!;
const line = () => view!.container.querySelector('[role="status"]')!.textContent;

describe('DexterAccountApproval', () => {
  it('words each phase and enables Approve only when the step is ready', async () => {
    const lines: Array<[AccountStepView, string, boolean]> = [
      [step('preparing'), 'Getting this ready…', true],
      [step('ready'), '', false],
      [step('passkey'), 'Waiting for your passkey…', true],
      [step('sending'), 'Sending…', true],
      [step('confirmed'), 'Done.', true],
      [step('ready', 2), 'One more approval follows.', false],
      [step('ready', 4), '3 more approvals follow.', false],
    ];
    view = await render(<DexterAccountApproval view={lines[0][0]} onApprove={vi.fn()} accountName={null}/>);
    for (const [next, words, disabled] of lines) {
      await view.rerender(<DexterAccountApproval view={next} onApprove={vi.fn()} accountName={null}/>);
      expect(line()).toBe(words);
      expect(approveButton().disabled).toBe(disabled);
      expect(approveButton().textContent).toBe('Approve with passkey');
    }
  });

  it('doesn\'t count the approvals again when the page already has', async () => {
    view = await render(<DexterAccountApproval view={step('ready', 3)} onApprove={vi.fn()} counted accountName={null}/>);
    expect(line()).toBe('');
  });

  it('shows what is approved above the button', async () => {
    view = await render(<DexterAccountApproval view={step('ready')} onApprove={vi.fn()} accountName={null}><p>Send 5 USDC</p></DexterAccountApproval>);
    const text = view.container.textContent!;
    expect(text.indexOf('Send 5 USDC')).toBeLessThan(text.indexOf('Approve with passkey'));
  });

  it('says which passkey to pick: the signed-in Account\'s name, else the host\'s, else nothing', async () => {
    let session!: DexterAccountSessionState;
    function Signed() { session = useDexterAccountSession(); return null; }
    overview.mockResolvedValue({ owner: { name: 'Branch', kind: 'person' }, passkey: { name: 'Phone', createdAt: null } });
    vi.stubGlobal('fetch', vi.fn());
    view = await render(<><Signed/><DexterAccountApproval view={step('ready')} onApprove={vi.fn()}/></>);
    expect(view.container.querySelector('.dx-approval-as')).toBeNull();
    await view.rerender(<><Signed/><DexterAccountApproval view={step('ready')} onApprove={vi.fn()}/></>);
    session.accept(identity);
    await flush(); await flush();
    expect(view.container.querySelector('.dx-approval-as')!.textContent).toBe('Authorize as Branch');
    expect(overview).toHaveBeenCalledOnce();
    rememberAccountName(identity.credential.credentialId, 'Renamed');
    await flush();
    expect(view.container.querySelector('.dx-approval-as')!.textContent).toBe('Authorize as Renamed');
    await view.rerender(<DexterAccountApproval view={step('ready')} onApprove={vi.fn()} accountName="Treasury"/>);
    expect(view.container.querySelector('.dx-approval-as')!.textContent).toBe('Authorize as Treasury');
    await view.rerender(<DexterAccountApproval view={step('ready')} onApprove={vi.fn()} accountName={null}/>);
    expect(view.container.querySelector('.dx-approval-as')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('is a native, focusable button with a visible focus ring, and keeps still under reduced motion', async () => {
    view = await render(<><button type="button">Before</button><DexterAccountApproval view={step('ready')} onApprove={vi.fn()} accountName={null}/></>);
    const approve = approveButton();
    expect(approve.tagName).toBe('BUTTON');
    expect(approve.type).toBe('button');
    // In the tab order as a native button: no tabindex taking it out.
    expect(approve.getAttribute('tabindex')).toBeNull();
    approve.focus();
    expect(document.activeElement).toBe(approve);
    const css = view.container.querySelector('style')!.textContent!;
    expect(css).toMatch(/\.dx-approval\) :is\(button,a,input\):focus-visible\{outline:3px solid #994018/);
    expect(css).toMatch(/min-height:48px/);
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{:is\(\.dx-acct-primary,\.dx-acct-dark\):active:enabled\{transform:none\}\}/);
  });
});

describe('useDexterApprovalGate', () => {
  it('holds a prepared step until the owner taps Approve, and releases it from that tap', async () => {
    let gate!: DexterApprovalGate;
    function Flow({ view }: { view: AccountStepView }) {
      gate = useDexterApprovalGate();
      return <DexterAccountApproval view={view} onApprove={gate.approve} accountName={null}/>;
    }
    view = await render(<Flow view={step('preparing')}/>);
    let released = false;
    const held = gate.confirmStep().then(() => { released = true; });
    await view.rerender(<Flow view={step('ready')}/>);
    await flush();
    expect(released).toBe(false);
    // Activating the button (click, Enter or Space on a native button) is what lets the flow go on.
    await click(approveButton());
    await held;
    expect(released).toBe(true);
    // A second tap with nothing waiting does nothing.
    await click(approveButton());
  });

  it('ignores a tap before any step is waiting', async () => {
    let gate!: DexterApprovalGate;
    function Flow() { gate = useDexterApprovalGate(); return null; }
    view = await render(<Flow/>);
    expect(() => gate.approve()).not.toThrow();
  });
});
