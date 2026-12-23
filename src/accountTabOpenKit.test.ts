// connect's Tab-opening JSON shapes against the kit's own types (src/__tests__/kitTabOpenTypes.ts, a verbatim
// excerpt of @dexterai/account/tabs). The type assertions run under `tsc --noEmit`: if the kit renames a field,
// adds a required one or changes a step's shape, refreshing the excerpt makes this file fail to compile.
import { describe, expect, it } from 'vitest';

import type * as Kit from './__tests__/kitTabOpenTypes';
import { address as key, issuerTransaction, openingAlone, ownerList, tabWorld, termsJson } from './__tests__/tabOpenFixtures';
import {
  checkOpenTabRequest, tabOpeningStepFrom, tabStepMembersFrom, tabTransactionFrom, termsFrom,
  type OpenTabMissing, type OpenTabMode, type OpenTabRaced, type OpenTabTermsJson, type TabStepJson, type TabStepName,
  type TabTransactionJson,
} from './accountTabOpen';

// ---- JSON of a kit type: bigint and bytes as strings, nothing else changed ----
type Json<T> =
  T extends bigint ? string :
  T extends Uint8Array ? string :
  T extends string | number | boolean | null | undefined ? T :
  T extends readonly (infer U)[] ? readonly Json<U>[] :
  { readonly [K in keyof T]: Json<T[K]> };
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const same = <A, B>(proof: Same<A, B>) => proof;

// What the page receives for one kit step: no instructions (the API keeps them), a passkey approval without its operation.
type KitPasskeyApproval = Extract<Kit.OpenTabApproval, { by: 'passkey' }>;
type KitApprovalForPage = Exclude<Kit.OpenTabApproval, KitPasskeyApproval> | Omit<KitPasskeyApproval, 'operation'>;
type KitStepForPage = Json<Omit<Kit.OpenTabStep, 'instructions' | 'approval'>> & { readonly approval?: Json<KitApprovalForPage> };
type KitTermsForPage = Json<Omit<Kit.OpenTabTerms, 'cycle' | 'counter' | 'grace' | 'tabTerms'>>;
type KitTransactionForPage = Json<Omit<Kit.OpenTabTransaction, 'instructions' | 'approval'>> & { readonly approval?: Json<KitApprovalForPage> };

// Compile-time: these lines stop compiling when the kit and connect drift apart.
same<TabStepName, Kit.OpenTabStep['name']>(true);
same<keyof TabStepJson, keyof KitStepForPage>(true);
same<TabStepJson, KitStepForPage>(true);
same<NonNullable<TabStepJson['grants']>, NonNullable<KitStepForPage['grants']>>(true);
same<NonNullable<TabStepJson['opens']>, NonNullable<KitStepForPage['opens']>>(true);
same<NonNullable<TabStepJson['registers']>, NonNullable<KitStepForPage['registers']>>(true);
same<NonNullable<TabStepJson['purchase']>, NonNullable<KitStepForPage['purchase']>>(true);
same<OpenTabTermsJson, KitTermsForPage>(true);
same<keyof OpenTabTermsJson, keyof KitTermsForPage>(true);
same<TabTransactionJson, KitTransactionForPage>(true);
same<OpenTabRaced, Json<Kit.OpenTabRaced>>(true);
same<OpenTabMode, Extract<Kit.OpenTabPreparation, { mode: unknown }>['mode']>(true);
same<OpenTabMissing, Kit.OpenTabMissing>(true);
same<Extract<Kit.OpenTabPreparation, { status: 'unobserved' }>['missing'][number], OpenTabMissing>(true);

// ---- Runtime: steps shaped as the SDK returns them (tab-open.js), as the API would send them ----
const NOW = Date.parse('2026-12-06T06:00:00Z');
const w = tabWorld({ opener: key(), expiresAt: String(Date.parse('2026-12-13T06:00:00Z') / 1000) });
const request = checkOpenTabRequest({ offer: w.offer, seller: w.seller, cap: { mint: w.mint, amount: w.cap }, expiresAt: '2026-12-13T06:00:00Z' }, NOW);
const terms = termsFrom(termsJson(w));
const expected = { opener: w.opener, request, terms };
type Step = Record<string, unknown> & { grants?: Record<string, unknown>; opens?: Record<string, unknown> };
const list = (shape?: Parameters<typeof ownerList>[1]) => ownerList(w, shape) as Step[];
const named = (steps: Step[], name: string) => steps.find(step => step.name === name)!;
const swap = (steps: Step[], name: string, change: (step: Step) => Step) => steps.map(step => step.name === name ? change(step) : step);

