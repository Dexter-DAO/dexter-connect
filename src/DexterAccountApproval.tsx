'use client';

import { useCallback, useRef, type ReactNode } from 'react';
import type { AccountStepView } from './accountOperations';
import { ACCOUNT_APPROVAL_CSS } from './accountEntryStyles';
import { useDexterAccountName } from './accountName';

export interface DexterApprovalGate {
  /** Pass to `confirmStep` of any Account flow (openAccount, sendFromAccount, grantConnection, closeTab…). */
  readonly confirmStep: () => Promise<void>;
  /** Call from the Approve button's own click: the passkey prompt then comes from that tap. */
  readonly approve: () => void;
}

/**
 * Hold each prepared step until the owner taps Approve. Browsers that need a
 * user gesture for a passkey prompt see the prompt as coming from that tap.
 */
export function useDexterApprovalGate(): DexterApprovalGate {
  const release = useRef<(() => void) | null>(null);
  const confirmStep = useCallback(() => new Promise<void>(resolve => { release.current = resolve; }), []);
  const approve = useCallback(() => { const go = release.current; release.current = null; go?.(); }, []);
  return { confirmStep, approve };
}

export interface DexterAccountApprovalProps {
  /** The step as the flow's `onStep` last reported it. */
  view: AccountStepView;
  /** The gate's `approve`. */
  onApprove: () => void;
  /** What is being approved, shown above the button. */
  children?: ReactNode;
  /** The page has already said how many approvals there are, so the line under the button doesn't count them again. */
  counted?: boolean;
  /**
   * The name in "Authorize as {name}", so the person knows which passkey to
   * pick. Left out, the signed-in Account's name; null hides the line.
   */
  accountName?: string | null;
  /** Layout only, on the button group. */
  className?: string;
  styleNonce?: string;
}

function phaseLine(view: AccountStepView, more: number): string {
  if (view.phase === 'preparing') return 'Getting this ready…';
  if (view.phase === 'passkey') return 'Waiting for your passkey…';
  if (view.phase === 'sending') return 'Sending…';
  if (view.phase === 'confirmed') return 'Done.';
  if (more === 1) return 'One more approval follows.';
  return more > 1 ? `${more} more approvals follow.` : '';
}

/** One approval: "Approve with passkey", enabled once the step is ready. The tap is what opens the passkey prompt. */
export function DexterAccountApproval({ view, onApprove, children, counted = false, accountName, className = '', styleNonce }: DexterAccountApprovalProps) {
  const ownName = useDexterAccountName(accountName === undefined ? undefined : null);
  const name = accountName === undefined ? ownName : accountName?.trim() || null;
  const waiting = view.phase !== 'ready';
  const more = !counted && view.stepsRemaining !== null && view.stepsRemaining > 1 ? view.stepsRemaining - 1 : 0;
  return <>
    {children}
    <div className={`dx-approval ${className}`.trim()}>
      <style nonce={styleNonce}>{ACCOUNT_APPROVAL_CSS}</style>
      {/* Which passkey to pick in the chooser. Nothing when no name is known. */}
      {name ? <p className="dx-approval-as">Authorize as <b>{name}</b></p> : null}
      <button type="button" className="dx-acct-primary" disabled={waiting} onClick={onApprove}>Approve with passkey</button>
      <p className="dx-acct-hint" role="status">{phaseLine(view, more)}</p>
    </div>
  </>;
}
