// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the create ceremony so gating/flow can be driven deterministically.
const createWallet = vi.fn();
vi.mock('./enroll', () => ({ createWallet: (cfg: unknown) => createWallet(cfg) }));

import { CreateWalletPanel } from './CreateWalletPanel';
import { ConnectError } from './types';
import type { CreateWalletResult } from './enroll';
import { render, click, type, flush } from './testRender';

function cta(container: HTMLElement): HTMLButtonElement {
  const btn = container.querySelector('button.dx-cwp__cta');
  if (!btn) throw new Error('CTA button not found');
  return btn as HTMLButtonElement;
}
function radio(container: HTMLElement, label: string): HTMLElement {
  const option = Array.from(container.querySelectorAll('label.dx-allow__option')).find(
    (c) => (c.textContent ?? '').trim().toUpperCase() === label.toUpperCase(),
  );
  const el = option?.querySelector('input[type="radio"]');
  if (!el) throw new Error(`chip "${label}" not found`);
  return el as HTMLElement;
}

const OK: CreateWalletResult = {
  handle: 'h',
  credentialId: 'c',
  walletIdentityProof: {
    token: 'wallet-proof',
    tokenType: 'Bearer',
    expiresAt: 2_000_000_000,
    expiresIn: 2_592_000,
  },
  label: 'Dexter Wallet',
  vault: {
    vaultPda: 'v',
    swigAddress: 's',
    receiveAddress: null,
    usdcAta: null,
    publicKey: 'p',
    userHandle: 'h',
    credentialId: 'c',
  },
};

beforeEach(() => {
  createWallet.mockReset();
});

describe('CreateWalletPanel — creation choices', () => {
  it('uses Dexter Account wording by default', async () => {
    const { container } = await render(<CreateWalletPanel transport="inline" />);
    expect(cta(container).textContent).toBe('Create my Account');
    expect(container.textContent).not.toMatch(/Dexter Wallet/);
  });

  it('creates the owner Wallet by default without an allowance choice', async () => {
    const { container } = await render(<CreateWalletPanel terminology="wallet" transport="inline" />);
    expect(cta(container).textContent).toMatch(/Create your Dexter Wallet/i);
    expect(container.querySelector('.dx-allow')).toBeNull();
    expect(container.querySelector('.dx-cwp__fine')).toBeNull();
    expect(container.querySelector('.dx-cwp__status')).toBeNull();
    expect(cta(container).disabled).toBe(false);
  });

  it('zero is not consent: custom "0" leaves the CTA disabled', async () => {
    const { container } = await render(
      <CreateWalletPanel terminology="wallet" transport="inline" agentDelegation="configure-now" />,
    );
    await click(radio(container, 'Custom'));
    await type(container.querySelector('input[inputmode="decimal"]'), '0');
    expect(cta(container).disabled).toBe(true);
  });

  it('a valid authored amount enables the CTA', async () => {
    const { container } = await render(
      <CreateWalletPanel terminology="wallet" transport="inline" agentDelegation="configure-now" />,
    );
    await click(radio(container, '$20'));
    expect(cta(container).disabled).toBe(false);
  });

  it('owner-only mode needs no allowance and enables creation immediately', async () => {
    const { container } = await render(
      <CreateWalletPanel terminology="wallet" transport="inline" agentDelegation="deferred" />,
    );
    expect(container.querySelector('.dx-allow')).toBeNull();
    expect(container.querySelector('.dx-cwp__fine')).toBeNull();
    expect(container.querySelector('.dx-cwp__status')).toBeNull();
    expect(cta(container).disabled).toBe(false);
  });
});

describe('CreateWalletPanel — composition', () => {
  it('renders the name field for the default owner Wallet', async () => {
    const { container } = await render(<CreateWalletPanel terminology="wallet" transport="inline" />);
    expect(container.textContent).toContain('Name your wallet');
    expect(container.textContent).not.toContain('What agents may spend automatically, per 30 days');
    const name = container.querySelector('input[maxlength="40"]') as HTMLInputElement | null;
    expect(name).not.toBeNull();
    expect(name!.getAttribute('placeholder')).toBe('Dexter Wallet');
  });

  it('renders the allowance controls only for explicit configure-now creation', async () => {
    const { container } = await render(
      <CreateWalletPanel terminology="wallet" transport="inline" agentDelegation="configure-now" />,
    );
    expect(container.textContent).toContain('What agents may spend automatically, per 30 days');
    expect(container.textContent).toContain(
      'Starter credit, if available, is separate and never raises this limit.',
    );
  });

  it('hides the name field when showName is false', async () => {
    const { container } = await render(
      <CreateWalletPanel terminology="wallet" showName={false} transport="inline" />,
    );
    expect(container.textContent).not.toContain('Name your wallet');
  });
});

