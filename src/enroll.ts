// @dexterai/connect: createWallet (closed)
//
// Dexter Wallet is now Dexter Account; new wallet creation is closed. The Vault initialize route answers
// 503 while the Account replaces it. createWallet keeps its signature so existing
// callers compile, and fails at once with one typed code, before opening any
// window or passkey prompt. New users enroll a Dexter Account with
// enrollAccountIdentity; CreateWalletPanel with account wording does that.

import type {
  ConnectVault,
  DexterConnectConfig,
  CeremonyPhase,
  WalletStoreMode,
  AgentDelegationMode,
  WalletIdentityProof,
} from './types';
import { ConnectError } from './types';
import type { SpendPolicy } from './policy';

export interface CreateWalletConfig extends DexterConnectConfig {
  /**
   * Wallet-store behavior after successful creation. Defaults to `commit` for
   * backward compatibility. Use `provisional` when the created wallet must
   * pass a separate approval before becoming active.
   */
  walletStore?: WalletStoreMode;
  /** Label for the passkey in the OS keychain AND the wallet roster. Set at
   *  creation — the only moment naming is guaranteed to stick. Default "Dexter Wallet". */
  name?: string;
  /** RP id for the new credential. Default "dexter.cash". */
  rpId?: string;
  /** Consent-at-birth allowance the user authored at creation (chips $5/$20/$50
   *  or Custom; zero is not consent; build it with authoredPolicy()). When
   *  present it rides the /initialize body so the number becomes the server-side
   *  write-once consent record. The TTL is ruled fixed 30d — whatever the object
   *  carries, the wire always sends SESSION_TTL_30D. Absent → no policy authored
   *  (the vault initializes without one; nothing invents a default). */
  spendPolicy?: SpendPolicy;
  /**
   * When agent authority is configured. The default, `deferred`, creates the
   * wallet without an agent allowance. `configure-now` is an explicit
   * compatibility path for callers that have already collected a
   * `spendPolicy`. A deferred creation must not also carry a `spendPolicy`.
   */
  agentDelegation?: AgentDelegationMode;
  /** Called as the ceremony progresses, for live "connecting steps" UI:
   *  challenge → passkey → verifying → finalizing. */
  onPhase?: (phase: CeremonyPhase) => void;
}

export interface CreateWalletResult {
  /** Server-minted 16-byte user handle, base64url — the vault identity. */
  handle: string;
  /** base64url credential id of the new passkey. */
  credentialId: string;
  /** The freshly initialized vault (swig not yet deployed; deploys lazily). */
  vault: ConnectVault;
  /** Wallet name recorded at birth (server-confirmed via /initialize). Rides
   *  the result so a popup-typed name reaches the OPENER's wallet store —
   *  before 0.23.2 it lived only on the popup origin. null = unnamed. */
  label: string | null;
  /** Dexter-signed proof used to restore this Wallet's account relationship. */
  walletIdentityProof: WalletIdentityProof;
}

/** The code every SDK and the hosted page use for closed wallet creation. */
export const DEXTER_WALLET_CLOSED_CODE = 'dexter_wallet_closed';
export const DEXTER_WALLET_CLOSED_MESSAGE =
  "Dexter Wallet is now Dexter Account. Your Account works at dexter.cash; this app can't use it yet.";

/** Always rejects with `dexter_wallet_closed`. Use enrollAccountIdentity for new users. */
export async function createWallet(config: CreateWalletConfig = {}): Promise<CreateWalletResult> {
  void config;
  throw new ConnectError(DEXTER_WALLET_CLOSED_CODE, DEXTER_WALLET_CLOSED_MESSAGE);
}
