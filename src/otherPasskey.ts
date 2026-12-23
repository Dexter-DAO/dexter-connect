/**
 * @internal C16: how a call to the Account API, answered for ANOTHER passkey than the one it was made for, has the
 * session store ask whose session this browser has now (accountSession.ts, loaded by the React entry). Its own small
 * module with no imports, so the root entry stays free of React. With nobody listening (a page that keeps its own
 * sign-in and loads the root entry alone) the answer is still dropped; nothing is asked.
 */
type Asker = (credentialId: string) => Promise<boolean>;
let asker: Asker | null = null;

/** The session store listens. One listener. */
export function listenForOtherPasskey(next: Asker | null): void {
  asker = next;
}

/** Ask whose session it is now. True when it is still, or again, this passkey's: a read may then be made once more. */
export async function stillThisPasskey(credentialId: string): Promise<boolean> {
  try { return asker !== null && await asker(credentialId); } catch { return false; }
}
