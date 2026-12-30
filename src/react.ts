// @dexterai/connect/react — React surface.
// Recover-mode outcome types re-exported here so a react-only consumer never
// needs a second import from the root entry (Rule #7 — one obvious path).
export type {
  ConnectVault,
  RecoverOutcome,
  RecoverVault,
  SignInResult,
  WalletIdentityProof,
} from './types';
export type { CreateWalletResult } from './enroll';
export type { WalletAccountRelationSnapshot } from './relationController';

// Dexter's branded action button. Consumers can wire it to the canonical
// control or a Wallet-creation action.
export { DexterButton, DexterMark } from './DexterButton';
export type { DexterButtonProps } from './DexterButton';

export type { DexterAccountSession } from './useDexterIdentity';
export {
  useDexterConnection,
  REMOVE_DEXTER_FROM_DEVICE_CONFIRMATION,
} from './useDexterConnection';
export type {
  DexterConnectionOperation,
  DexterConnectionTarget,
  DexterIdentityView,
  DexterWalletView,
  RemoveDexterFromDeviceConfirmation,
  RemoveDexterFromDeviceResult,
  UseDexterConnectionConfig,
  UseDexterConnection,
} from './useDexterConnection';
export type {
  DexterConnectionIntent,
  DexterConnectionCapability,
  DexterControlStage,
  DexterControlPrimaryAction,
  DexterConnectionPermissions,
  DexterControlModel,
} from './connectionContract';

// Wallet-creation chrome. AllowanceChips is the $5/$20/$50/Custom primitive
// (none preselected; zero is not consent). CreateWalletPanel either collects an
// authored allowance or, when explicitly deferred, creates owner-only. One
// creation surface for every door; themeable via --dx-* CSS vars.
export { AllowanceChips } from './AllowanceChips';
export type { AllowanceChipsProps } from './AllowanceChips';
export { CreateWalletPanel } from './CreateWalletPanel';
export type { CreateWalletPanelProps } from './CreateWalletPanel';

export { DexterAccountControl } from './DexterAccountControl';
export type { DexterAccountControlProps } from './DexterAccountControl';
// The Dexter Account's own pieces, with the look dexter.cash uses: the browser's
// sign-in, the Account's name, Sign in / Create, and the one-tap approval.
export { useDexterAccountSession } from './accountSession';
// The same one setting as the root entry's: call it before the first component reads a store.
export { configureDexterConnect, storageNamespace } from './storageNamespace';
export type {
  DexterConnectSettings, DexterSessionEnding, DexterSessionForgotten, DexterSessionTransport, DexterSignOutStarting,
} from './storageNamespace';
// C19: the same comparison connect's own calls make, for a page that calls Dexter itself.
export { ensureAnswerIsForSignIn, writeHeadersForSignIn } from './otherPasskey';
export type { DexterSignInPasskey } from './otherPasskey';
export type { DexterAccountSessionState } from './accountSession';
export {
  useDexterAccountName,
  useDexterAccountNameStatus,
  saveAccountName,
  rememberAccountName,
  rememberOverviewName,
  saveNameAfterOpeningStep,
  accountNameFrom,
  DEFAULT_ACCOUNT_NAME,
  ACCOUNT_NAME_MAX,
} from './accountName';
export type { AccountNameSave, DexterAccountNameStatus } from './accountName';
export { DexterAccountEntry } from './DexterAccountEntry';
export { DexterRefusedPasskey } from './DexterRefusedPasskey';
export type { DexterRefusedPasskeyProps, ReturningWallet } from './DexterRefusedPasskey';
export { NOT_A_DEXTER_ACCOUNT_CODES, readWalletAccounts, readWalletWithdrawable, refusedPasskey, refusedPasskeyMessage } from './refusedPasskey';
export type { RefusedPasskey, WalletAccounts } from './refusedPasskey';
export type { DexterAccountEntryProps } from './DexterAccountEntry';
export { DexterAccountApproval, useDexterApprovalGate } from './DexterAccountApproval';
export type { DexterAccountApprovalProps, DexterApprovalGate } from './DexterAccountApproval';
export { DexterAccountSummary } from './DexterAccountSummary';
export type { DexterAccountSummaryProps } from './DexterAccountSummary';
export { DEFAULT_ACCOUNT_NAVIGATION } from './accountNavigation';
export type { AccountDestination, AccountNavigation, AccountMenuItem, AccountLinkComponent } from './accountNavigation';

export {
  AppInstallButtons,
  claudeWebConnectorUrl,
  chatgptPluginsUrl,
  cursorInstallUrl,
  vscodeInstallUrl,
  hermesInstallCommand,
  hermesOpenUrl,
  claudeCodeInstallCommand,
} from './AppInstallButtons';
export type { AppInstallButtonsProps, InstallApp } from './AppInstallButtons';
