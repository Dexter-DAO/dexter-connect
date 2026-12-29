// @dexterai/connect/hosted — the credential ceremony entry used by
// https://dexter.cash/connect and other first-party Dexter-hosted routes.
//
// The root package intentionally keeps passkeyLogin, continueWithDexter, and
// browser roster controls private. This entry gives the hosted page one narrow
// dispatcher instead. It pins the API and transport, checks the browser origin,
// and preserves provisional Wallet results for an off-origin opener.

import { DEXTER_WALLET_CLOSED_CODE, DEXTER_WALLET_CLOSED_MESSAGE, type CreateWalletResult } from './enroll';
import { recoverWallet } from './recover';
import {
  runHostedMissingVaultRecoveryProof as runMissingVaultRecoveryProof,
} from './missingVaultRecovery';
import type { AuthenticationResponseJSON } from '@simplewebauthn/browser';
import { continueWithDexter, passkeyLogin, type ContinueResult } from './relay';
import type { SpendPolicy } from './policy';
import type {
  CeremonyPhase,
  RecoverOutcome,
  SignInResult,
  WalletStoreMode,
} from './types';
import {
  ConnectError,
  resolveAgentDelegationMode,
  resolveWalletStoreMode,
} from './types';
import { DEXTER_API_BASE } from './trust';
import { withTokenTransport } from './storageNamespace';
import {
  signInAccountIdentity,
  enrollAccountIdentity,
  type AccountIdentityResult,
} from './accountIdentity';
export type { AccountIdentityResult } from './accountIdentity';

/** The only production browser origin allowed to run an inline Dexter ceremony. */
export const DEXTER_HOSTED_CEREMONY_ORIGIN = 'https://dexter.cash';

export type HostedCeremonyOperation = 'signin' | 'continue' | 'create' | 'recover' | 'account-signin' | 'account-enroll';
export type HostedContinueResult = ContinueResult;

interface HostedCeremonyBase {
  /** Commit to Dexter's host-side Wallet store, or return the Wallet provisionally. */
  walletStore?: WalletStoreMode;
  onPhase?: (phase: CeremonyPhase) => void;
}

export interface HostedSignInCeremony extends HostedCeremonyBase {
  operation: 'signin';
  targetUserHandle?: string;
}

type HostedDelegationChoice =
  | {
      agentDelegation: 'configure-now';
      spendPolicy: SpendPolicy;
    }
  | {
      agentDelegation: 'deferred';
      spendPolicy?: never;
    }
  | {
      agentDelegation?: undefined;
      spendPolicy?: SpendPolicy;
    };

export type HostedContinueCeremony = HostedCeremonyBase & HostedDelegationChoice & {
  operation: 'continue';
  name?: string;
};

export type HostedCreateCeremony = HostedCeremonyBase & HostedDelegationChoice & {
  operation: 'create';
  name?: string;
};

export interface HostedRecoverCeremony extends HostedCeremonyBase {
  operation: 'recover';
  preferImmediate?: boolean;
}

export interface HostedAccountSignInCeremony {
  operation: 'account-signin';
  targetUserHandle?: string;
  onPhase?: (phase: CeremonyPhase) => void;
}

export interface HostedAccountEnrollCeremony {
  operation: 'account-enroll';
  name?: string;
  onPhase?: (phase: CeremonyPhase) => void;
}

export type HostedCeremonyRequest =
  | HostedSignInCeremony
  | HostedContinueCeremony
  | HostedCreateCeremony
  | HostedRecoverCeremony
  | HostedAccountSignInCeremony
  | HostedAccountEnrollCeremony;

export type HostedCeremonyResult<O extends HostedCeremonyOperation> =
  O extends 'account-signin' | 'account-enroll'
    ? AccountIdentityResult
    : O extends 'signin'
    ? SignInResult
    : O extends 'continue'
      ? HostedContinueResult
      : O extends 'create'
        ? CreateWalletResult
        : RecoverOutcome;

/**
 * Run one first-party hosted Wallet ceremony.
 *
 * The caller chooses only the operation and host-side persistence behavior.
 * API origin and transport are fixed here so a hosted route cannot drift into
 * a second implementation or accept an opener-controlled credential server.
 */
