/**
 * @internal C16: how a call to the Account API, answered for ANOTHER passkey than the one it was made for, has the
 * session store ask whose session this browser has now (accountSession.ts, loaded by the React entry). Its own small
 * module with no import but the base64 helpers, so the root entry stays free of React. With nobody listening (a page
 * that keeps its own sign-in and loads the root entry alone) the answer is still dropped; nothing is asked.
 */
import { base64urlToBytes, bytesToBase64url } from './base64';

/**
 * The response header by which Dexter names the session's own passkey on its answers, whatever their status (C16). A
 * browser reads it only when the API exposes it; absent is an older API, not a mismatch.
 */
export const SESSION_PASSKEY_HEADER = 'x-dexter-session-passkey';
/**
 * C18: the request header every write of connect's carries, naming the passkey the write is made for. A store that knows
 * it compares it with the session's passkey before it does anything, and answers another one `409 not_this_passkey`,
 * nothing done, still naming the session's passkey in SESSION_PASSKEY_HEADER. Not on reads: their answers are compared,
 * and a header of our own there would put a browser's permission request before every read. A PAGE MUST NOT BELIEVE
 * ITSELF PROTECTED ON AN OLDER STORE: it lets the header through and does not look at it, and an answer without
 * SESSION_PASSKEY_HEADER says the store is one; a plain write's dropped answer there stays "not known".
 */
export const FOR_PASSKEY_HEADER = 'x-dexter-for-passkey';

type Asker = (credentialId: string) => Promise<boolean>;
let asker: Asker | null = null;

/** A passkey id by its bytes, whichever base64 form it is written in; null for a value that is no id. */
function byBytes(value: string): string | null {
  const bare = value.trim().replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/_-]+$/.test(bare) || bare.length % 4 === 1) return null;
  try { return bytesToBase64url(base64urlToBytes(bare)); } catch { return null; }
}

/**
 * C17: whether `said` (the store's header, or `GET /me`'s id) names another passkey than `held`. By their BYTES: the same
 * passkey padded, in the other base64 alphabet, or named twice by a proxy ("A, A") is the same passkey, or a person would
 * be shut out of their own Account for good. Two values that differ are another person's. A value that is no id says
 * nothing, as an older store does.
 */
export function namesAnotherPasskey(said: string, held: string): boolean {
  const mine = byBytes(held);
  return mine !== null && said.split(',').map(byBytes).some(id => id !== null && id !== mine);
}

/**
 * C18: the write's header naming `credentialId`, in the browser's own form (base64url without padding, as WebAuthn
 * writes it), once. A held id in another form (padded, the other alphabet) is sent as its bytes in that form. One that
 * is no id at all, or longer than the store takes (1400), is not sent: the store would refuse the write as
 * `invalid_credential_id`, and connect's own answer check still guards what is shown.
 */
export function forPasskeyHeader(credentialId: string): Record<string, string> {
  const canonical = byBytes(credentialId);
  return canonical !== null && canonical.length >= 1 && canonical.length <= 1400 ? { [FOR_PASSKEY_HEADER]: canonical } : {};
}

/**
 * Whether two passkey ids held by the page are the same passkey: the same text, or the same bytes in another base64
 * form. (Unlike the store's word on an answer, two ids the page holds that are no base64 are compared as text.)
 */
export function samePasskey(a: string, b: string): boolean {
  if (a === b) return true;
  const left = byBytes(a);
  return left !== null && left === byBytes(b);
}

/** C17: whether `said` names `held` itself: at least one id in it, and none another's. */
export function namesThisPasskey(said: string, held: string): boolean {
  return byBytes(held) !== null && said.split(',').some(value => byBytes(value) !== null) && !namesAnotherPasskey(said, held);
}

/** The session store listens. One listener. */
export function listenForOtherPasskey(next: Asker | null): void {
  asker = next;
}

/** Ask whose session it is now. True when it is still, or again, this passkey's: a read may then be made once more. */
export async function stillThisPasskey(credentialId: string): Promise<boolean> {
  try { return asker !== null && await asker(credentialId); } catch { return false; }
}
