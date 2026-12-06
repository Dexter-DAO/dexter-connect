// A verbatim excerpt of @dexterai/account/tabs' opening types, for connect's type test only. connect does not
// import the kit: the API calls prepareOpenTab and hands connect the steps as JSON. This file pins the kit's field
// names and step shapes so connect's JSON types (accountTabOpen.ts) are checked against them by `tsc`.
//
// Source: dexterai-account-0.1.0-join.1-bookstore.1.tgz
//   tarball sha256        7d36c7e5da2dd03cc8f6e0acd9609d07ef26786a0cb7d4fe5a1e1f0f5e74261a
//   dist/tab-open.d.ts    sha256 84a5f5999fdf23f15d94be76ec6a2da592f1bf6b2683b9c80a3c161e857ae1c6
// To refresh: replace everything below the stand-ins with the new tab-open.d.ts's declarations from
// `OpenTabApproval` to `OpenTabPreparation`, update the hashes above, and run `tsc --noEmit`; the type test fails
// wherever connect's step shapes no longer match.

/* eslint-disable */
// Stand-ins for @solana/kit and the generated clients (connect reads none of these fields).
type Address = string;
type Instruction = { readonly __instruction: true };
type ReadonlyUint8Array = Uint8Array;
type PreparedAccountPasskeyOperation = { readonly __passkeyOperation: true };
type CounterTerms = { readonly __counterTerms: true };
type CycleTerms = { readonly __cycleTerms: true };
type TabTerms = { readonly __tabTerms: true };
declare function tabGraceReport(sellerAskSeconds: number, buyerCeilingSeconds?: number): {
    sellerAskSeconds: number;
    buyerCeilingSeconds: number;
    tabGraceSeconds: number;
    cutToBuyerCeiling: boolean;
    overOneDay: boolean;
};

// ---- verbatim from dist/tab-open.d.ts ----
/** An approval: the owner's key signs the step's transaction, or the owner's passkey proves its one target. */
export type OpenTabApproval = {
    by: 'key';
    owner: Address;
} | {
    by: 'passkey';
    operation: PreparedAccountPasskeyOperation;
};
/** One transaction of the opening, in order. `signers` are the native keys that sign it (the fee payer first). */
export interface OpenTabStep {
    name: 'prerequisites' | 'register-opener' | 'budget' | 'permission' | 'opening';
    instructions: readonly Instruction[];
    signers: readonly Address[];
    /** Present on the step the owner approves. */
    approval?: OpenTabApproval;
    /** Steps with the same group are covered by one approval. On this line one proof approves one instruction, so each
     * approval step is its own group; with the trunk's ordered lists the register-opener, budget and permission steps
     * share one. */
    group?: number;
    /** What the permission step grants, for the approval screen. */
    grants?: {
        seller: Address;
        cap: bigint;
        expiresAt: bigint;
        graceCeilingSeconds: number;
        tailCeiling: bigint;
        meterKey?: {
            keyKind: number;
            key: Uint8Array;
        };
        tab: Address;
    };
    /** Present on the step the opener signs. */
    opener?: Address;
    measured: {
        wireBytes: number;
        addresses: number;
        signatures: number;
    };
}
export interface OpenTabTerms {
    termsDigest: Uint8Array;
    tab: Address;
    mandate: Address;
    order: bigint;
    offer: {
        address: Address;
        version: number;
        hash: ReadonlyUint8Array;
    } | null;
    seller: Address;
    tariffHash: ReadonlyUint8Array;
    graceSeconds: number;
    tail: bigint;
    cycle: CycleTerms;
    counter: CounterTerms;
    cap: bigint;
    expiresAt: bigint;
    maximumInterest: bigint;
    sellerFeeBps: number;
    grace: ReturnType<typeof tabGraceReport>;
    tabTerms: TabTerms;
}
export type OpenTabMissing = 'offer' | 'price-list' | 'principal' | 'facility' | 'own-line' | 'standing-terms' | 'custody' | 'actor' | 'budget' | 'permission' | 'cash' | 'seller' | 'receiving-custody' | 'revenue-terms';
export type OpenTabPreparation = {
    status: 'recorded';
    tab: Address;
    state: 'open' | 'closing' | 'ended';
} | {
    status: 'unobserved';
    missing: OpenTabMissing[];
} | {
    status: 'authorization-required' | 'prepared';
    mode: 'permission';
    steps: OpenTabStep[];
    terms: OpenTabTerms;
};
