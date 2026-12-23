/**
 * @internal C4 (0.44.0): where connect's own flows tell the typed name's keeper (accountName.ts) that a moment to send it
 * has come: each step of an Account's or a Tab's opening once it is prepared (and again at its confirmation), the end of
 * either, and each overview read (accountOperations.ts). Its own small module, with no imports of its own, so neither
 * side imports the other: the root entry stays free of React, and a page that mocks either module still loads.
 */
import type { AccountIdentityResult } from './accountIdentity';

/** The overview as the keeper reads it: whether an Account exists, and the owner name the store holds. */
export interface AccountNameOccasionOverview {
  readonly account: unknown;
  readonly owner: { readonly name: string | null } | null;
}
/**
 * `identity` is the flow's own and only says which passkey's moment it is: the keeper sends under the current session
 * (C6). `ended` is true at the end of an Account's or a Tab's opening.
 */
export type AccountNameOccasion = (identity: AccountIdentityResult, overview?: AccountNameOccasionOverview, ended?: boolean) => void;

let listener: AccountNameOccasion | null = null;

/** The keeper listens; null removes it. One listener. */
export function listenForAccountNameOccasions(next: AccountNameOccasion | null): void {
  listener = next;
}

/** Whether anyone listens (a flow adds its step occasions only then). */
export function accountNameOccasionsHeard(): boolean {
  return listener !== null;
}

/** Called synchronously by the flows; never throws into them, and nothing waits on it. */
export function accountNameOccasion(identity: AccountIdentityResult, overview?: AccountNameOccasionOverview, ended?: boolean): void {
  try { listener?.(identity, overview, ended); } catch { /* The keeper's own; never the flow's. */ }
}
