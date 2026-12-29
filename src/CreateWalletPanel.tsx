import { useEffect, useId, useState, type ReactElement } from 'react';

import { DexterButton, ensureDexterButtonStyles, cx } from './DexterButton';
import { AllowanceChips } from './AllowanceChips';
import { ensureConsentStyles } from './consentStyles';
import { ceremonyPhaseLabel } from './phase';
import { authoredPolicy } from './policy';
import { createWallet, type CreateWalletResult } from './enroll';
import { enrollAccountIdentity, type AccountIdentityResult } from './accountIdentity';
import { defaultPasskeyName } from './passkeyName';
import { shouldUsePopup } from './popup';
import {
  ConnectError,
  type AgentDelegationMode,
  type CeremonyPhase,
} from './types';

// ─────────────────────────────────────────────────────────────────────────────
// CreateWalletPanel: the turnkey wallet-create surface. The default creates
// the owner's wallet. Explicit configure-now doors collect an allowance. Off-origin
// ceremonies continue into the hosted Dexter window, which is the sole place
// that collects the applicable values; the outer page never displays a choice
// that the popup would discard or duplicate.
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateWalletPanelProps {
  /** Use the credential-only Account ceremony in place of wallet creation. */
  /** `made.name`: what the new passkey is called in the phone's or browser's chooser; null when a Dexter window named it. */
  onCredentialCreated?: (result: AccountIdentityResult, made: { readonly name: string | null }) => void;
  /** Fired with the minted wallet the moment creation succeeds. */
  onCreated?: (result: CreateWalletResult) => void;
  /** Fired with the typed error if the ceremony fails. */
  onError?: (error: ConnectError) => void;
  /** Compatibility-only: omitted or exactly https://api.dexter.cash. */
  apiBase?: string;
  /** Where the WebAuthn ceremony runs. Default 'auto' (createWallet's default). */
  transport?: 'auto' | 'popup' | 'inline';
  /** Show the optional name field immediately (default), on request, or never. */
  showName?: boolean | 'on-request';
  /**
   * `deferred` is the default and omits the agent-allowance UI.
   * `configure-now` is the explicit compatibility flow for an allowance.
   */
  agentDelegation?: AgentDelegationMode;
  /** Extra className composed after the brand classes. */
  className?: string;
  /** Dexter Account wording by default. `'wallet'` is kept for old hosts and is deprecated. */
  terminology?: 'wallet' | 'account';
  /** Hide when the containing panel already carries Dexter's mark. */
  withMark?: boolean;
  /**
   * Account wording only: fired with the new Account when the host has no
   * credential handler. Dexter Wallet is now Dexter Account, so account wording always
   * enrolls an Account; without either handler the panel says where it works.
   */
  onAccountCreated?: (result: AccountIdentityResult) => void;
  /** An equal-weight second choice shown beside the create button (e.g. Sign in). */
  secondaryAction?: { label: string; onClick: () => void; disabled?: boolean };
  /** Replaces the passkey hint under the buttons. */
  passkeyHintText?: string;
}

const FINE_PRINT =
  'This is the wallet-wide agent allowance. You can revoke it anytime. Starter credit, if available, is separate and never raises this limit.';