export function runHostedCeremony(request: HostedSignInCeremony): Promise<SignInResult>;
export function runHostedCeremony(
  request: HostedContinueCeremony,
): Promise<HostedContinueResult>;
export function runHostedCeremony(request: HostedCreateCeremony): Promise<CreateWalletResult>;
export function runHostedCeremony(request: HostedRecoverCeremony): Promise<RecoverOutcome>;
export function runHostedCeremony(request: HostedAccountSignInCeremony | HostedAccountEnrollCeremony): Promise<AccountIdentityResult>;
export async function runHostedCeremony(
  request: HostedCeremonyRequest,
): Promise<SignInResult | HostedContinueResult | CreateWalletResult | RecoverOutcome | AccountIdentityResult> {
  assertHostedCeremonyOrigin();
  // This page may answer a third-party opener. A PRF output never crosses to one: the hosted
  // ceremonies take no PRF receiver, and connect strips any output from the passkey's answer.
  if (request !== null && typeof request === 'object' && 'prf' in request) {
    throw new ConnectError('prf_requires_first_party',
      'PRF output is delivered only inline on https://dexter.cash, never through the hosted popup');
  }
  // The opener is another origin and can use only a token: these ask for one even where the page set
  // `sessionTransport: 'cookie'`, and set no cookie for dexter.cash on the opener's behalf.
  if (request.operation === 'account-signin') {
    const { targetUserHandle, onPhase } = request;
    return withTokenTransport(() => signInAccountIdentity({
      apiBase: DEXTER_API_BASE, transport: 'inline',
      ...(targetUserHandle === undefined ? {} : { targetUserHandle }),
      ...(onPhase === undefined ? {} : { onPhase }),
    }));
  }
  if (request.operation === 'account-enroll') {
    const { name, onPhase } = request;
    return withTokenTransport(() => enrollAccountIdentity({
      apiBase: DEXTER_API_BASE, transport: 'inline',
      ...(name === undefined ? {} : { name }),
      ...(onPhase === undefined ? {} : { onPhase }),
    }));
  }
  const walletStore = resolveWalletStoreMode(request.walletStore);
  assertHostedDelegationChoice(request);
  const persistence = walletStore === 'provisional' ? { walletStore } : {};

  switch (request.operation) {
    case 'signin':
      return (await passkeyLogin(
        {
          apiBase: DEXTER_API_BASE,
          transport: 'inline',
          ...(request.targetUserHandle !== undefined ? { targetUserHandle: request.targetUserHandle } : {}),
          ...persistence,
        },
        request.onPhase,
      ));
    case 'continue':
      return (await continueWithDexter(
        {
          apiBase: DEXTER_API_BASE,
          transport: 'inline',
          ...persistence,
          ...(request.name !== undefined ? { name: request.name } : {}),
          ...(request.spendPolicy !== undefined ? { spendPolicy: request.spendPolicy } : {}),
          ...(request.agentDelegation !== undefined
            ? { agentDelegation: request.agentDelegation }
            : {}),
        },
        request.onPhase,
      ));
    case 'create':
      // Wallet creation is closed; the hosted page offers Account sign-up instead.
      throw new ConnectError(DEXTER_WALLET_CLOSED_CODE, DEXTER_WALLET_CLOSED_MESSAGE);
    case 'recover':
      return (await recoverWallet({
        apiBase: DEXTER_API_BASE,
        transport: 'inline',
        ...persistence,
        ...(request.preferImmediate !== undefined
          ? { preferImmediate: request.preferImmediate }
          : {}),
        ...(request.onPhase !== undefined ? { onPhase: request.onPhase } : {}),
      }));
    default:
      throw new ConnectError('unsupported_hosted_ceremony');
  }
}

/**
 * Run only the account-bound missing-Vault proof supplied by an opener after
 * the exact popup handshake. API/session binding and completion stay in the
 * opener; this page receives no account token.
 * @deprecated Vault-only repair. A Dexter Account needs no Vault row; use `signInAccountIdentity` and `openAccount`. Kept until dexter-fe's hosted page moves; to be removed.
 */
export async function runHostedMissingVaultRecoveryProof(
  options: unknown,
): Promise<AuthenticationResponseJSON> {
  assertHostedCeremonyOrigin();
  return runMissingVaultRecoveryProof(options);
}

function assertHostedDelegationChoice(request: HostedCeremonyRequest): void {
  if (request.operation !== 'continue' && request.operation !== 'create') return;
  const agentDelegation = resolveAgentDelegationMode(
    request.agentDelegation ?? (request.spendPolicy ? 'configure-now' : undefined),
  );
  if (agentDelegation === 'configure-now' && !request.spendPolicy) {
    throw new ConnectError(
      'missing_spend_policy',
      'agentDelegation configure-now requires a spendPolicy',
    );
  }
  if (agentDelegation === 'deferred' && request.spendPolicy) {
    throw new ConnectError(
      'conflicting_agent_delegation',
      'agentDelegation deferred cannot include a spendPolicy',
    );
  }
}

function assertHostedCeremonyOrigin(): void {
  if (
    typeof window === 'undefined' ||
    window.location.origin !== DEXTER_HOSTED_CEREMONY_ORIGIN
  ) {
    throw new ConnectError(
      'hosted_ceremony_origin_required',
      `Hosted Wallet ceremonies run only on ${DEXTER_HOSTED_CEREMONY_ORIGIN}`,
    );
  }
}