describe('CreateWalletPanel — ceremony flow', () => {
  it('calls createWallet with the authored policy + trimmed name and fires onCreated', async () => {
    createWallet.mockResolvedValue(OK);
    const onCreated = vi.fn();
    const { container } = await render(
      <CreateWalletPanel terminology="wallet"
        onCreated={onCreated}
        apiBase="https://api.dexter.cash"
        transport="inline"
        agentDelegation="configure-now"
      />,
    );
    await type(container.querySelector('input[maxlength="40"]'), '  My Wallet  ');
    await click(radio(container, '$20'));
    await click(cta(container));
    await flush();

    expect(createWallet).toHaveBeenCalledTimes(1);
    const arg = createWallet.mock.calls[0][0];
    expect(arg.name).toBe('My Wallet');
    expect(arg.spendPolicy).toEqual({ spendLimitAtomic: '20000000', sessionTtlSeconds: '2592000' });
    expect(arg.apiBase).toBe('https://api.dexter.cash');
    expect(arg.transport).toBe('inline');
    expect(onCreated).toHaveBeenCalledWith(OK);
  });

  it('defaults the name to "Dexter Wallet" when blank', async () => {
    createWallet.mockResolvedValue(OK);
    const { container } = await render(<CreateWalletPanel terminology="wallet" transport="inline" />);
    await click(cta(container));
    await flush();
    expect(createWallet.mock.calls[0][0].name).toBe('Dexter Wallet');
  });

  it('creates owner-only without inventing a spend policy', async () => {
    createWallet.mockResolvedValue(OK);
    const { container } = await render(
      <CreateWalletPanel terminology="wallet" transport="inline" agentDelegation="deferred" />,
    );

    await click(cta(container));
    await flush();

    expect(createWallet).toHaveBeenCalledWith(
      expect.objectContaining({
        agentDelegation: 'deferred',
        spendPolicy: undefined,
      }),
    );
  });

  it('surfaces a ConnectError inline + via onError, then offers Retry (state preserved)', async () => {
    createWallet.mockRejectedValue(new ConnectError('initialize_failed', 'boom'));
    const onError = vi.fn();
    const { container } = await render(
      <CreateWalletPanel terminology="wallet"
        onError={onError}
        transport="inline"
        agentDelegation="configure-now"
      />,
    );
    await click(radio(container, '$20'));
    await click(cta(container));
    await flush();

    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0][0] as ConnectError).code).toBe('initialize_failed');
    expect(cta(container).textContent).toMatch(/Retry/i);
    expect(cta(container).disabled).toBe(false);
    // authored state preserved
    expect((radio(container, '$20') as HTMLInputElement).checked).toBe(true);
    // an inline error node exists
    const err = container.querySelector('[role="alert"], .dx-cwp__err');
    expect(err).not.toBeNull();
    expect((err!.textContent ?? '').length).toBeGreaterThan(0);
  });

  it('ignores clicks while a ceremony is already in flight (busy guard)', async () => {
    let resolve!: (r: CreateWalletResult) => void;
    createWallet.mockImplementation(() => new Promise<CreateWalletResult>((r) => (resolve = r)));
    const { container } = await render(
      <CreateWalletPanel terminology="wallet" transport="inline" agentDelegation="configure-now" />,
    );
    await click(radio(container, '$20'));
    await click(cta(container)); // starts ceremony
    await click(cta(container)); // should be ignored (disabled/loading)
    expect(createWallet).toHaveBeenCalledTimes(1);
    resolve(OK);
    await flush();
  });

  it('makes the hosted Dexter window the sole allowance author off-origin', async () => {
    createWallet.mockResolvedValue(OK);
    const { container } = await render(<CreateWalletPanel terminology="wallet" transport="popup" />);

    expect(container.querySelector('.dx-allow')).toBeNull();
    expect(container.textContent).toContain('Finish setup in Dexter Wallet.');
    expect(cta(container).textContent).toMatch(/Continue to Dexter Wallet/i);
    expect(cta(container).disabled).toBe(false);

    await click(cta(container));
    await flush();

    expect(createWallet).toHaveBeenCalledWith(
      expect.objectContaining({
        transport: 'popup',
        name: undefined,
        spendPolicy: undefined,
        agentDelegation: 'deferred',
      }),
    );
  });

  it('tells the hosted window to defer agent authority without allowance copy', async () => {
    createWallet.mockResolvedValue(OK);
    const { container } = await render(
      <CreateWalletPanel terminology="wallet" transport="popup" agentDelegation="deferred" />,
    );

    expect(container.textContent).toContain('Finish setup in Dexter Wallet.');
    expect(container.textContent).not.toContain('agent allowance');
    await click(cta(container));
    await flush();

    expect(createWallet).toHaveBeenCalledWith(
      expect.objectContaining({ agentDelegation: 'deferred' }),
    );
  });
});

it('shows the confirmed-absence restart guidance without another automatic ceremony', async () => {
  createWallet.mockRejectedValueOnce(new ConnectError('enrollment_not_saved', 'Wallet setup was not saved. Start again to create your wallet.'));
  const {container} = await render(<CreateWalletPanel terminology="wallet" transport="inline" />);
  await click(cta(container));
  await flush();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Wallet setup was not saved. Start again to create your wallet.');
  expect(cta(container).disabled).toBe(false);
  expect(createWallet).toHaveBeenCalledOnce();
});
