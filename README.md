<p align="center">
  <img src="https://raw.githubusercontent.com/Dexter-DAO/dexter-x402-sdk/main/assets/dexter-wordmark.svg" alt="Dexter" width="360">
</p>

<h1 align="center">@dexterai/connect</h1>

<p align="center">
  <strong>Add passkey sign-in, the Dexter Account, and owner-approved agent connections to a web app.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@dexterai/connect"><img src="https://img.shields.io/npm/v/@dexterai/connect.svg" alt="npm"></a>
  <a href="https://react.dev"><img src="https://img.shields.io/badge/react-%3E=18-brightgreen.svg" alt="React"></a>
  <a href="https://www.w3.org/TR/webauthn-2/"><img src="https://img.shields.io/badge/auth-passkey-00FF88" alt="Passkey"></a>
</p>

Dexter is the first to split the account from the key. A
[Dexter Account](https://dexter.cash) keeps one address, its balance and its
open commitments while passkeys, devices and agents are replaced. Connect signs
the owner in to that Account from a web app and asks for each approval.

The current Account programs run on Solana devnet, and no outside firm has
reviewed them yet. Their test records are public in
[dexter-article-evidence](https://github.com/Dexter-DAO/dexter-article-evidence).

## One Dexter Account

Each person has one Dexter Account, owned by their passkey. A passkey sign-in
returns an Account session; every money step on the Account is one passkey
approval through the shared approval step in this package. Dexter Wallet is now
Dexter Account: the older Wallet and Vault functions are deprecated and listed
under [Deprecated Wallet and Vault functions](#deprecated-wallet-and-vault-functions).

An agent gets no spending authority from sign-in. The owner grants each
connection separately with `grantConnection`.

## Account identity

Enroll or sign in with a passkey:

```ts
import { enrollAccountIdentity, signInAccountIdentity } from '@dexterai/connect';

const enrolled = await enrollAccountIdentity({ name: 'My Dexter passkey' });
// On a later visit, use the passkey picker. The application owns persistence.
const signedIn = await signInAccountIdentity();
```

Both return `profile: 'account-identity-v1'`, `credential` (user handle,
credential ID, compressed P-256 public key, and `prfEnabled`: whether the
passkey's creation reported PRF, `null` when it said nothing; seal only when
it is `true`), and an identity-only `session`: a Bearer session, or with `sessionTransport: 'cookie'` (see Session cookie) a cookie session that carries no token. The session lasts as long as Dexter says (`expiresAt`, unix seconds): connect sets no limit of its own and refuses only an answer whose expiry is not a whole number or has already passed by the page's clock. They do not create a wallet, install a Supabase session, discover a
Principal or authorize money movement. The Account integration must establish
the current Principal/credential binding and obtain the required approvals.

Third-party sites use the origin-bound hosted popup. Inline ceremonies are
restricted to `https://dexter.cash`, with required user verification and a
discoverable P-256 credential. The hosted operation names are `account-signin`
and `account-enroll`. Both return the person's Account session to the exact
origin the person approved in Dexter's window (see Hosted ceremonies). An
uncertain enrollment submission must lead to sign-in
with the new passkey, not automatic creation of another credential.

Dexter's own connection review at `/tabs/setup` uses `enrollAccountAccess`
or `signInAccountAccess` when the original request includes a refusal ticket.
Both pass the request ID and ticket to the passkey challenge and its completion.
The returned `refusalProof` belongs in the current review's memory. The popup
returns only the ordinary identity result to the requesting app.

These exports need the matching API identity profile and hosted page. Source
checks do not establish package publication or production availability.

### Passkey PRF output

A passkey can compute a secret from an input with the WebAuthn `prf`
extension: the same passkey and input always give the same 32 bytes. Dexter
uses that output to seal a person's details in their own browser. Connect
carries the page's inputs to the passkey and hands the output back to the
page. It does not choose inputs, derive keys or seal anything.

Pass `prf: { inputs, onOutput }` to `signInAccountIdentity`,
`enrollAccountIdentity`, an Account approval flow (`openAccount`,
`grantConnection` and the others take it in their config), or
`signAccountChallenge`:

```ts
import { signInAccountIdentity, type DexterPrfOutput } from '@dexterai/connect';

let output: DexterPrfOutput | undefined;
// An unlock the person asked for. `input` is the page's 32 bytes.
const identity = await signInAccountIdentity({
  prf: { inputs: { first: input }, onOutput: (value) => { output = value; } },
});
if (output) {
  const key = await crypto.subtle.importKey('raw', output.first, 'HKDF', false, ['deriveKey']);
  output.wipe();
}
```

- The page is the only source of PRF inputs: `inputs` is `{ first, second? }`, each at least 16 bytes. A malformed request fails with `prf_request_malformed` or `prf_input_malformed` before any request or prompt (`signAccountChallenge` returns `{ status: 'refused', reason: 'invalid_prf_request' }` instead, as it does for its other refusals).
- A PRF input in a server's options is never evaluated. Connect removes `extensions.prf` from the options for sign-in and approvals, without an error, even when it is malformed. At creation the server's `prf: {}` still passes through, because it only switches PRF on for the new passkey, and any input in it is dropped.
- A plain sign-in never asks for PRF. Pass `prf` to `signInAccountIdentity` only for an explicit unlock the person asked for.
- An approval asks for PRF only when the page passes `prf` to that flow, and then in every approval of the flow. Don't pass it to a flow whose approval commits an on-chain operation that must have its own prompt.
- `onOutput` runs once for each passkey prompt that returned output, after the call accepted that prompt's answer: after the server's sign-in or enrollment reply, or after an approval step is confirmed. It does not run when the passkey or browser has no PRF support, or when the call fails.
- The output never leaves the device. Connect takes it out of the passkey's answer before anything serialises it, so it is in no request to Dexter, no result, no storage and no log. `prf.enabled` from passkey creation is still sent, because Dexter's servers record it.
- `DexterPrfOutput` keeps the bytes in private fields. `JSON.stringify` drops it, its string form is the word `DexterPrfOutput`, and `postMessage` or `structuredClone` copy none of its bytes. `output.first` and `output.second` return the bytes. `wipe()` zeroes them, can run more than once, and after it both getters throw `prf_output_wiped`: wipe the holder as soon as the key is derived, in a `finally` so a throw wipes it too.
- Inline only. The output reaches your page only on `https://dexter.cash`, where the ceremony runs in that page. With the hosted popup (`transport: 'popup'`, or any other site), a call with `prf` fails with `prf_requires_first_party` before a window opens, and the popup page strips any output before it answers the opener.

## Dexter Account operations

An Account session opens and uses a Dexter Account through one approval step.
The API prepares one exact operation, the owner approves it with the passkey
the session is bound to, and the API sends the transaction. The page never
talks to a chain.

```ts
import { getAccount, getAccountBalances, openAccount, sendFromAccount } from '@dexterai/connect';

const account = await openAccount({ identity, onStep: view => render(view) });
const balances = await getAccountBalances({ identity });
await sendFromAccount({ identity, send: { mint, amount: '2500000', to } });
```

- `identity` is the result of `enrollAccountIdentity` or `signInAccountIdentity`. Its token is the only credential sent.
- A flow follows the API's `next` step until the API returns none. Don't write the number of approvals into a page.
- `onStep` receives each step with its phase: `preparing`, `ready`, `passkey`, `sending`, `confirmed`. Word the steps you know from `step`; show `summary` for one you don't.
- Pass `confirmStep` to hold each prepared step until the owner taps, and resolve it inside the tap handler. Browsers that want a user gesture for a passkey prompt need this when a flow has more than one approval.
- `getAccountOverview` returns the Account with the chain in use (`network`) and the owning passkey's name and creation time. Show any network other than `mainnet` as a test network, and show the passkey before the first approval.
- `getAccountOverview` also returns `owner`: `{ name, kind }`, where `kind` is `person` or `company` and `name` is `null` until the owner gives one. It returns `null` from an API that doesn't send it. Name the Account by `owner.name`, else the passkey's name. `setOwnerName({ identity, name })` sends `PATCH /api/account/v1/me` with `{ ownerName }` and returns `{ owner }`. A name must be 1 to 80 characters of plain text, or the call fails with `invalid_name` before any request. The API answers `wrong_step` (409) before the Account's opening has started.
- `receiveReady` on the overview is `false` while the Account can't take money yet; show no receive details then. It reads as `true` when the API doesn't send it.
- Amounts are smallest-unit strings. `parseAccountAmount` and `formatAccountAmount` convert with a token's `decimals`.
- A send is the step `approve-send`. The first send of a token is preceded by `prepare-token`, a one-time setup with its own approval. Before either prompt the prepared `details` must match what was asked (the token for setup; the token, amount and recipient for the send), or the call fails with `account_operation_mismatch`.
- Approvals run only at the top level of `https://dexter.cash`, for rpId `dexter.cash`, with user verification.
- A lost reply to `complete` is repeated once with the same operation; the API answers a repeat with the first result. `openAccount` can be called again after any interruption.
- Once an approval has gone out, the step may land even if the reply never comes. Any failure of `complete` is checked against the API's record of the operation. A confirmed step carries on. A step the API records as failed, still prepared or expired throws its error, and only then has nothing been sent. Anything else throws `AccountOperationUnsettledError`, which carries `operationId`. Don't say nothing was sent, and don't offer the same send again. Read the outcome with `getAccountOperation({ identity, operationId })`. `getAccountOverview` returns `unsettled` after a reload or a new sign-in.
- The caller's `signal` stops a flow up to the approval. After that the flow waits for the API's answer, so leaving the page can't turn an unknown outcome into a reported failure.
- `statement` is the kit's own text for what the passkey signs, when the API sends it.
- With lazy opening, sign-up's approvals are checked and held, not sent. Each setup step can be confirmed with `signature: null`, and the Account's status is then `held`: its address takes money at once and it opens on the chain by itself on the first money or the first action. Show a `held` Account exactly like a `ready` one; `openAccount` returns it without prompting. A send is never taken as confirmed without the signature of what it sent.
- The first action on a held Account finishes the opening inside that request, so it can take a minute. Connect sets no timeout of its own on these requests.

### Agent connections

An agent asks through OAuth to pay on the owner's behalf. The owner reviews the request and approves one exact spending permission with their passkey, through the same approval step as setup and send.

```ts
import {
  getConnectionRequest, grantConnection, connectionClientLabel, listConnections, revokeConnection,
  getConnectionApproval, approveConnectionPayment, declineConnectionPayment,
} from '@dexterai/connect';

const review = await getConnectionRequest({ identity, requestId });   // client, starting limits, payee
const label = connectionClientLabel(review.client);                   // "ChatGPT" if verified, else "chatgpt.example"
const terms = { perPayment: '200000000', budget: '2000000000', endsAt: null };  // what the owner chose
const { redirectUrl } = await grantConnection({ identity, request: review, terms, confirmStep, onStep });
window.location.assign(redirectUrl);                                  // only ever on review.client.host

const connections = await listConnections({ identity });
await revokeConnection({ identity, connectionId, confirmStep, onStep });

// An agent went over a limit; its link opens /account/agents/{connectionId}/approve/{approvalId}.
const waiting = await getConnectionApproval({ identity, connectionId, approvalId });
await approveConnectionPayment({ identity, connectionId, approvalId, confirmStep, onStep }); // or budget: a new ceiling
await declineConnectionPayment({ identity, connectionId, approvalId });
```

- The request carries starting limits: per payment, a `budget`, and `endsAt` (`null` for "until stopped"). The owner may change the amounts and the end, with no maximum. Pass the owner's choice as `terms` in smallest units, with `budget` as the ceiling. Left out, the starting figures apply. End dates are rounded down to the whole second, because the chain keeps seconds.
- `budget.kind` says what the chain enforces. `total` is up to `total` in all, and the owner is asked to approve more when it's used. `refilling` is up to `amount` every `periodSeconds`. The kind comes from the API. Word them differently, and never show a period for a total. `remaining` is the chain's read, and it's `null` on a request. `budgetCeiling(budget)` gives the ceiling either way.
- When a grant's `complete` answers `sending`, connect follows `/operations/:id` for up to 90 seconds until it confirms with the redirect. Past that the step is unsettled. A send's `sending` stays unsettled at once.
- `grantConnection` checks that the prepared grant has exactly the owner's limits, in the request's token, before any passkey prompt. It refuses any step but `grant-permission`, and any redirect to a host other than `client.host` (`connection_redirect_refused`). Limits that make no sense, such as zero, a per-payment limit above the budget, or an end in the past, are refused before any request (`invalid_connection_limits`).
- `client` is `{ host, verified, name, kind }`. `name` is set only when Dexter has verified the host, and an unverified app's claimed name is dropped. Use `connectionClientLabel` to name the app.
- A request started from a typed code (`door: 'code'`, on the review and as `client.door`) has no host: its `client` is `{ door: 'code', host: null, verified: false, name, userCode, registered }`, where `name` is the registered program's name or `null` (`connectionClientLabel` then says "an unrecognized app") and `userCode` is the code typed. `grantConnection` returns its `redirectUrl` as the site's closing screen (`https://dexter.cash/account/connect/done?result=connected`) or `null`; any other address is `connection_redirect_refused`. `denyConnectionRequest({ identity, requestId })` says no and returns the closing screen with `result=denied`.
- `client.registered`, when the API sends it, is the app's OAuth registration as Dexter recorded it: `{ clientId, clientKind, redirectUri, registeredClientName }`. `clientKind` is `cimd`, `dcr` or `static`; `redirectUri` is the full registered callback, or `null` for a request started from a printed code. It comes on the request, the connections list and each connection. Connect checks only its types and lengths, and drops a malformed one rather than failing the read. It never changes `verified`, `name` or `kind`, and `registeredClientName` is the app's own claim, so don't show it as a verified name.
- A connection is `pending` (an approval that didn't finish; stop it to abandon it), `active`, `stopped` or `revoked`.
- `revokeConnection`: Dexter's servers stop signing for the connection when the stop is prepared (`connection.state` is `stopped` in the step view). The passkey approval then revokes the permission on chain, and the result's state is `revoked`.
- Over a limit: an approval is `payment` (this payment is over the per-payment limit) or `budget` (it would go past the budget, and `newBudget` is the API's proposed ceiling). One passkey approves it (`approve-payment` or `raise-budget`). A raise is checked against the owner's `budget` before the prompt.
- A lost reply leaves the step unsettled with `flow: 'connection'`, the same as a send.
- A connection's `stoppedReason` says why it stopped: `owner` (the owner stopped it, alone or with Stop all) or `refresh_replayed` (Dexter stopped it because the agent's sign-in was used twice, a sign it may have been copied). It's `null` while the connection runs, or when the API doesn't say.

#### Stop all agents

```ts
import { stopAllConnections } from '@dexterai/connect';

const { stopped, revoked, stoppedKinds, notStopped, signatures } = await stopAllConnections({ identity, confirmStep, onStep });
```

- The first prepare stops every connection on Dexter's servers before the owner is asked anything. Each passkey approval then revokes a batch of their permissions on chain (up to 4 per approval today), and connect prepares again while the API's `next` is set. `stepsRemaining` counts the approvals, this one included.
- The step is `revoke-permissions`, and its view carries `stopAll`: `{ connections: [{ connectionId, client }], permissions, stopped }`, the apps this approval revokes. `permissions` lists every permission the approval revokes as `{ kind, id, client }`, where `kind` is `connection`, `repayment` (a repayment grant) or `tab` (a Tab's permission, `id` its address). Any other step is refused before a prompt (`account_operation_mismatch`), and so is a step naming a permission kind connect doesn't know.
- When the API sends Stop all as one list (connections, repayment grants and Tab permissions together, around 56 at most), the same call takes it as one step and one prompt. Name what is revoked from `permissions`.
- When nothing is left to revoke on chain (every permission already revoked, or never granted), the call finishes with no prompt.
- The result's `stopped` is how many connections this call stopped on Dexter's servers. `revoked` lists every permission revoked on chain as `{ kind, id }` (`connection`, `repayment` or `tab`).
- `stoppedKinds` lists the kinds of thing the store says it stopped, such as `['apps']`. `notStopped` says what it did not stop: `{ openTabs }`, how many open Tabs this call left running. `openTabs` is a count from Dexter's own records and names no Tab. Both come from the flow's final answer: the prepare that says nothing is left, or the last approval's answer. Each is `null` when that answer does not carry it or carries anything odd, and an odd value never refuses the call, because the stop has already happened on Dexter's servers. A store from before these fields gives `null` for both.
- While `notStopped.openTabs` is above 0, a page never says that everything is stopped or that there is nothing left to stop. It names those Tabs from `listTabs`.
- One run takes at most eight approvals, like every flow. Past that it throws `account_flow_too_long`; the connections are already stopped, and calling again revokes the rest.

### Tabs

```ts
import { listTabs, closeTab } from '@dexterai/connect';

const tabs = await listTabs({ identity });       // open, closing and recently ended
await closeTab({ identity, tabId, confirmStep, onStep });
```

- A Tab is `open`, `closing` or `ended`. A close takes effect at `close.closeAt`: until then the seller can still bill work already done. The unused part stays held until the seller's end has run (`standing`). Show `closing` with that time, or with `billingEndsAt` for a Tab closing by a revoke or a stop.
- `cause` says why billing on the Tab is ending or has ended: `close` (the owner asked to close it), `revoke` (the permission it opened under was revoked), `stop` (a stop was recorded), `expired` (it ended after its end date) or `limit-used` (its limit was used, so nothing was freed). It is `null` for an open Tab, and for an ended Tab with none of these on record. A closing Tab's cause is always `close`, `revoke`, `stop` or `expired`, and a closing Tab always has `billingEndsAt`, whatever its cause: show that time. A closing Tab reads `expired` in the second where its permission and the Tab end together; like a revoke or a stop, it needs no `close` object. `limit-used` on a closing Tab is still refused. An ended Tab revoked with no recorded time reads `revoke` with `billingEndsAt` `null`.
- `close` is the owner's own close request: when it was asked for, when it takes effect and what had been billed then. It is `null` for a Tab closing by a revoke or a stop that the owner did not ask to close, and it can be set beside `revoke` or `stop` when the owner asked first. Read `state` to learn whether a Tab is closing, never `close`. Cause `close` always comes with the `close` object; a list that says otherwise is refused. `close.requestedAt` is the moment the owner asked while the Tab stands; it is `null` once the Tab's money is released, because the chain then keeps no record of it, and when the list does not say. Print that time only when it is there. On a released Tab `close.closeAt` is when billing closed.
- A list from a store that sends no `cause` is read as before: a closing Tab needs its `close` object, and `cause` then reads `close` for a closing Tab and `null` otherwise.
- `canClose` is the API's answer to whether the program would accept the owner's close request now. For a Tab that carries `cause` it can be true for a Tab closing by a revoke or a stop, or ended with its money still held, because the owner's close frees that money before the Tab's end date. On a list that sends no `cause`, it is true only for an open Tab.
- `endable` is `true` when the Tab can be ended now, by anyone, which is what frees its held money, and `false` when it cannot. It is `null` when the list does not carry it or carries anything else, and then a page says the more careful sentence. It never refuses the list.
- `endableAt` is the first moment anyone may end the Tab, as an ISO time. It is `null` when the list does not carry it or carries anything but a time, and it never refuses the list.
- `settled` is `true` for an ended Tab the API reports as owing nothing. It does not say the Tab's hold is released: `standing` does. It's always `false` for a Tab that hasn't ended.
- `closeTab` refuses to prompt for anything but `close-tab` on this `tabId`. The step view's `tab` carries what was used, what returns, and `closeAt`: until when the store can still bill, as the step states it (connect never works it out, and refuses a close step without it). A `sending` answer is followed on `/operations/:id`, as for connections.
- The seller carries `slug`, its Indexter provider slug, or `null`. Tabs and close details carry `tail` once the API sends it.
- Each Tab carries seven standing fields: `standing` (`open`, `in-effect`, `released` or `gone`), `canStillBill` (what the store may still bill until `billingEndsAt`), `billingEndsAt`, `held` (what is still set aside), `released` (the cap less what was billed, for `released` and `gone` only), `releasedSignature` (the store's end transaction) and `tabClosedAt` (when the Tab left the chain). They are read together: a list that does not carry them, or carries any one of them not as the API describes it, gives `null` for all seven, and the Tab still reads. A page says released only when standing is released or gone. When the list carries `cause`, `billingEndsAt` is read on its own and the other six are read together: a bad one among the six blanks the six and keeps `billingEndsAt`. A `billingEndsAt` that is not a time refuses the list for a closing Tab and reads `null` for an open or ended one.

#### Opening a Tab

```ts
import { quoteTab, openTab } from '@dexterai/connect';
import { programs as sdk } from '@dexterai/account';                // the SDK build the page ships
import { deviceKeyFor as deviceKey } from '@dexterai/account/device-key';   // the SDK's device key function, as is

const programs = [sdk.claimsCore.CLAIMS_CORE_PROGRAM_ADDRESS, sdk.principalRegistry.PRINCIPAL_REGISTRY_PROGRAM_ADDRESS];
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;   // the reader's, for the times in the lines
const quote = await quoteTab({ identity, deviceKey, open: { offer, cap: { mint, amount }, expiresAt, timeZone } });
if (quote.status === 'quoted') {
  // Make the identity grant against quote.terms.tab and quote.terms.termsDigest, if the store asks for one.
  const opened = await openTab({ identity, deviceKey, quoteId: quote.quoteId, identityGrantId, programs, confirmStep, onStep, onPrompt });
  if (opened.status === 'raced') { /* another approval on the Account finished first: quote again, approve once more */ }
}
```

- `quoteTab` fixes the terms for ten minutes before anything is signed. `expiresAt` comes from the store's offer (inside its shortest and longest life); the permission ends at the same instant.
- `open` takes `offer`, `cap` and `expiresAt`, and optionally `offerVersion`, `seller`, `termsDigest` and `timeZone`; any other field is refused (`invalid_tab_open`). `timeZone` is the reader's IANA time zone name (`America/New_York`), so the times in the approval's lines read the same on the server's copy as in the browser; absent means UTC. It is a display claim only and changes no instruction. connect refuses a name this browser's `Intl` does not know, or one over 64 characters, before anything is sent. It goes, exactly as given, on both the quote and the opening, which send the same request.
- The quote's answer carries `terms` (checked against what was asked), `opener` (this device's opener public key) and whatever the API adds for the first screen, untouched.
- This device's key is the SDK's, not connect's: the page passes the SDK's device key function as `deviceKey` (`{ address, sign(message) }` per Account, a non-exportable Ed25519 key kept across sessions, so a device registers once). connect calls it, made at the first quote, and only its public key reaches the API. Without the function, `quoteTab` and `openTab` refuse with `device_key_function_missing` before any request; the function's own refusals come through as `opener_key_unsupported` (this browser can't hold the key) and `opener_key_unavailable` (storage blocked). A page that never opens a Tab never passes it.
- `openTab` runs the steps the API sends through the shared approval step. A passkey owner's opening (the SDK's issuer form) is ONE prompt over one list, in order: register this device (a new device), the own-money setup (a first Tab: custody, facility, line), the Tab's budget, its permission, and the opening itself. After the passkey approves it, this device's key co-signs that same transaction, with no second prompt (step `open-tab-cosign`, kind `opener-cosigns`). Under a permission that already stands (the SDK's permission form), this device's key signs the opening alone, with no prompt (step `open-tab-opening`, kind `opener-signs`). Every Tab prompt is named `open-tab`: match it by `operationId` (on the step view and in `onPrompt`). `confirmStep` may resolve with that id; a confirm naming another operation is refused before the passkey is asked.
- Before a prompt is shown, each member is checked against the quote: the device registered is this device's key, the setup carries the SDK's never-binds mark, the budget is the Tab's token and cap, the permission is in this token for this store, this cap, this end, this Tab, ceilings at or above the Tab's grace and tail, only this Tab's order (`onlyOrder`, a number) and this device as its opener, and the opening's every signed term (`opens`) is the quote's, for this device's key, last in the list. A step's `cluster` and `token` must be the terms'. A member connect cannot name refuses the whole prompt, and so do 'prerequisites', 'order-terms' and the closing steps, which are never members. Members keep their order, their approval group, the SDK's purchase and setup marks and every fact field; a prompt holding the opening has kind `open-tab`. `memberCount` and `lineCount` come with them: members sharing a purchase mark are one line, so are the setup's, at most nine lines (a first Tab on a new device is seven members, three lines).
- The co-signature is given only for the list the passkey just approved in this call and the API holds unsent: the transaction's steps must be that prompt's members in order, ending with the opening, under the passkey's approval, co-signed by this device's key, the fee payer first.
- The words of an approval are the SDK's. connect writes no sentence for an approval and checks none. Every prompt (a Tab's and every other flow's) carries, untouched, what the API sends beside it: `passkeyOperation`, the SDK's prepared approval in the SDK's own JSON, for the page's SDK to verify and word (`accountPasskeyStatement`); connect checks only that its one authorization's challenge is the one the passkey signs, and refuses the prompt otherwise (`account_challenge_refused`). And `lines`, the SDK's lines as the API computed them. Both are on the step view and in `onPrompt`, `null` when the API sends none. `summary`, `statement` and a member's `apiLine` are the API's own text, carried as data only: none of them is inside what the passkey signs (the challenge covers the instructions, not their description), and none is a line to show.
- Before this device's key signs anything, the message is checked: a version 1 Solana message as the SDK compiles it (up to 4,096 bytes, no lookup tables) or a legacy one, never v0; the stated fee payer first; this device a required signer and not the first account; only the stated programs, each one of the page's SDK build (`programs`: pass its ClaimsCore and PrincipalRegistry), compute budget, or the secp256r1 check that carries the passkey's proof; and the Tab's address present. The full check of the opening instruction itself comes when the SDK loads in the page; until then a wrong message is limited by what the passkey approved and the permission's bounds on chain (this device, this store, the cap, the end, this order).
- Results, nothing signed: `recorded` (the Tab exists), `unavailable` with the SDK's `missing` names, `principal-not-active`, `quote-stale` and `quote-expired` (quote again), `grant-terms-mismatch`. `raced` (the SDK's `{ status: 'raced', reason: 'permission-number-taken', tab }`): another approval on the Account took the permission's number first and nothing landed; quote again and approve once more. `sdk-refused` (`{ code, target }`, from the quote or the opening): the SDK refused by name, its own code passed on, such as `PASSKEY_NO_STATEMENT_LINE` with the `target` that has no approved line, `TAB_LIST_TOO_LARGE` or `TAB_LIST_UNDER_FLOOR`; the page words it. A step the API reports failed throws `account_operation_failed`.
- What connect assumes about the API's wire where the contract does not yet say it (W1 to W12) is listed at the top of `src/tabOpenWire.ts` and `src/approvalLines.ts`, the two files that read it.
- A Tab opening never asks the passkey for PRF output (`prf_not_allowed`).

#### Identity grants

`createGrant({ identity, request, offer })` sends the request fields of one scope (contract section 1; `offer` beside a tab grant) and returns the API's binding with the approval's options. The page checks the binding with the SDK, computes the challenge, seals the envelope and makes the grant's one-time 32-byte secret; `approveGrant({ identity, grant, challenge, envelope, secret })` puts that challenge to the owner's passkey (refusing an API challenge that differs) and posts the four assertion fields, the envelope and the secret. connect zeroes its copy of the secret after the call and never puts it in an error. `revokeGrant` needs no prompt; `listGrants` reads a case's or a Tab's grants. Refusals come back as results: `principal-not-active`, `generation-stale` (approve a new grant), `recipient-term-missing`, `terms-mismatch`, `already`.

### Activity

```ts
import { listActivity } from '@dexterai/connect';

let page = await listActivity({ identity, limit: 50 });   // newest first
while (page.next) page = await listActivity({ identity, cursor: page.next });
```

- Each item has `id`, `at`, `kind`, `direction` (`in` or `out`), `amount` (a full amount with `name` and `verified`), `counterparty` (`{ host, name, address }`, any of them `null`), `connectionId`, `signature` and `status`.
- `kind` is `receive`, `send`, `trade`, `tab_payment`, `agent_payment`, `carry`, `withdraw` or `swap_fee`. A kind this version doesn't know reads as `other`, and the item is kept. A trade's amount is what went in to the swap.
- `status` is `settled` (read from the chain), `pending` (an agent's payment sent but not proven yet) or `failed` (one that can't land).
- `connectionId` narrows the list to one agent connection. `limit` is 1 to 100; the API's default is 50.
- A page can be shorter than `limit`, even empty, while `next` is still set. The API walked chain transactions that recorded nothing for this Account. Keep paging until `next` is `null`. Pass `next` back unchanged as `cursor`.

### Balances in dollars

`getAccountBalances` keeps `wallet`, `sol`, `tokens`, `slot` and `commitment`. When the API prices balances it also returns `holdings` (each `{ amount, priceUsd, valueUsd }`, SOL included as mint `SOL`, priced ones first by value), `totalUsd` (`null` when any holding has no price) and `pricedTotalUsd`. Dollar figures are decimal strings. The three fields are absent from an API that doesn't price yet, so check for `holdings` before using them.

`getPortfolioHistory({ identity, range })` reads `GET /api/account/v1/portfolio/history` for `1D`, `1W`, `1M`, `3M`, `1Y` or `MAX`. It returns evenly spaced `points` (`{ at, valueUsd, pricedValueUsd, holdings }`), `status` (`complete`, or `partial` when the chain history was cut short), `coverage` and `performance`. A point's `valueUsd` is `null` when a holding lacked a price; `pricedValueUsd` is always set. `performance.status` stays `unavailable` until the API tells deposits and withdrawals apart from gains.

### Signing out

`signOutAccountIdentity({ identity })` ends this session on Dexter's servers (`DELETE /api/connect/account-identity/session`); with `everywhere: true` it ends every session of the same passkey (`?scope=all`). The API answers 204, also for a session that was already signed out. A session the API no longer accepts counts as signed out, except with `everywhere`, which needs a live session. Then forget the stored session. A cookie session (see Session cookie) is ended the same way, with the cookie, and Dexter's answer clears the cookie.

### Token names

Every amount, balance and send detail carries the token's `name` (from its on-chain metadata) and `verified` (Jupiter's verified list or Dexter's listed tokens). Missing fields read as unverified. `tokenLabel(token)` gives the words: a verified token by its name, and the page adds a tick. Otherwise it gives the name, or "an unnamed token", and the page marks it "· unverified" in calm text, not a warning. The mint never goes in the sentence; show it behind a tap.

## Deprecated Wallet and Vault functions

These still call the old Vault or Wallet routes. They stay exported only until
dexter-fe's pages move to the Dexter Account, and will then be removed. Each is
marked `@deprecated` in its type declaration.

- `enableAgentSpend`, `revokeAgentSpend`: use `grantConnection` and `revokeConnection`.
- `beginAgentAuthority`, `stageAgentAuthority`, `beginBoundedX402Authority`, `stageBoundedX402Authority`: use `grantConnection`.
- `recoverMissingVaultForAccount`, `runHostedMissingVaultRecoveryProof`: a Dexter Account has no Vault row to repair; use `signInAccountIdentity` and `openAccount`.
- `recoverWallet`, `passkeyLogin`, `createWalletAccountBindingClient`: use `signInAccountIdentity`.
- `createPasskeySigner`, `createAnonServerPolicy`: Account operations approve with the passkey inside `openAccount`, `sendFromAccount` and `grantConnection`.
- `fetchWithWalletIdentity`: use the Account operations, which carry the Account session.

`createWallet` already refuses with `dexter_wallet_closed`.

## What changes in 0.49.0

For an API and a page on the Account SDK that has `loadPasskeyApproval`. The page, the API and the store take it together.

- **`serverCopy`** on every step view, and on `openTab`'s prompt: the SDK's `approvalServerCopy(passkeyOperation, { rpc, timeZone, deviceClaims })`, exactly as the API sends it. Hand it to the SDK's `loadPasskeyApproval` as `serverStatement`. connect reads nothing in it.
- **`timeZone`**, an option of every Account operation: the reader's IANA time zone, sent with each prepare when the page gives one. Without it the API's copy and the page's own reading can name a time in two zones, and the SDK refuses the approval.
- **`openAccount({ deviceKey })`**: the approval that opens the Account also lets this device open Tabs, which a person's first Tab needs. Pass the SDK's `deviceKeyFor`, as for `openTab`; hand the step's `deviceClaims` to the SDK's loader. A browser that can't keep a key opens the Account without the device.
- **`openTab` and `quoteTab`** answer `connect-device-first` when a first Tab comes from a device the Account has not connected.
- **`permission`** on each connection and each Tab: the on-chain permission a stop revokes. Hand it to the SDK's loader as `asked`, so that the bytes the passkey signs are held to what the person tapped. `null` when the API doesn't say.
- **`stopAllConnections`** answers `unread` (Tabs whose state could not be read: show each as not closed) and `leftOut` (permissions named and not revoked, and why; for `owner-changed`, offer the person's own close of its Tabs). `promised` lists the orders at a fixed price a seller has accepted, which no stop ends: name each. Each is `null` when the API doesn't say, which is not the same as none.
  Once a step carries `passkeyOperation`, nothing else the API lists beside a stop refuses it: an entry in a form this version can't read leaves its list `null`. Each entry of `stopAll.permissions` carries `permission`, its on-chain address: read it back before you say that anything is stopped.
- **An agent's permission names stores.** A request's review and each connection carry `stores`, each as a Tab's `seller`. `grantConnection({ stores })` sends the owner's choice among them (all, when left out), and refuses a prompt that names others. A person whose Account is not open is answered `account_not_open`: call `openAccount`, then `grantConnection` again.
- **`agent`** on each connection: the agent's own record, which `revokeConnection` ends; each of its steps carries `agent`, `permission` and `closes` (the Tabs it closes with the agent, none as a rule) for the SDK's loader. `null` on a connection of the older kind, whose stop revokes its `permission`.
- **`listActivity`** answers `notRead` beside `items`: transactions of the Account that recorded something the API can't read yet, each with its time and its signature. Say each one; money may have moved in it. Empty as a rule, and from an API that doesn't send the list.

## What changes in 0.48.1

- **A refused read is asked again before it is called unreadable**: up to three times in about ten seconds, for the
  holdings and `readWalletWithdrawable`. Until then the screen keeps its loading state.
- **What Dexter knows of a Wallet is asked once** (`readWalletAccounts(userHandle)`), and kept while the reads are tried again. While Dexter serves no Wallet at all the answer is `held`; that one costs nothing and may be asked again.

## What changes in 0.48.0

- **"Withdraw assets" follows the Wallet, not a setting.** Give `returningWallet={{ onWithdraw }}` whenever your page has a way to
  withdraw. The screen offers it only when Dexter answers for Wallets and this one's owner has their passkey on it, read from
  the chain; otherwise it says that withdrawals are not yet available. An answer that fails is said as such, never as "not yet".
- **The Wallet is found by its passkey.** The `409`'s `details` also carry the passkey's `userHandle`, so the screen can show the
  Wallet's holdings where neither the refusal nor this browser names its address.
- `onWithdraw` may return a promise: the buttons wait for it, and a failure is said on the screen.
- `readWalletWithdrawable(swigAddress)`: the same check for a page of your own. The API checks the passkey again at every Send.

## What changes in 0.47.0

- **A passkey that can't sign in to a Dexter Account gets an answer, the same one everywhere.** `DexterRefusedPasskey`
  recognizes an old Dexter Wallet's passkey (the API's `409 account_identity_wallet_passkey`), shows what that Wallet holds,
  read from Solana when the screen opens, and leads to creating a Dexter Account; a passkey Dexter doesn't know
  (`404 credential_unknown`) is said plainly. `DexterAccountControl` and `DexterAccountEntry` show it by themselves. A page
  with its own sign-in button calls `refusedPasskey(error)` and renders it, or shows `refusedPasskeyMessage(error)` where
  there is room for one line only.
- **`returningWallet={{ onWithdraw }}`** on both says what is open to that person. With it the screen leads with "Withdraw
  assets"; without it no such button is drawn, and the screen says that withdrawals are not yet available.
- The `ConnectError` of that `409` carries `details`: `wallet` (`{ address }` when Dexter names it, else `null`) and the
  refused passkey's `credentialId`.
- **Sign out ends the session on Dexter's servers in the Wallet-mode `DexterAccountControl` too**, when the host passes
  `credentialAccess.identity`. Without it, Sign out only forgets the session in this browser, as before.
- `NOT_A_DEXTER_ACCOUNT_CODES` is unchanged. `DexterAccountEntry`'s line for these codes is gone.

## What changes in 0.46.0

An app that sets nothing new changes nothing.

- `listTabs` reads a closing Tab whose permission has run out (`cause` `expired`, with no `close` object). 0.45.0 refused the whole list then. Each Tab also carries `endableAt` (see Tabs).
- `stopAllConnections` returns two new fields, `stoppedKinds` and `notStopped` (see Stop all agents). Both are `null` from a store that does not send them.

## What changes in 0.45.0

**A page must not believe itself protected on an older store.** Every write of connect's now names the passkey it is made
for (the request header `x-dexter-for-passkey`), and a store that knows it refuses another person's write before it does
anything. Today's live store already lets the header through and does not look at it, so no write fails against it and
no order is needed between the page and the store. An answer without `x-dexter-session-passkey` is an older store's: there a
write is judged under whoever the cookie is, and a dropped answer stays "not known".

- **Every write says whom it is for.** Every request to the Account API that is not a GET, and the session's sign-out (both
  scopes), carries `x-dexter-for-passkey`, by cookie and by token, once, in the browser's own form (base64url without
  padding). An app changes nothing.
- **The store's own refusal means nothing was done.** When Dexter answers `409 not_this_passkey` from another person's
  session, the error carries no `details`: nothing was done under this sign-in; the browser is now signed in as someone
  else. The tab follows. That holds too when the browser is this person's again by the time connect asks: the refused
  request did nothing. ANY OTHER answer given to another person's session leaves a write not known
  (`details.written === 'unknown'`), as before. A refusal speaks only for the request it answers: after an earlier lost
  answer, read the state as this person before saying the earlier press did not happen.
- **Sign out on a tab whose person is gone** is done for them: it resolves, nobody else is signed out, and the tab follows
  to whoever is signed in now; `onSessionForgotten` says the passkey before was `'replaced'`. **Sign out everywhere** could
  not be done for them: it throws `not_this_passkey`, and the tab follows.
- **A flow** refused this way at its `prepare` ends with `not_this_passkey` before any prompt. An approval already
  prompted whose `complete` is refused this way the first time it is sent is a definite failure: nothing was sent. When the
  first answer was lost and only the repeat is refused, the first may have gone through: that ends as
  `AccountOperationUnsettledError`, as any lost reply does.
- **New exports**, for a page that calls Dexter itself (its own grants or identity client), so no page copies the
  comparison: `ensureAnswerIsForSignIn(response, signIn, { write })` compares Dexter's answer with the sign-in it was
  asked for, has connect ask whose session it is, and throws `not_this_passkey` (with `written: 'unknown'` for a write
  that is not the store's own refusal); `writeHeadersForSignIn(signIn)` gives the header a write carries. Type:
  `DexterSignInPasskey`.

## What changes in 0.44.1

An app changes nothing. With the session cookie a browser can change person while a tab still shows the one before. Dexter
names the session's own passkey on its answers (`passkey.credentialId` in `GET /me`, and the response header
`x-dexter-session-passkey` on every Account answer). An answer given to another passkey than the one the call was made for
is dropped whole, so one person's Account, balance or Tabs are never handed over as another's: the call throws
`not_this_passkey`, and the session store asks whose session it is, so the tab follows. A read is made once more when the
session is still this passkey's; a write is never repeated. An older Dexter API names nobody, and its answers are taken as
before. The two ids are compared by their bytes, so the same passkey in another base64 form is the same passkey.
A value that is not base64 of whole bytes is no id (since 0.45.0, also one whose last character carries stray bits, so
"cred-A" and "cred-B" are never taken for one passkey); two such values the page itself holds are compared as text, and
the store's word on an answer that is no id says nothing. Test ids like "cred-1" meet this rule.

What an app does with `not_this_passkey`:

- **From a read, a rename or a quote:** nothing was changed. The tab follows by itself; draw nothing of the person before.
- **From a call that changes something by itself** (`denyConnectionRequest`, `declineConnectionPayment`, `createGrant`,
  `approveGrant`, `revokeGrant`), the error carries `details.written === 'unknown'`: the answer was dropped, so whether it
  went through is not known. **Never offer the same press again at once.** Read the state again first and show that.
  Since 0.45.0, when it carries no `details` it is the store's own refusal: nothing was done under this sign-in; the
  browser is now signed in as someone else.
- **Inside a flow** (opening, sending, a Tab, an agent's permission) an approval already sent ends as
  `AccountOperationUnsettledError`, as any lost reply does: check the operation, never approve again blindly.

## What changes in 0.44.0

A minor version, not a patch: an app sees two new answers, a new setting and a new prop.

- **The new answers.** `AccountNameSave`, the answer of `saveAccountName`, has two more members, and code that switches over every answer needs a case for each. `'not-yet'` is for `wrong_step`, which 0.43.0 answered as `'refused'`: say "not there yet", not an error. `'not-this-passkey'` means this browser is signed in with another passkey now and nothing was written: close the field and forget what was typed.
- **The new setting.** `configureDexterConnect({ onSessionForgotten })` is told `{ credentialId, reason: 'ended' | 'replaced' }` when a session connect knew ends. It asks nothing unless you pass it; if you remove a person's things there, remove only what belongs to that `credentialId`.
- **The new prop.** The account control's `onBeforeSignOut` is told `{ credentialId, reason: 'pressed' | 'ended' }` and awaited, for at most 3 seconds, before the control ends a session. It asks nothing unless you pass it; act on `'pressed'` for what only a person's own sign-out should remove.
- The name typed at Create now reaches the Account by itself (see The Account's name), and `useDexterAccountNameStatus` says when it has not yet.

## What changes in 0.43.0

The session cookie (`sessionTransport: 'cookie'`, see Session cookie) is new and off by default. For a page that does not set it, 0.43.0 behaves as 0.42.0 except in these ways:

- The 30-day ceiling on a token session's life is gone. connect takes the expiry Dexter states.
- The request's refusal proof is read by shape only, with no ceiling on its life; Dexter checks its expiry when it is used.
- A sign-in or creation answer whose expiry is not ahead of the page's clock is refused with `account_identity_result_malformed`. 0.42.0 accepted it and dropped it at once.
- A restore from a stored token that gets no definite answer (no answer, a server error, or an answer connect cannot read; 0.42.0 showed signed out in all three, and forgot the token when the answer parsed but was not a session) no longer shows signed out. The token is kept, the store stays in its checking state and asks again after 1, 2, 5 and 15 seconds and then every 30, and after the fourth miss it sets `unreachable`, where the account control and the entry say `Can’t reach Dexter right now. Still trying.` Only a 401 signs the tab out.
- The session store's state has one added field, `unreachable`, true only in that case.
- In the account control's signed-out panel, a host that hides Sign in or Create (a `navigation` entry set to `false`) now gets the other button across the whole row, not in its left half.
- `configureDexterConnect` accepts `sessionTransport`, and its refusal of an unknown setting names both settings.
- With `sessionTransport: 'cookie'`, a token an earlier page saved in this tab is deleted when connect's session store starts, and it is never read or sent; the person signs in once with the cookie. With the setting no token is written either: a Bearer session the page accepts is held in memory only. A page without the setting saves and restores its token as described above.
- `enrollAccountIdentity` through the hosted window passes the hosted page's `opener_not_listed` through (see Hosted ceremonies). 0.42.0 reported it as `account_identity_request_uncertain`. `signInAccountIdentity` already passed it through.
- `listTabs` reads two new fields on each Tab, `cause` and `endable` (see Tabs), and reads a Tab closing by a revoke or a stop, with no `close` object, which 0.42.0 refused as a malformed list. A list that sends no `cause` is read as in 0.42.0, with `cause` and `endable` added.

The requests themselves, `credentials: 'omit'`, the expiry timer, sign-out and the control's and the portfolio's keys are as in 0.42.0.

## Install

```bash
npm install @dexterai/connect @dexterai/vault react
```

npm has 0.40.1. The code here is 0.46.0, which is not on npm yet: the sections on 0.43.0 to 0.46.0, the Dexter Account
pieces and Account mode describe it, not the published package.

`@solana/web3.js` is optional and supports signing paths.
`@worldcoin/idkit` is optional and supports the World ID entry point.

## Entry points

| Import | Purpose |
|---|---|
| `@dexterai/connect` | Passkey ceremonies, hosted signing, lifecycle operations, and agent authority |
| `@dexterai/connect/react` | The canonical React control, hooks, and Dexter UI primitives |
| `@dexterai/connect/server` | Local verification of Dexter account sessions |
| `@dexterai/connect/worldid` | Optional World ID proof-of-personhood control |

## Storage namespace

A page served by a separate site process on the live site's own origin shares that origin's storage. Name connect's stores apart before anything reads one:

```ts
import { configureDexterConnect } from '@dexterai/connect';   // also from '@dexterai/connect/react'

configureDexterConnect({ storageNamespace: 'purchase-run' });
```

- `storageNamespace` is 1 to 32 characters of a-z, 0-9 and "-", starting and ending with a letter or digit; anything else is refused (`invalid_storage_namespace`). It is one setting for the whole page, the React pieces and the plain functions alike.
- Set, every store connect writes is named `dexter-ns:<namespace>:<usual name>`, and every read looks only there: the Account sign-in's session token (sessionStorage `dexter.account.credential-session.v1`) and its passkey id beside it (`dexter.account.credential-session-passkey.v1`), the active Wallet and the Wallet roster (localStorage `dexter:passkey:userHandle`, `dexter:passkey:wallets`), each Wallet's proof session (`dexter:wallet-identity-proof-session:<handle>`) and a Wallet creation to retry (`dexter:pending-wallet-creation:v1`). With the session cookie, the other tabs' channel (`BroadcastChannel` `dexter.account.session-changed.v1`) is named the same way. Nothing is migrated or copied across. Unset, every name is as it always was.
- Set it before connect reads or writes any store; once one has been used, a different value is refused (`storage_namespace_fixed`).
- connect sets no cookie (with `sessionTransport: 'cookie'`, Dexter's API sets one that the page cannot read), uses no Cache Storage and opens no IndexedDB. This device's opener key is kept by the SDK's device key function the page passes to `quoteTab` and `openTab` (database `dexter-connect-opener-keys`): name that store through the SDK.
- It is not an API base: connect stays pinned to `https://api.dexter.cash`.

## Session cookie

`configureDexterConnect` has a second setting, for dexter.cash's own pages:

```ts
configureDexterConnect({ sessionTransport: 'cookie' });
```

With it, Sign in and Create ask Dexter to keep the Account session in a cookie that the page's script cannot read (`HttpOnly`). The token is then never in the page, and every tab of the browser is signed in. Any script on the same origin can still use the session from the visitor's browser while it lasts, though it cannot take it. The session outlives the tabs, until it expires or the person signs out. Dexter's API has to set the cookie. When an answer carries a token anyway, connect drops it and keeps nothing (below); with no cookie behind it, the session ends at the next 401.

- `sessionTransport` is `'token'` (the default; see What changes in 0.43.0) or `'cookie'`; anything else is refused (`invalid_session_transport`). Set it before connect reads or writes any store or calls Dexter. After that a different value is refused (`session_transport_fixed`), and a later call that leaves it out counts as `'token'`.
- With a cookie session connect stores nothing. Account calls and sign-out go with the cookie (`credentials: 'include'`) and no `Authorization` header, and every call that is not a `GET` carries `Content-Type: application/json`.
- `identity.session` is then `{ transport: 'cookie', expiresAt, expiresIn }`, with no token. A Bearer session has no `transport`.
- At load, `useDexterAccountSession` asks `GET /api/connect/account-identity/session` with the cookie. A tab that signs in or out posts `{ v: 1, ns }` on the `BroadcastChannel` named `dexter.account.session-changed.v1` (under the namespace when one is set), and the browser's other tabs ask Dexter again. A tab that becomes visible asks again too, at most once every 30 seconds.
- The hosted ceremony answers another site, so it always asks for a token.
- A token in Dexter's answer is never kept. A sign-in, creation or session answer that carries one has it dropped before anything holds it: not in the session, not in memory, not in `sessionStorage`. The page's console shows one warning naming the route, never the token: `@dexterai/connect: /api/connect/account-identity/login answered with a session token while sessionTransport is 'cookie'; the token was ignored and nothing was kept.` The rest of the answer is read as a cookie answer. The hosted ceremony keeps its token, and the request's refusal proof on `/tabs/setup` is not a session and is kept.
- A token an earlier page saved in this tab is deleted when connect's session store starts, before it asks Dexter anything. It is never read and never sent, so the person signs in once with the cookie. Only connect's session key under this page's namespace is deleted. The cookie ask alone decides: a session signs in, a 401 signs out, and with no answer the tab keeps checking, as described under `useDexterAccountSession`.
- With the setting connect writes no token to `sessionStorage` at all. A Bearer session the page itself passes to `accept` (the hosted ceremony's) is held in memory for that page only and works there as a Bearer session does; a reload asks the cookie.

## Account panel

`DexterAccountControl` has two modes. Account mode is for the Dexter Account and
is the one to use for new work. Wallet mode is the older wallet connection, kept
for the apps that still use it.

### Account mode

Leave out `connection`. With nothing else, the control uses the browser's own
sign-in from [`useDexterAccountSession`](#the-sign-in-usedexteraccountsession),
so a site that signs people in with `DexterAccountEntry` needs no wiring:

```tsx
<DexterAccountControl />
```

A host that keeps the Account session itself passes it as `accountIdentity`
(`null` when signed out):

```tsx
import { DexterAccountControl } from '@dexterai/connect/react';

<DexterAccountControl
  accountIdentity={identity}          // from signInAccountIdentity / enrollAccountIdentity, or null
  accountLoading={readingStoredSession}
  onSignOut={() => forgetSession()}
  items={[{ id: 'servers', label: 'Your servers', href: '/origins', requires: 'host' }]}
/>
```

- Signed in, the heading is the owner's name (`owner.name` from the Account, else the passkey's name, else "Dexter Account"), from the same store as `useDexterAccountName`, so a rename elsewhere on the page shows at once. Pass `accountName` to set it yourself. Below it are the Account's dollar balance, Send and Receive, Agents, and Sign out. Send, Receive, Agents and the balance open `https://dexter.cash/account`; `navigation` can point them elsewhere.
- The balance uses the API's dollar total when it prices holdings, and otherwise counts USDC at a dollar. When something has no price the label reads Priced assets.
- Sign out calls `signOutAccountIdentity`, then `onSignOut`. If Dexter's servers can't be reached, `onSignOut` still runs, so this device forgets the session either way. A cookie session is the exception: only Dexter can clear the cookie, so the control stays signed in, says `Couldn’t sign out. Try again.` beside Sign out until the next press, and Sign out can be pressed again. `onSignOut` also runs when the Account API stops accepting the session. On the browser's own sign-in, the control forgets the session itself before calling `onSignOut`. For what must happen before the session ends, pass `onBeforeSignOut`: the control calls and awaits it first, before Sign out's request to Dexter and before it forgets a session (also one the Account API no longer accepts), it runs even when Dexter's sign-out then fails, and a hook that throws or rejects never stops the sign-out. It is told whose session and why, `{ credentialId, reason }`: `'pressed'` when the person pressed Sign out, `'ended'` when the Account API stopped accepting the session, so an app can remove a person's things only on a press. The control waits for it at most 3 seconds; a hook that takes no argument works as before.
- An Account that isn't set up yet shows a link to open it instead of a balance.
- Signed out, Sign in and Create sit side by side with the same weight, both to `https://dexter.cash/account` (set `navigation.signIn` and `navigation.create` to change them).
- `accountLoading` shows "Checking your sign-in..." while the host reads its stored session. On the browser's own sign-in, the control shows it while the saved sign-in is checked; when the store is `unreachable` it shows `Can’t reach Dexter right now. Still trying.` instead, with Sign in under it (no Create).
- `items` with `requires: 'host'` always show; the host decides who sees them. `requires: 'account'` items show while signed in.
- The panel shows no addresses and no network names. It closes on Escape and on a press or focus outside, returns focus to the trigger, keeps 16px from the viewport edges, and its controls are at least 44px tall.

### Wallet mode

Wallet mode provides the account menu for a wallet connection: balance, Send and
Receive, activity, connected apps, account switching, and connection settings. It
uses the same `useDexterConnection` instance as the app. The panel includes its
brand marks, styles, and motion; it inherits the host font and respects reduced
motion.

```tsx
import { DexterAccountControl, type UseDexterConnection } from '@dexterai/connect/react';
import type { AccountIdentityResult } from '@dexterai/connect';

export function AccountEntry({ connection, identity }: {
  connection: UseDexterConnection; identity: AccountIdentityResult | null;
}) {
  return <DexterAccountControl connection={connection} accountIdentity={identity} />;
}
```

The default balance reads the Dexter Account with `getAccountBalances`, using
the Account session passed as `accountIdentity`. It shows the Account's USDC as
dollars. When the Account also holds SOL or other tokens, the label reads Priced
assets; when it holds only unpriced assets, the amount is Balance unavailable.
A failed read displays Balance unavailable; changing Account clears the previous
balance immediately. Without `accountIdentity`, the default summary makes no
request and shows Balance unavailable.

From 0.39.0 the default balance no longer reads the Vault portfolio route, and
the internal `fetchAccountPortfolio(identity)` / `useAccountPortfolio(identity)`
take the Account session instead of the selected Wallet. Their result keeps
`amount` and `partial` and adds `balances`, the raw `AccountBalances`.

The account name opens the Dexter Account. A compact control beneath it copies
the selected receive address and confirms success after the clipboard accepts it.
Both remain available when an app supplies its own `renderSummary`.

Destinations open `https://dexter.cash/account` by default: Money, Send,
Receive, Activity, Apps and agents, and Account settings all go there. They
carry the selected account. Dexter asks
for confirmation if a different account is active there. `connection.connect({ userHandle })`
targets that account's saved credential when available and checks the returned account
before changing sessions. A device without that saved credential uses its passkey picker.
Set `navigation` to use local app routes,
or set an entry to `false` to hide it. `items` adds app-specific destinations with
`requires: 'account'` or `requires: 'wallet'`; only verified access exposes them.
The destination itself must enforce its own authorization.

```tsx
<DexterAccountControl
  connection={connection}
  navigation={{
    money: { href: '/money' },
    activity: { href: '/activity' },
    profile: false,
  }}
  items={[{ id: 'seller', label: 'Your servers', href: '/servers', requires: 'account' }]}
/>
```

`open` and `onOpenChange` optionally coordinate the panel with site navigation.
`LinkComponent` accepts an app router's anchor adapter. `profile` supplies a name
and email, shown only after account access is verified. For an existing portfolio
reader, `renderSummary` can render `DexterAccountSummary` with its bound result,
avoid a second read, and keep the shared presentation. `--dx-account-font` sets
the panel font; `styleNonce` supports a site's inline-style policy.

Device removal belongs in account management and is absent from this menu.

## Dexter Account pieces

Four pieces that every site showing the Dexter Account uses, so sign-in, the
Account's name and approvals behave and look the same on dexter.cash and
elsewhere. All come from `@dexterai/connect/react`, next to
`DexterAccountControl`. The components bring the look dexter.cash uses for its
Account pages (colors, type, 44px minimum targets, focus rings, reduced
motion) as scoped styles; a site adds no CSS. `className` changes layout only.
`--dx-account-font` sets the font, and `styleNonce` supports a site's inline
style policy.

### The sign-in: `useDexterAccountSession`

```tsx
import { useDexterAccountSession } from '@dexterai/connect/react';

const { identity, loading, unreachable, accept, clear, signOut, signOutEverywhere } = useDexterAccountSession();
```

One sign-in per browser tab (per browser, with the session cookie), shared by every component that reads it.

- `identity` is the `AccountIdentityResult` to pass to Account operations, or `null`. `loading` is true until Dexter has answered definitely about a saved sign-in (a session, or a 401).
- Only the session token is saved, in `sessionStorage`. On the first read, the hook sends the token to Dexter's fixed session endpoint and uses it only if Dexter confirms it. A token Dexter refuses (401) is forgotten. When no answer comes (offline, a time-out, a server error, an answer connect cannot read), the token is kept, `loading` stays true, and the hook asks again after 1, 2, 5 and 15 seconds and then every 30 until Dexter answers. Only a 401 signs the tab out.
- With `sessionTransport: 'cookie'` nothing is saved, and a token an earlier page saved in this tab is deleted on the first read, before anything is asked. It is never read and never sent, so the person signs in once with the cookie. The first read asks Dexter with the cookie alone: a session signs in, and a 401 signs out. Signed out is shown only on that 401. When no answer comes (offline, a time-out, a server error), `loading` stays true and the hook asks again after 1, 2, 5 and 15 seconds and then every 30, and the page settles when Dexter answers, with no reload. Becoming visible asks at once while it waits.
- `unreachable` is true while that wait goes on after the fourth unanswered try; the hook keeps asking, and `loading` stays true. Offer Sign in then. It goes false the moment Dexter answers, the person signs in or out, or no reader is left. It works the same with or without the session cookie, a saved token whose restore gets no answer included, and it is never true once `loading` is false.
- `accept(identity)` keeps a sign-in from Sign in or Create. A request's refusal proof is never kept. The sign-in ends by itself when its session expires.
- `signOut()` ends the session on Dexter's servers, then forgets it here, even when the servers can't be reached. `signOutEverywhere()` ends every session of the passkey; when that fails it throws and this device stays signed in so the person can try again. `clear()` forgets the sign-in here without asking Dexter.
- A cookie session is the exception for `signOut()`: only Dexter can clear the cookie, so when Dexter can't be reached it throws and the tab stays signed in. `clear()` on a cookie session forgets it in this page only, until the page next asks Dexter (the next load, a sign-in or sign-out in another tab, or becoming visible). `signOut()` is what ends it.
- `configureDexterConnect({ onSessionForgotten })` hears, before anything changes, when a session connect knew ends, always with whose it was: `{ credentialId, reason }`. `'ended'` covers a 401 for a session the tab held, the session's expiry, `clear()`, `signOut()`, `signOutEverywhere()`, connect's own clears, and a token this tab stored that Dexter refuses at load (connect keeps the passkey id beside the token for this); `'replaced'` is another passkey's sign-in taking its place. It is never called for a tab that never had a session, in either mode: a cookie page that loads signed out found no session, and nothing ended. It runs after a sign-out's request to Dexter, so work that must come before that request goes in your own step or the account control's `onBeforeSignOut`.

The sign-in identifies the person to the website. Work and payments run their own authority checks.

### The Account's name: `useDexterAccountName`

```tsx
const name = useDexterAccountName(); // "Ada", or null when none is known
```

The owner's own name from the Account, else the name of its passkey as the
passkey chooser shows it. Stand-ins ("Dexter", "Dexter Wallet") count as no
name. The hook reads `getAccountOverview` once per sign-in, unless the page has
already said the name. Pass an identity to name a sign-in the host keeps itself,
or `null` to read nothing.

- `rememberOverviewName(credentialId, overview)`: a page that read the overview for its own reasons hands the name over.
- `rememberAccountName(credentialId, name)`: after a rename, every part of the page shows the new name.
- `saveAccountName(identity, name)` saves it with `setOwnerName` and never throws. Pass the sign-in the field was opened with: the name is written only under that passkey. It returns one of six answers:
  - `'stored'`: Dexter keeps the name.
  - `'passkey-only'`: the API doesn't keep names (404, 405), so only the passkey carries it.
  - `'refused'`: Dexter turned the name itself down (`invalid_name`, a bare 400 or 409).
  - `'not-yet'` (new in 0.44.0): the Account's set-up has not begun, or Dexter has not let this passkey in yet (`wrong_step`). It is not the name's fault: connect keeps this name, in place of any it kept before, and fills it in when Dexter takes it.
  - `'not-this-passkey'` (new in 0.44.0): this browser is signed in with another passkey now (`not_this_passkey`). Nothing was written and connect keeps nothing of it; with the session cookie it asks Dexter again whose session this is, so the tab follows. Close the field and forget what was typed: the next person must not see it.
  - `'failed'`: no answer, or any other error.
- The hooks' name, both hooks the same:
  - a name typed at Create that is kept and still waiting comes first, after a reload too, even when an overview read by cookie carries an owner name;
  - else the owner name Dexter holds, once connect knows it is this passkey's; a refused or unproven kept name gives way to it, and its `problem` is then `null`. An overview read with this passkey's own token proves it. One read by cookie proves nothing while a name is kept, since the browser's cookie may already be another person's: connect holds that name aside, asks Dexter with a fill, and takes it as this passkey's only when Dexter answers that a name is already set (Dexter checks the passkey first). So a refused name shows for one round trip more. `rememberOverviewName` follows the same rule;
  - else a refused or unproven kept name, when no owner name has been read;
  - else the passkey's label.

  So a Rename field can open with the kept name.
- `accountNameFrom(overview)`, `DEFAULT_ACCOUNT_NAME` ("Dexter Account") and `ACCOUNT_NAME_MAX` (80).

Since 0.44.0 the name typed at Create reaches the Account by itself on any page that loads connect's React entry
(`@dexterai/connect/react`); a page that loads only the root entry sends nothing by itself. The default "Dexter
Account", left as it was, is not a name: it stays the passkey's name and is never sent. Connect keeps a typed name in
this browser (`localStorage`, under the storage namespace) until it hears that Dexter holds a name; when the browser
refuses storage it keeps it in the page's memory only, until the page closes. It sends the name once the Account's
set-up has begun: at each step of an Account opening or of a Tab opening that sets the Account up, at the end of
either, and at any later overview that shows an Account with no owner name (or, by cookie, with one). There is no
sign-in occasion: with no Account yet, only an opening sends it. Each of these sends only FILLS an empty name, and only for the
passkey that typed it: it goes through Dexter's fill route, never `PATCH /me`, under the session signed in at that
moment, and only when that session is the same passkey's. A name set meanwhile, here or on another device, stands, and
connect forgets its own. A sign-out leaves the name kept for the same passkey's next sign-in on this browser; another
person signing in here never sends it. A rename (`saveAccountName`, `setOwnerName`) replaces
whatever name is there, and only under the passkey of the sign-in it is given: it carries that passkey's id, and with the
session cookie connect first reads whose session it is. An older Dexter API that names no passkey takes it as before.

To say when it has not arrived yet, read `useDexterAccountNameStatus()` (same arguments as `useDexterAccountName`):
`{ name, kept, keptIn, problem }`. Render `kept`, not only `problem`.

- `kept` is true while connect keeps the name, until this browser hears that Dexter holds one. `keptIn` is `'browser'`, `'page'` (storage refused: gone when the page closes) or `null`.
- `problem` is `null` while the name is kept and simply early: the set-up has not begun yet, or the session ended and the same passkey has not signed in again.
- `'waiting'`: it has not arrived and it is no longer early. An opening this page ran for this passkey has ended and Dexter still says not yet, Dexter's API does not take the fill yet, or the name was kept more than ten minutes ago. This is not a failure: word it as "not there yet". Dexter may not let a passkey in for hours or days, and connect keeps the name and sends it again at each opening step and at each overview that shows an Account, until it is filled.
- A name Dexter said is not this session's passkey's, or a former owner's (any 403), says nothing at any age: connect keeps it and sends nothing more for it under that session.
- `'refused'`: Dexter turned the name down. Connect never sends that name again by itself; a rename stores the new name and clears it.
- `'failed'`: no answer, a server error, any other refusal, or a success that did not show Dexter filled the name. After no answer or a server error connect tries again by itself (10 s, 30 s, 2 minutes, then every 5 while the page is open); after a success without proof it does not.

The words are yours.

### Sign in / Create: `DexterAccountEntry`

```tsx
import { DexterAccountEntry, useDexterAccountSession } from '@dexterai/connect/react';

const { identity, loading, unreachable } = useDexterAccountSession();
// While Dexter can't be reached the store is still loading: show the entry then too, so Sign in stays within reach.
if (!identity && (!loading || unreachable)) return <DexterAccountEntry />;
```

Sign in and Create my Account sit side by side at the same size, and stack on a
phone. Either way the device asks for a passkey.

- Create asks for the Account's name first, prefilled "Dexter Account", with the line "This is the name your phone or browser shows when it asks which passkey to use." The name goes to `enrollAccountIdentity` and becomes the passkey's name. An emptied field takes "Dexter Account".
- The typed name reaches the Account once the Account's set-up has begun; before that the API refuses it. Since 0.44.0 connect sends it by itself, filling an empty name only (see The Account's name); `saveNameAfterOpeningStep(identity, view)` from `openAccount`'s `onStep` still works and asks for the same send. The default left as it was is not sent.
- The sign-in goes to `useDexterAccountSession` unless you pass `onSignedIn`.
- `accountRequest` with `onAccess`: on a first-party connection request, Sign in and Create run through `signInAccountAccess` and `enrollAccountAccess`, and `onAccess` receives the result with its request-only refusal proof.
- If a passkey was already created, the entry turns to Sign in only and says so. A closed passkey prompt says the person can try again.
- Sign in with a passkey that isn't a Dexter Account's shows `DexterRefusedPasskey` in the entry's place: an old Dexter Wallet's passkey is recognized, one Dexter doesn't know is said plainly, and both lead to making an Account. The API's refusal codes, `account_identity_wallet_passkey` (409) and `credential_unknown` (404), are listed in `NOT_A_DEXTER_ACCOUNT_CODES`; connect passes the API's code through as the `ConnectError` code. Any other failed sign-in shows the retry line.
- `children` show under the buttons, for what the person is signing in for or a way back.
- While the browser's sign-in is loading and `unreachable`, the entry says `Can’t reach Dexter right now. Still trying.` above its buttons; Sign in and Create work as always, and a sign-in made then is kept.
- Focus moves to each step's heading. Back returns it to Create. Enter in the name field creates the Account.

### Approval: `DexterAccountApproval` and `useDexterApprovalGate`

```tsx
import { DexterAccountApproval, saveNameAfterOpeningStep, useDexterApprovalGate } from '@dexterai/connect/react';
import { openAccount, type AccountStepView } from '@dexterai/connect';

const { confirmStep, approve } = useDexterApprovalGate();
const [view, setView] = useState<AccountStepView | null>(null);

useEffect(() => {
  const controller = new AbortController();
  void openAccount({ identity, signal: controller.signal, confirmStep, onStep: next => {
    saveNameAfterOpeningStep(identity, next);
    setView(next);
  } });
  return () => controller.abort();
}, [identity, confirmStep]);

return view && <DexterAccountApproval view={view} onApprove={approve}>
  <p>Your passkey approves everything in this Account.</p>
</DexterAccountApproval>;
```

The gate holds each prepared step until the owner taps Approve with passkey.
`approve` runs inside that tap, so browsers that need a user gesture for a
passkey prompt see it as coming from the tap. It works with every Account flow
that takes `confirmStep`.

- The button is enabled only when the step is ready. The line under it reads Getting this ready…, Waiting for your passkey…, Sending… or Done., and before a step with more to come, "One more approval follows." or "N more approvals follow." Pass `counted` when the page has already said how many approvals there are.
- "Authorize as {name}" above the button tells the person which passkey to pick. The name comes from `useDexterAccountName`; `accountName` sets it, and `null` hides the line.
- `children` show above the button: what the approval is for.

## Canonical React integration

`useDexterConnection` is the controlled integration for a product header,
account menu, or connection screen. The host owns its account-session storage.
Connect owns the Wallet ceremony, pair verification, and display permissions.

```tsx
import { useDexterConnection } from '@dexterai/connect/react';

function DexterControl({ loading, session }: Props) {
  const dexter = useDexterConnection({
    intent: 'wallet',
    accountSession: loading
      ? { status: 'loading' }
      : session
        ? {
            status: 'authenticated',
            accessToken: session.access_token,
          }
        : { status: 'signed_out' },
    installAccountSession: async (next) => {
      await auth.setSession({
        access_token: next.accessToken,
        refresh_token: next.refreshToken,
      });
    },
    clearAccountSession: async () => {
      await auth.signOut();
    },
  });

  if (dexter.model.stage === 'checking') return <Spinner />;
  if (dexter.model.stage === 'connect') {
    return <button onClick={() => void dexter.connect()}>Connect Dexter</button>;
  }
  if (dexter.model.stage === 'repair') {
    return <button onClick={() => void dexter.connect()}>Reconnect Dexter</button>;
  }
  if (dexter.model.stage === 'offline' || dexter.model.stage === 'error') {
    return <button onClick={() => void dexter.retry()}>Try again</button>;
  }

  return <WalletMenu dexter={dexter} />;
}
```

The host callbacks are part of the identity transition:

- `installAccountSession` receives the session from the verified ceremony. The
  callback should resolve only after the host store publishes that exact access
  token.
- `clearAccountSession` removes that host session during **Disconnect Dexter**.
- `accountSession` maps the host store back into `loading`, `signed_out`, or
  `authenticated` with an access token.

If account installation fails, Connect restores the previous active Wallet. The
new identity stays hidden until the host session is installed.

## Integration intents

Choose one intent for each control.

| Intent | Capabilities requested | Ready state |
|---|---|---|
| `identity` | `identity` | Exact Wallet/account pair is bound |
| `wallet` | `identity`, `wallet.read`, `wallet.use` | Owner Wallet is present; account content still requires `bound` |
| `agent` | `identity`, `wallet.read`, `agent.authority` | Exact pair is bound; authority is granted in a separate owner flow |

`wallet.use` means the owner can use their own Wallet in the current app.
`agent.authority` means the app may offer a governed grant for an agent. The two
permissions are separate.

## Stage and permission model

Render from `dexter.model`, rather than inferring connection from a cached Wallet
or account token.

| Stage | Product response |
|---|---|
| `connect` | Offer the configured Dexter connection action |
| `checking` | Keep private content closed while the exact pair is verified |
| `ready` | Render only the fields enabled in `model.permissions` |
| `repair` | Offer the fresh passkey reconnect path |
| `offline` | Keep private Wallet and account content closed; offer retry |
| `error` | Show a concise error and offer retry |

The permission fields are:

| Field | Meaning |
|---|---|
| `walletIdentityVisible` | The active Wallet identity may be shown |
| `walletDataVisible` | Wallet balances and related data may be shown |
| `ownerWalletUseEnabled` | The owner may use this Wallet in the current app |
| `accountContentVisible` | The API verified `bound`; account-owned content may be shown |
| `agentAuthorityVisible` | A bound `agent` integration may present agent-authority controls |

Only `bound` unlocks account profile, roles, credit, servers, or other
account-owned content. A conflict enters the repair stage with private account
access closed.

## Lifecycle actions

The canonical control presents three identity actions:

| Action | Effect |
|---|---|
| **Switch account** | Runs a fresh ceremony and keeps the replacement hidden until the API verifies the pair and the host installs the matching account session |
| **Disconnect Dexter** | Clears the host account session and active Wallet; the passkey remains on the device for a later sign-in |
| **Remove from this device** | Requires explicit confirmation, removes the local Wallet record, and asks the browser to remove its passkey |

Connect keeps the browser Wallet roster, raw switching methods, and partial
Wallet/account disconnects inside its recovery plumbing.

## Framework-neutral transition

Apps without React can use the same full transition directly:

```ts
import {
  connectDexterIdentity,
  disconnectDexterIdentity,
} from '@dexterai/connect';

const result = await connectDexterIdentity({
  transport: 'auto',
  installAccountSession: (session) => auth.setSession(session),
});

await disconnectDexterIdentity({
  clearAccountSession: () => auth.signOut(),
});
```

`connectDexterIdentity` keeps the passkey result provisional, verifies its exact
Wallet/account relation, then publishes the Wallet and asks the host to install
the matching account session.

## Hosted ceremonies

On another HTTPS origin, Connect opens the ceremony on `dexter.cash/connect` and
returns the result to the calling app. The browser handshake binds the popup,
hosted origin, caller origin, nonce, and requested operation. The hosted window
also handles consent for Wallet signing.

An Account sign-in works from any `https` site (`account-signin`, `account-enroll`). Dexter's window names the site, and
the session goes only to the exact origin the person approved there. A hosted page can also refuse an origin before the
passkey step, with the error `opener_not_listed` and never a session: `signInAccountIdentity` and `enrollAccountIdentity`
then reject with a `ConnectError` of that code, and nothing was signed or created. `dexter.cash` refuses no `https` site
today; handle the code all the same.

WebAuthn challenge and verification calls use `https://api.dexter.cash`. The
default `transport: 'auto'` selects inline or popup transport. Integrators can
force `popup` or `inline` when their environment requires it.

The first-party page uses the guarded hosted entry instead of importing raw
login or Wallet-store functions:

```ts
import { runHostedCeremony } from '@dexterai/connect/hosted';

const result = await runHostedCeremony({
  operation: 'continue',
  walletStore: 'provisional',
});
```

This entry runs only on `https://dexter.cash`. It pins the inline transport and
Dexter API while preserving provisional Wallet results for the opener. The root
package continues to expose the complete identity transition rather than its
private login and browser-roster steps.

A hosted request never carries `prf`: `runHostedCeremony` refuses one with
`prf_requires_first_party`. A PRF input in the server's sign-in options is
removed before the ceremony, and any output the passkey returns is stripped
from its answer and dropped, so the result the page posts to the opener holds
only the identity fields.

### Repair a missing Vault record (deprecated)

Deprecated: a Dexter Account has no Vault row. Kept until dexter-fe's pages move.
Connect 0.31.0 includes `recoverMissingVaultForAccount`. Update older installations
to use this recovery helper alongside the account panel.

Use this only after the API reports `vault_not_found` for an existing account.
The account holder must sign in to that same account again before starting the
repair.

```ts
import { recoverMissingVaultForAccount } from '@dexterai/connect';

const result = await recoverMissingVaultForAccount({
  accountAccessToken: session.access_token,
});

result.account.handle; // the X account confirmed by the API
result.vault.vaultPda;  // the Vault attached to that account
```

The passkey prompt runs in the pinned `dexter.cash` window. The account token
stays in the calling app. A successful repair attaches the missing Vault to the
account already signed in; it does not create an account, mint a new session, or
change the browser's active Wallet.

## Server verification

```ts
import { createDexterClient } from '@dexterai/connect/server';

const dexter = createDexterClient();

export async function handler(req: Request) {
  const auth = await dexter.authenticateRequest(req);
  if (!auth.isSignedIn) return new Response('unauthorized', { status: 401 });
  if (!auth.userHandle) {
    return new Response('wallet identity required', { status: 403 });
  }

  auth.userHandle;   // stable passkey user handle
  auth.vaultAddress; // legacy Vault address, when present
  auth.sub;          // account subject
  auth.claims;       // verified JWT payload
}
```

The server entry verifies ES256 signatures against Dexter's JWKS and checks the
issuer and audience. `verifyDexterSession` verifies a token directly.

### Dexter Account sessions

A Dexter Account sign-in (`signInAccountIdentity`, `enrollAccountIdentity`,
`DexterAccountEntry`, `useDexterAccountSession`) carries a session issued by
Dexter's API, not the token `createDexterClient` checks. A backend that receives
one checks it with `verifyAccountIdentitySession`:

```ts
import { authenticateAccountRequest, verifyAccountIdentitySession } from '@dexterai/connect/server';

export async function handler(req: Request) {
  const account = await authenticateAccountRequest(req); // or verifyAccountIdentitySession(token)
  if (!account.isSignedIn) {
    return new Response(account.reason, { status: account.reason === 'unavailable' ? 503 : 401 });
  }
  account.principal;  // the Account's passkey user handle: stable across sign-ins
  account.credential; // { userHandle, credentialId, publicKey }
  account.expiresAt;  // unix seconds
  account.sessionId;  // this session's id, or null on older sessions
}
```

It asks Dexter's fixed session endpoint
(`https://api.dexter.cash/api/connect/account-identity/session`), because Dexter
records sign-outs and checks that the passkey is still the one it stored; the
token alone can't show either. It never throws. When it fails, `reason` is
`no_token`, `invalid` (forged, signed out, the passkey changed, or a malformed
answer), `expired`, or `unavailable` (Dexter couldn't be reached or failed:
neither signed in nor signed out, so try again). Options: `fetch`, `signal`, and
`timeoutMs` (default 10 000). The session identifies the person; it grants no
spending authority.

## Agent authority

Agent connections on the Dexter Account use `grantConnection` (see
[Agent connections](#agent-connections)). The Vault grant helpers
`beginAgentAuthority`, `stageAgentAuthority` and the bounded x402 versions are
deprecated.

## World ID

```tsx
import { VerifyPersonhood } from '@dexterai/connect/worldid';

<VerifyPersonhood onSuccess={(proof) => sendToYourVerifier(proof)} />
```

`useVerifyPersonhood` is the headless form. This entry requires the optional
`@worldcoin/idkit` peer.

## Peer dependencies

| Peer | Required | Purpose |
|---|---|---|
| `react` >=18 | yes | React and World ID entry points |
| `@dexterai/vault` ^0.43 \|\| ^0.44 | yes | Wallet signer and governed authority messages |
| `@solana/web3.js` | optional | Passkey and agent signing paths |
| `@worldcoin/idkit` | optional | World ID controls |

The server entry depends only on `jose`.

## License

MIT

### Private wallet activity (deprecated)

Deprecated: `fetchWithWalletIdentity` sends the Wallet proof to Vault routes.
Use the Dexter Account operations instead. Kept until dexter-fe's pages move.

Use the retained proof from the existing passkey ceremony for wallet activity and
owner-operation status. The proof identifies the wallet; the server still verifies
an exact operation assertion before any financial action. The request helper keeps
proof material inside the SDK and only sends it to the canonical Dexter API.

```ts
import { fetchWithWalletIdentity, walletProofSessionStore } from '@dexterai/connect';

const activeWallet = { userHandle, vaultPda };
const wallet = walletProofSessionStore.bindingCandidate(userHandle, activeWallet);
if (wallet) {
  const response = await fetchWithWalletIdentity({
    wallet,
    activeWallet,
    url: `/api/passkey-vault-anon/activity/v4?user_handle=${userHandle}`,
  });
}
```

Older device records can save `walletIdentityProof` returned after their normal
verified owner-operation claim using `walletProofSessionStore.save(userHandle,
walletIdentityProof)`. Preparation and the exact claim do not require a second
passkey ceremony. A missing or expired proof does not authorize private reads.