/** The turnkey consent-at-birth create panel. */
export function CreateWalletPanel(props: CreateWalletPanelProps): ReactElement {
  const {
    onCreated,
    onError,
    apiBase,
    transport,
    showName = true,
    agentDelegation = 'deferred',
    className,
    terminology = 'account',
    withMark = true,
  } = props;
  const account = terminology === 'account';
  const credentialOnly = !!props.onCredentialCreated;
  const { secondaryAction } = props;
  const [accountReady, setAccountReady] = useState(false);
  useEffect(ensureConsentStyles, []);
  useEffect(ensureDexterButtonStyles, []);
  const nameInputId = useId();

  const [name, setName] = useState('');
  const [value, setValue] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<CeremonyPhase | null>(null);
  const [error, setError] = useState<ConnectError | null>(null);
  const [resolvedTransport, setResolvedTransport] = useState<
    'unknown' | 'inline' | 'popup'
  >(
    transport === 'inline' ? 'inline' : transport === 'popup' ? 'popup' : 'unknown',
  );

  useEffect(() => {
    setResolvedTransport(shouldUsePopup(transport) ? 'popup' : 'inline');
  }, [transport]);

  const hosted = resolvedTransport === 'popup';
  const ownerOnly = credentialOnly || agentDelegation === 'deferred';
  const passkeyHint = Boolean(secondaryAction) || (account && ownerOnly && resolvedTransport === 'inline');
  const policy =
    resolvedTransport === 'inline' && !ownerOnly
      ? authoredPolicy(value ?? '')
      : null;
  const canContinue = hosted || ownerOnly || Boolean(policy);
  const statusText = running
    ? phase
      ? ceremonyPhaseLabel(phase)
      : 'Starting your passkey…'
    : resolvedTransport === 'unknown'
      ? account ? 'Preparing account setup...' : 'Preparing wallet setup…'
      : hosted
        ? account ? 'Account setup continues in Dexter.' : 'Wallet setup continues in Dexter Wallet.'
        : ownerOnly
          ? ''
          : policy
            ? 'Ready to create.'
            : 'Choose an agent allowance.';

  const handleCreate = async (): Promise<void> => {
    // Busy guard: ignore taps while a ceremony is already in flight.
    if (running) return;
    // Inline configure-now creation is gated on the authored policy. Deferred
    // creation is explicitly owner-only. Hosted creation owns the choice in the
    // Dexter window, so the outer page supplies no shadow value.
    if (resolvedTransport === 'unknown' || (!hosted && !ownerOnly && !policy)) return;

    setError(null);
    setRunning(true);
    setPhase(null);
    try {
      if (props.onCredentialCreated || account) {
        // Dexter Wallet is now Dexter Account; account wording always creates an Account.
        const passkeyName = hosted ? null : name.trim() || defaultPasskeyName();
        const result = await enrollAccountIdentity({ name: passkeyName ?? undefined, apiBase, transport, onPhase: setPhase });
        if (props.onCredentialCreated) props.onCredentialCreated(result, { name: passkeyName });
        else if (props.onAccountCreated) props.onAccountCreated(result);
        else setAccountReady(true);
        return;
      }
      const result = await createWallet({
        name: hosted ? undefined : name.trim() || (account ? 'Dexter account' : 'Dexter Wallet'),
        spendPolicy: hosted ? undefined : policy ?? undefined,
        agentDelegation,
        apiBase,
        transport,
        onPhase: setPhase,
      });
      onCreated?.(result);
    } catch (e) {
      const err =
        e instanceof ConnectError
          ? e
          : new ConnectError('create_failed', e instanceof Error ? e.message : String(e));
      setError(err);
      onError?.(err);
    } finally {
      setRunning(false);
      setPhase(null);
    }
  };

  const nameField = (
    <div className="dx-cwp__field">
      <label className="dx-cwp__label" htmlFor={nameInputId}>
        {credentialOnly ? 'Passkey name' : account ? 'Account name' : 'Name your wallet'}
      </label>
      <input
        id={nameInputId}
        className="dx-cwp__name"
        maxLength={40}
        placeholder={account ? 'Dexter account' : 'Dexter Wallet'}
        value={name}
        disabled={running}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
      />
    </div>
  );

  return (
    <div className={cx('dx-cwp', className)}>
      {resolvedTransport === 'inline' && showName === true && nameField}

      {hosted ? (
        <p className="dx-cwp__hosted">
          {account ? 'Finish setup in Dexter.' : ownerOnly
            ? 'Finish setup in Dexter Wallet.'
            : 'Choose a name and agent allowance in Dexter Wallet.'}
        </p>
      ) : resolvedTransport === 'inline' ? (
        !ownerOnly ? (
          <>
            <div className="dx-cwp__field">
              <span className="dx-cwp__label">What agents may spend automatically, per 30 days</span>
              <AllowanceChips value={value} onChange={setValue} disabled={running} />
            </div>
            <p className="dx-cwp__fine">{FINE_PRINT}</p>
          </>
        ) : null
      ) : null}

      {error && (
        <div className="dx-cwp__err" role="alert" aria-live="assertive">
          {error.message || error.code}
        </div>
      )}

      {statusText && (
        <p className="dx-cwp__status" role="status" aria-live="polite">
          {statusText}
        </p>
      )}

      {accountReady ? (
        <p className="dx-cwp__status" role="status" aria-live="polite">
          Your Dexter Account is ready. It works at dexter.cash; this app can't use it yet.
        </p>
      ) : secondaryAction ? (
        <div className="dx-cwp__choices">
          <button
            type="button"
            className="dx-cwp__secondary"
            aria-describedby={`${nameInputId}-hint`}
            disabled={running || secondaryAction.disabled}
            onClick={secondaryAction.onClick}
          >
            {secondaryAction.label}
          </button>
          <DexterButton
            block
            withMark={withMark}
            className="dx-cwp__cta"
            aria-describedby={passkeyHint ? `${nameInputId}-hint` : undefined}
            loading={running}
            loadingLabel={phase ? ceremonyPhaseLabel(phase) : 'Creating…'}
            disabled={!canContinue || resolvedTransport === 'unknown'}
            onClick={handleCreate}
          >
            {error ? 'Retry' : account ? 'Create my Account' : 'Create your Dexter Wallet'}
          </DexterButton>
        </div>
      ) : (
        <DexterButton
          block
          withMark={withMark}
          className="dx-cwp__cta"
          aria-describedby={passkeyHint ? `${nameInputId}-hint` : undefined}
          loading={running}
          loadingLabel={phase ? ceremonyPhaseLabel(phase) : 'Creating…'}
          disabled={!canContinue || resolvedTransport === 'unknown'}
          onClick={handleCreate}
        >
          {error
            ? 'Retry'
            : hosted
              ? account ? 'Continue to Dexter' : 'Continue to Dexter Wallet'
              : account ? (ownerOnly ? 'Create my Account' : 'Create account') : 'Create your Dexter Wallet'}
        </DexterButton>
      )}
      {passkeyHint && !accountReady && <p className="dx-cwp__hint" id={`${nameInputId}-hint`}>{props.passkeyHintText ?? 'Your device will ask for a passkey.'}</p>}
      {showName === 'on-request' && resolvedTransport === 'inline' && (
        <details className="dx-cwp__naming">
          <summary>Name this {credentialOnly || account ? 'passkey' : 'wallet'}</summary>
          {nameField}
        </details>
      )}
    </div>
  );
}
