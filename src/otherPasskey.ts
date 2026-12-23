/**
 * @internal C16: how a call to the Account API, answered for ANOTHER passkey than the one it was made for, has the
 * session store ask whose session this browser has now (accountSession.ts, loaded by the React entry). Its own small
 * module with no import but the base64 helpers, so the root entry stays free of React. With nobody listening (a page
 * that keeps its own sign-in and loads the root entry alone) the answer is still dropped; nothing is asked.
 */
import { base64urlToBytes, bytesToBase64url } from './base64';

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
