/** The name Create suggests, and the one the passkey gets when the field is left empty. */
export const DEFAULT_ACCOUNT_NAME = 'Dexter Account';
/**
 * What a new passkey is called in the phone's or browser's chooser when its owner gives it no name: the Account and the day it
 * was made. An old Dexter Wallet's passkey is called "Dexter", and two of the same name can't be told apart there.
 */
export const defaultPasskeyName = (made = new Date()): string =>
  `${DEFAULT_ACCOUNT_NAME}, ${made.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