describe('openTab steps in the SDK\'s shape', () => {
  it('takes a passkey owner\'s one list (the issuer form): seven members, three lines, the prompt an opening', () => {
    const read = tabStepMembersFrom(list(), expected);
    expect(read.members.map(member => [member.name, member.kind])).toEqual([
      ['register-opener', 'register-device'], ['custody', 'own-money-setup'], ['facility', 'own-money-setup'], ['line', 'own-money-setup'],
      ['budget', 'budget'], ['permission', 'approve-tab'], ['opening', 'open-tab'],
    ]);
    // This device, the own-money setup, and the purchase (the budget, the permission and the opening).
    expect(read).toMatchObject({ kind: 'open-tab', memberCount: 7, lineCount: 3 });
    const [register, custody, , , budget, permission, opening] = read.members;
    expect(register).toMatchObject({ action: 'create_actor', group: 0, grants: null, opens: null, purchase: null,
      facts: { registers: { credential: w.opener, actor: w.actor } } });
    expect(custody.setupGroup).toEqual({ parts: ['custody', 'facility', 'line'], neverBinds: true });
    expect(budget.purchase).toEqual({ tab: w.tab, asset: w.mint, amount: w.cap, seller: w.seller, parts: ['budget', 'permission', 'opening'] });
    expect(permission.grants).toMatchObject({ asset: w.mint, onlyOrder: '7', opener: { credential: w.opener, actor: w.actor } });
    expect(opening.opens).toMatchObject({ tab: w.tab, termsDigest: 'ab'.repeat(32), closeLimitsBilling: true, counter: { inOfferList: true } });
    // The cluster and the token pass through as the SDK proved them.
    expect(opening.facts).toMatchObject({ opener: w.opener, cluster: { genesisHash: w.genesis, name: 'devnet' }, token: { mint: w.mint, decimals: 6 } });
    expect(terms.cluster).toEqual({ genesisHash: w.genesis, name: 'devnet' });
    expect(terms.token.known).toMatchObject({ name: 'USDC', kind: 'cash', currencySign: '$' });
  });

  it('takes a later Tab on a known device: the budget, the permission and the opening, one line', () => {
    expect(tabStepMembersFrom(list({ register: false, setup: false }), expected)).toMatchObject({ kind: 'open-tab', memberCount: 3, lineCount: 1 });
  });

  it('takes the permission form: the list without the opening (standing terms on a first Tab), then the opening alone', () => {
    const read = tabStepMembersFrom(list({ mode: 'permission' }), expected);
    expect(read.members.map(member => member.name)).toEqual(['register-opener', 'custody', 'facility', 'line', 'standing-terms', 'budget', 'permission']);
    // This device, the setup, the standing terms on their own line, the purchase.
    expect(read).toMatchObject({ kind: 'register-device', memberCount: 7, lineCount: 4 });
    expect(tabOpeningStepFrom(openingAlone(w), expected)).toMatchObject({ name: 'opening', feePayer: w.feePayer });
  });

  it('checks the transaction to co-sign against the list the passkey approved', () => {
    const steps = list();
    const names = steps.map(step => step.name as TabStepName);
    expect(tabTransactionFrom(issuerTransaction(w, steps), { opener: w.opener, approved: names })).toMatchObject({ feePayer: w.feePayer });
    for (const transaction of [
      { ...issuerTransaction(w, steps), steps: names.slice(1) },
      { ...issuerTransaction(w, steps), steps: [...names.slice(0, -2), 'opening', 'permission'] },
      { ...issuerTransaction(w, steps), opener: key() },
      { ...issuerTransaction(w, steps), approval: { by: 'key', owner: key() } },
      { ...issuerTransaction(w, steps), signers: [w.opener, w.feePayer] },
      { ...issuerTransaction(w, steps), signers: [w.feePayer] },
    ]) {
      expect(() => tabTransactionFrom(transaction, { opener: w.opener, approved: names })).toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
    }
    // A list that does not open the Tab is never co-signed.
    const withoutOpening = names.slice(0, -1);
    expect(() => tabTransactionFrom({ ...issuerTransaction(w, steps), steps: withoutOpening }, { opener: w.opener, approved: withoutOpening }))
      .toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });

  it.each<[string, () => Step[]]>([
    ['a one-order limit for another order', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, onlyOrder: '8' } }))],
    ['no one-order limit', () => swap(list(), 'permission', p => { const { onlyOrder: _gone, ...grants } = p.grants!; return { ...p, grants }; })],
    ['a permission naming another opener', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, opener: { credential: key(), actor: w.actor } } }))],
    ['a permission naming another device than the one registered', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, opener: { credential: w.opener, actor: key() } } }))],
    ['a permission in another token', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, asset: key() } }))],
    ['a larger cap', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, cap: '25000001' } }))],
    ['a later expiry', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, expiresAt: String(Number(w.expiresAt) + 1) } }))],
    ['another seller', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, seller: key() } }))],
    ['another Tab', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, tab: key() } }))],
    ['no grants', () => swap(list(), 'permission', p => { const { grants: _gone, ...rest } = p; return rest; })],
    ['a grace ceiling below the Tab\'s grace', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, graceCeilingSeconds: 899 } }))],
    ['a tail ceiling below the Tab\'s tail', () => swap(list(), 'permission', p => ({ ...p, grants: { ...p.grants, tailCeiling: '999999' } }))],
    ['an opening for another device', () => swap(list(), 'opening', o => ({ ...o, opener: key() }))],
    ['an opening with another terms digest', () => swap(list(), 'opening', o => ({ ...o, opens: { ...o.opens, termsDigest: 'ff'.repeat(32) } }))],
    ['an opening with a larger cap', () => swap(list(), 'opening', o => ({ ...o, opens: { ...o.opens, cap: '30000000', closeLimitsBilling: true } }))],
    ['an opening with another tail', () => swap(list(), 'opening', o => ({ ...o, opens: { ...o.opens, tail: '2000000' } }))],
    ['an opening that misstates what closing limits', () => swap(list(), 'opening', o => ({ ...o, opens: { ...o.opens, closeLimitsBilling: false } }))],
    ['an opening with no terms', () => swap(list(), 'opening', o => { const { opens: _gone, ...rest } = o; return rest; })],
    ['the opening before the permission', () => { const l = list(); return [...l.slice(0, -2), l[l.length - 1], l[l.length - 2]]; }],
    ['a purchase of another amount', () => swap(list(), 'budget', b => ({ ...b, purchase: { ...(b.purchase as object), amount: '1' } }))],
    ['a purchase naming a part it cannot have', () => swap(list(), 'budget', b => ({ ...b, purchase: { ...(b.purchase as object), parts: ['budget', 'custody'] } }))],
    ['an own-money setup with no never-binds mark', () => swap(list(), 'facility', f => { const { setupGroup: _gone, ...rest } = f; return rest; })],
    ['an own-money setup that may bind', () => swap(list(), 'line', l => ({ ...l, setupGroup: { parts: ['custody', 'facility', 'line'], neverBinds: false } }))],
    ['a step read on another cluster', () => swap(list(), 'budget', b => ({ ...b, cluster: { genesisHash: key(), name: 'mainnet' } }))],
    ['a step in another token', () => swap(list(), 'budget', b => ({ ...b, token: { mint: key(), decimals: 6, known: null } }))],
    ['a budget in another token', () => swap(list(), 'budget', b => ({ ...b, budget: { asset: key(), ceiling: w.cap, address: w.budget } }))],
    ['another device registered', () => swap(list(), 'register-opener', r => ({ ...r, registers: { ...(r.registers as object), credential: key() } }))],
    ['a registration that names no key', () => swap(list(), 'register-opener', r => { const { registers: _gone, ...rest } = r; return rest; })],
    ['members of two approvals', () => swap(list(), 'budget', b => ({ ...b, group: 1 }))],
    ['an owner-key approval', () => swap(list(), 'budget', b => ({ ...b, approval: { by: 'key', owner: key() } }))],
    ['prerequisites inside a prompt', () => [...list(), { ...named(list(), 'budget'), name: 'prerequisites' }]],
    ['the order-terms record inside a prompt', () => [{ ...named(list(), 'budget'), name: 'order-terms' }, ...list()]],
    ['a closing step inside a prompt', () => [{ ...named(list(), 'budget'), name: 'close-tab' }]],
    ['the deployment record\'s migration inside a prompt', () => [{ ...named(list(), 'budget'), name: 'migrate-authority-deployment' }, ...list()]],
    ['an owner action name in place of a step name', () => [{ ...named(list(), 'budget'), name: 'create_financier_custody' }]],
  ])('refuses a prompt with %s before it is shown', (_label, build) => {
    expect(() => tabStepMembersFrom(build(), expected)).toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });

  it.each<[string, () => Step]>([
    ['another device\'s opening', () => ({ ...openingAlone(w), opener: key() })],
    ['this device as the fee payer', () => ({ ...openingAlone(w), signers: [w.opener, w.feePayer] })],
    ['an opening this device does not sign', () => ({ ...openingAlone(w), signers: [w.feePayer, key()] })],
    ['an opening for another Tab', () => ({ ...openingAlone(w), opens: { ...opensOf(openingAlone(w)), tab: key() } })],
    ['an approved list member to sign alone', () => named(list(), 'opening')],
  ])('refuses to sign alone %s', (_label, build) => {
    expect(() => tabOpeningStepFrom(build(), expected)).toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });
});

function opensOf(step: Record<string, unknown>): Record<string, unknown> {
  return step.opens as Record<string, unknown>;
}
