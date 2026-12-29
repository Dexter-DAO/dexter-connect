// SDK-shaped Tab-opening JSON for connect's tests: what the one SDK's prepareOpenTab (shape.1, tab-open.js) returns,
// as the API would send it (bigint as decimal strings, bytes as lowercase hex, no instructions, a passkey approval
// without its operation). Field for field from tab-open.js lines 662-799.
import { Keypair } from '@solana/web3.js';

export const address = () => Keypair.generate().publicKey.toBase58();

/** The one Tab every fixture describes. */
export interface TabWorld {
  readonly opener: string;
  readonly feePayer: string;
  readonly seller: string;
  readonly tab: string;
  readonly mint: string;
  readonly offer: string;
  readonly mandate: string;
  readonly actor: string;
  readonly budget: string;
  readonly genesis: string;
  readonly cap: string;
  /** Unix seconds, as a decimal string. */
  readonly expiresAt: string;
  readonly order: string;
  readonly graceSeconds: number;
  readonly tail: string;
}

export function tabWorld(world: Pick<TabWorld, 'opener' | 'expiresAt'> & Partial<TabWorld>): TabWorld {
  return {
    feePayer: address(), seller: address(), tab: address(), mint: address(), offer: address(), mandate: address(), actor: address(),
    budget: address(), genesis: address(), cap: '25000000', order: '7', graceSeconds: 900, tail: '1000000', ...world,
  };
}

export const cluster = (w: TabWorld) => ({ genesisHash: w.genesis, name: 'devnet' as const });
export const token = (w: TabWorld) => ({ mint: w.mint, decimals: 6,
  known: { name: 'USDC', kind: 'cash' as const, money: true, currencySign: '$' as const, source: 'Circle' } });

/** The SDK's OpenTabTerms as JSON (the fields connect reads). */
export function termsJson(w: TabWorld): Record<string, unknown> {
  return {
    termsDigest: 'ab'.repeat(32), tab: w.tab, mandate: w.mandate, order: w.order, offer: { address: w.offer, version: 3, hash: 'cd'.repeat(32) },
    seller: w.seller, tariffHash: 'ef'.repeat(32), graceSeconds: w.graceSeconds, tail: w.tail, cap: w.cap, expiresAt: w.expiresAt,
    maximumInterest: '0', sellerFeeBps: 150, cluster: cluster(w), token: token(w),
  };
}

const measured = { wireBytes: 2412, addresses: 41, signatures: 2 };
const passkey = { by: 'passkey' } as const;

/** The opening's facts (`opens`), as tab-open.js line 727 makes them. */
export function opensJson(w: TabWorld): Record<string, unknown> {
  return { tab: w.tab, termsDigest: 'ab'.repeat(32), asset: w.mint, seller: w.seller, cap: w.cap, expiresAt: w.expiresAt,
    graceSeconds: w.graceSeconds, tail: w.tail, closeLimitsBilling: BigInt(w.tail) < BigInt(w.cap),
    counter: { kind: 1, keyKind: 1, key: '00'.repeat(33), inOfferList: true } };
}

/** The purchase mark the SDK puts on the budget, the permission and the opening (tab-open.js line 796). */
export function purchaseJson(w: TabWorld, parts: string[] = ['budget', 'permission', 'opening']): Record<string, unknown> {
  return { tab: w.tab, asset: w.mint, amount: w.cap, seller: w.seller, parts };
}

export interface ListShape {
  /** A new device: `register-opener` first. */
  readonly register?: boolean;
  /** A first Tab: the own-money setup (custody, facility, line). */
  readonly setup?: boolean;
  /** `issuer` (the opening inside the list) or `permission` (standing terms on a first Tab, the opening later). */
  readonly mode?: 'issuer' | 'permission';
}

/** The owner's one list, every member group 0 under one passkey approval, its signers and measurement the transaction's. */
export function ownerList(w: TabWorld, shape: ListShape = {}): Array<Record<string, unknown>> {
  const { register = true, setup = true, mode = 'issuer' } = shape;
  const signers = mode === 'issuer' ? [w.feePayer, w.opener] : [w.feePayer];
  const member = (name: string, action: string, extra: Record<string, unknown>) =>
    ({ name, action, signers, approval: passkey, group: 0, measured, ...extra });
  const setupGroup = { parts: ['custody', 'facility', 'line'], neverBinds: true };
  const purchase = purchaseJson(w);
  const orderTerms = { record: address(), terms: [{ name: '6772616e74', value: '01', number: null }] };
  return [
    ...(register ? [member('register-opener', 'create_actor',
      { registers: { credential: w.opener, actor: w.actor, actorId: '11'.repeat(32), validUntil: '0' } })] : []),
    ...(setup ? [
      member('custody', 'create_financier_custody', { setupGroup }),
      member('facility', 'open_funding_facility', { setupGroup }),
      member('line', 'open_customer_credit_line', { setupGroup }),
      ...(mode === 'permission' ? [member('standing-terms', 'post_standing_terms', {})] : []),
    ] : []),
    member('budget', 'create_budget', { budget: { asset: w.mint, ceiling: w.cap, address: w.budget }, cluster: cluster(w), token: token(w), purchase }),
    member('permission', 'create_mandate', { grants: { asset: w.mint, seller: w.seller, cap: w.cap, expiresAt: w.expiresAt,
      graceCeilingSeconds: 900, tailCeiling: w.tail, tab: w.tab, onlyOrder: w.order, opener: { credential: w.opener, actor: w.actor } },
      cluster: cluster(w), token: token(w), orderTerms, purchase }),
    ...(mode === 'issuer' ? [member('opening', 'accept_running_tab', { opener: w.opener, opens: opensJson(w), cluster: cluster(w),
      token: token(w), orderTerms, purchase })] : []),
  ];
}

/** The opening alone (the SDK's permission form): no approval, this device's key a signer after the fee payer. */
export function openingAlone(w: TabWorld): Record<string, unknown> {
  return { name: 'opening', action: 'accept_running_tab', signers: [w.feePayer, w.opener], opener: w.opener, opens: opensJson(w),
    cluster: cluster(w), token: token(w), measured: { wireBytes: 1900, addresses: 38, signatures: 2 }, purchase: purchaseJson(w) };
}

/** The SDK's OpenTabTransaction for an issuer-form list, as JSON without its instructions. */
export function issuerTransaction(w: TabWorld, list: Array<Record<string, unknown>>): Record<string, unknown> {
  return { steps: list.map(member => member.name), signers: [w.feePayer, w.opener], approval: passkey, opener: w.opener, measured };
}
