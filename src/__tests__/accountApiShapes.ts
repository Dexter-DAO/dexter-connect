// Copied unchanged from dexter-reports/2026-11-30/api-feature-move/live/{activity,owner-reads}-response-shapes.json (dexter-api builders, Dec 1 2026).
// Real response shapes the Account API answers; tests read them unchanged.
export const shapes = {
 "activity": {
  "empty": {
   "items": [],
   "next": null
  },
  "pending_agent_send": {
   "items": [
    {
     "id": "op:95d9acd1452c6fbf5fca58c6ffb01ff1d237d5cbc1cbacb7bf2a56471c910f4b",
     "at": "2026-12-01T03:35:43.388Z",
     "kind": "send",
     "direction": "out",
     "amount": {
      "amount": "30000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": "FR5pWwinRBn35GNhg7bsvw8Q13kRept2pm561DwZCQzT"
     },
     "connectionId": "link-token-activity-0001",
     "signature": "3vVJU3dpJE35VR1pmKqP1D1JyTSnYrhMWkKChAr9kZqNMVWA6SBn6BZQYhyDeMkaF8Xp2cJj6BBPe3CW3eLYyMBg",
     "status": "pending"
    }
   ],
   "next": null
  },
  "failed_agent_send": {
   "items": [
    {
     "id": "op:95d9acd1452c6fbf5fca58c6ffb01ff1d237d5cbc1cbacb7bf2a56471c910f4b",
     "at": "2026-12-01T03:35:45.786Z",
     "kind": "send",
     "direction": "out",
     "amount": {
      "amount": "30000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": "FR5pWwinRBn35GNhg7bsvw8Q13kRept2pm561DwZCQzT"
     },
     "connectionId": "link-token-activity-0001",
     "signature": "3vVJU3dpJE35VR1pmKqP1D1JyTSnYrhMWkKChAr9kZqNMVWA6SBn6BZQYhyDeMkaF8Xp2cJj6BBPe3CW3eLYyMBg",
     "status": "failed"
    }
   ],
   "next": null
  },
  "every_kind": {
   "items": [
    {
     "id": "tx:2hxGyn4y9Mjkii76BqmxVoNYbTs3tw97bmtZRXnDoZPAw7VZTWhhk1aV11DtFgYGVibPaty4PQLHVLaKrT24NxGU:0",
     "at": "2025-12-01T11:54:45.000Z",
     "kind": "carry",
     "direction": "out",
     "amount": {
      "amount": "1200",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": null
     },
     "connectionId": null,
     "signature": "2hxGyn4y9Mjkii76BqmxVoNYbTs3tw97bmtZRXnDoZPAw7VZTWhhk1aV11DtFgYGVibPaty4PQLHVLaKrT24NxGU",
     "status": "settled"
    },
    {
     "id": "tx:2gnkmWXXvJ5iqizCGVQxXWT4vr4k7yEUg9CNom4kMmHTCAq1gr99sh9XQCpXrzVrRy7h4UURVxp2xysg6sxdmttT:0",
     "at": "2025-12-01T11:54:44.000Z",
     "kind": "agent_payment",
     "direction": "out",
     "amount": {
      "amount": "10000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": "api.weather-seller.example",
      "name": null,
      "address": "FR5pWwinRBn35GNhg7bsvw8Q13kRept2pm561DwZCQzT"
     },
     "connectionId": "link-token-activity-0001",
     "signature": "2gnkmWXXvJ5iqizCGVQxXWT4vr4k7yEUg9CNom4kMmHTCAq1gr99sh9XQCpXrzVrRy7h4UURVxp2xysg6sxdmttT",
     "status": "settled"
    },
    {
     "id": "tx:2fdEZEz6hERgxjsJM93xZDXbGEGSM1KqkWWCBzMGuyBjTEATvBac1NiZoQRBUJTSNDdzY3yncXHnSdB2MJuDAqWS:0",
     "at": "2025-12-01T11:54:43.000Z",
     "kind": "tab_payment",
     "direction": "out",
     "amount": {
      "amount": "75000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": "AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9"
     },
     "connectionId": null,
     "signature": "2fdEZEz6hERgxjsJM93xZDXbGEGSM1KqkWWCBzMGuyBjTEATvBac1NiZoQRBUJTSNDdzY3yncXHnSdB2MJuDAqWS",
     "status": "settled"
    },
    {
     "id": "tx:2eTiLySfUAmf5kkQRngxavc7bcU8a3RCpsp1aDdoUB61iHVv9X2494HcCc1q5cR2JUAJ1dV9j5mXvGUNbjqnZn8R:0",
     "at": "2025-12-01T11:54:42.000Z",
     "kind": "trade",
     "direction": "out",
     "amount": {
      "amount": "500000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": null
     },
     "connectionId": null,
     "signature": "2eTiLySfUAmf5kkQRngxavc7bcU8a3RCpsp1aDdoUB61iHVv9X2494HcCc1q5cR2JUAJ1dV9j5mXvGUNbjqnZn8R",
     "status": "settled"
    },
    {
     "id": "tx:2eTiLySfUAmf5kkQRngxavc7bcU8a3RCpsp1aDdoUB61iHVv9X2494HcCc1q5cR2JUAJ1dV9j5mXvGUNbjqnZn8R:1:fee-in",
     "at": "2025-12-01T11:54:42.000Z",
     "kind": "swap_fee",
     "direction": "out",
     "amount": {
      "amount": "2500",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": "Dexter",
      "address": null
     },
     "connectionId": null,
     "signature": "2eTiLySfUAmf5kkQRngxavc7bcU8a3RCpsp1aDdoUB61iHVv9X2494HcCc1q5cR2JUAJ1dV9j5mXvGUNbjqnZn8R",
     "status": "settled"
    },
    {
     "id": "tx:2dJC8huEF77dCmdWWSKxcdgdvzfpo5WZuF7pxSvL2NzHyLqNNrTWGjrebocUgvNcEigbVCzWqeFHPumirAnMxikQ:0",
     "at": "2025-12-01T11:54:41.000Z",
     "kind": "withdraw",
     "direction": "out",
     "amount": {
      "amount": "1000000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": "AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9"
     },
     "connectionId": null,
     "signature": "2dJC8huEF77dCmdWWSKxcdgdvzfpo5WZuF7pxSvL2NzHyLqNNrTWGjrebocUgvNcEigbVCzWqeFHPumirAnMxikQ",
     "status": "settled"
    },
    {
     "id": "tx:2c8fvSMo23TbKnWcb5xxeLmAGNsX27bvycReLgCraataEQApcBtxQRRh11D8JELCAyCtxnVsxCj2sZ556biwMfNP:0",
     "at": "2025-12-01T11:54:40.000Z",
     "kind": "receive",
     "direction": "in",
     "amount": {
      "amount": "2500000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": "AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9"
     },
     "connectionId": null,
     "signature": "2c8fvSMo23TbKnWcb5xxeLmAGNsX27bvycReLgCraataEQApcBtxQRRh11D8JELCAyCtxnVsxCj2sZ556biwMfNP",
     "status": "settled"
    },
    {
     "id": "tx:4WzvPEfFREXeDxqPK1UozSDFuuDP4ZhUhPNBsh5YfwErECq42C192t9ALmBZa5yyHZHdWKMNsmTVJL986S6ecQ6A:0",
     "at": "2025-12-01T11:54:38.000Z",
     "kind": "send",
     "direction": "out",
     "amount": {
      "amount": "30000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": "FR5pWwinRBn35GNhg7bsvw8Q13kRept2pm561DwZCQzT"
     },
     "connectionId": null,
     "signature": "4WzvPEfFREXeDxqPK1UozSDFuuDP4ZhUhPNBsh5YfwErECq42C192t9ALmBZa5yyHZHdWKMNsmTVJL986S6ecQ6A",
     "status": "settled"
    }
   ],
   "next": null
  },
  "page_with_next": {
   "items": [
    {
     "id": "tx:2hxGyn4y9Mjkii76BqmxVoNYbTs3tw97bmtZRXnDoZPAw7VZTWhhk1aV11DtFgYGVibPaty4PQLHVLaKrT24NxGU:0",
     "at": "2025-12-01T11:54:45.000Z",
     "kind": "carry",
     "direction": "out",
     "amount": {
      "amount": "1200",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": null
     },
     "connectionId": null,
     "signature": "2hxGyn4y9Mjkii76BqmxVoNYbTs3tw97bmtZRXnDoZPAw7VZTWhhk1aV11DtFgYGVibPaty4PQLHVLaKrT24NxGU",
     "status": "settled"
    },
    {
     "id": "tx:2gnkmWXXvJ5iqizCGVQxXWT4vr4k7yEUg9CNom4kMmHTCAq1gr99sh9XQCpXrzVrRy7h4UURVxp2xysg6sxdmttT:0",
     "at": "2025-12-01T11:54:44.000Z",
     "kind": "agent_payment",
     "direction": "out",
     "amount": {
      "amount": "10000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": "api.weather-seller.example",
      "name": null,
      "address": "FR5pWwinRBn35GNhg7bsvw8Q13kRept2pm561DwZCQzT"
     },
     "connectionId": "link-token-activity-0001",
     "signature": "2gnkmWXXvJ5iqizCGVQxXWT4vr4k7yEUg9CNom4kMmHTCAq1gr99sh9XQCpXrzVrRy7h4UURVxp2xysg6sxdmttT",
     "status": "settled"
    }
   ],
   "next": "eyJhIjoxNzY0NTkwMDg0MDAwLCJpIjoidHg6Mmdua21XWFh2SjVpcWl6Q0dWUXhYV1Q0dnI0azd5RVVnOUNOb200a01tSFRDQXExZ3I5OXNoOVhRQ3BYcnpWclJ5N2g0VVVSVnhwMnh5c2c2c3hkbXR0VCIsInMiOiI4NCIsImciOiIyZ25rbVdYWHZKNWlxaXpDR1ZReFhXVDR2cjRrN3lFVWc5Q05vbTRrTW1IVENBcTFncjk5c2g5WFFDcFhyelZyUnk3aDRVVVJWeHAyeHlzZzZzeGRtdHRUIn0"
  },
  "page_2": {
   "items": [
    {
     "id": "tx:2fdEZEz6hERgxjsJM93xZDXbGEGSM1KqkWWCBzMGuyBjTEATvBac1NiZoQRBUJTSNDdzY3yncXHnSdB2MJuDAqWS:0",
     "at": "2025-12-01T11:54:43.000Z",
     "kind": "tab_payment",
     "direction": "out",
     "amount": {
      "amount": "75000",
      "mint": "AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene",
      "decimals": 6,
      "symbol": "USDC",
      "name": null,
      "verified": false
     },
     "counterparty": {
      "host": null,
      "name": null,
      "address": "AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9"
     },
     "connectionId": null,
     "signature": "2fdEZEz6hERgxjsJM93xZDXbGEGSM1KqkWWCBzMGuyBjTEATvBac1NiZoQRBUJTSNDdzY3yncXHnSdB2MJuDAqWS",
     "status": "settled"
    }
   ],
   "next": "eyJhIjoxNzY0NTkwMDgzMDAwLCJpIjoidHg6MmZkRVpFejZoRVJneGpzSk05M3haRFhiR0VHU00xS3FrV1dDQnpNR3V5QmpURUFUdkJhYzFOaVpvUVJCVUpUU05EZHpZM3luY1hIblNkQjJNSnVEQXFXUyIsInMiOiI4MyIsImciOiIyZmRFWkV6NmhFUmd4anNKTTkzeFpEWGJHRUdTTTFLcWtXV0NCek1HdXlCalRFQVR2QmFjMU5pWm9RUkJVSlRTTkRkelkzeW5jWEhuU2RCMk1KdURBcVdTIn0"
  }
 },
 "balances": {
  "wallet": "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  "slot": 412,
  "commitment": "finalized",
  "sol": {
   "lamports": "9109440",
   "total": "10000000"
  },
  "tokens": [
   {
    "mint": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    "symbol": "USDC",
    "tokenAccount": "GZ7mG9QY6fy5d1kkZQZrBbW3o9mX9Gq3a7kCN2qvmPpQ",
    "decimals": 6,
    "amount": "2500000"
   }
  ],
  "observedAt": "2026-12-01T08:00:00.000Z",
  "holdings": [
   {
    "amount": {
     "amount": "2500000",
     "mint": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
     "decimals": 6,
     "symbol": "USDC",
     "name": "USD Coin",
     "verified": true
    },
    "displayAmount": "2.5",
    "priceUsd": "1",
    "valueUsd": "2.5",
    "priceSource": "account-chain-stable",
    "assetClass": "token",
    "tokenAccount": "GZ7mG9QY6fy5d1kkZQZrBbW3o9mX9Gq3a7kCN2qvmPpQ"
   },
   {
    "amount": {
     "amount": "10000000",
     "mint": "SOL",
     "decimals": 9,
     "symbol": "SOL",
     "name": "Solana",
     "verified": true
    },
    "displayAmount": "0.01",
    "priceUsd": "150",
    "valueUsd": "1.5",
    "priceSource": "jupiter-price-v3",
    "assetClass": "token",
    "tokenAccount": null
   },
   {
    "amount": {
     "amount": "7",
     "mint": "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
     "decimals": 0,
     "symbol": null,
     "name": null,
     "verified": false
    },
    "displayAmount": "7",
    "priceUsd": null,
    "valueUsd": null,
    "priceSource": null,
    "assetClass": "token",
    "tokenAccount": "HzYxBVW7Bv5y5gTt3gk2nr5S8Q8i5kS6ZkV3UQTQ1o7c"
   }
  ],
  "totalUsd": null,
  "pricedTotalUsd": "4",
  "unpricedHoldings": 1
 },
 "portfolioHistory": {
  "schemaVersion": 1,
  "walletAddress": "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  "period": "1W",
  "observedAt": "2026-12-01T08:05:00.000Z",
  "status": "complete",
  "coverage": {
   "startAt": "2026-11-24T08:05:00.000Z",
   "endAt": "2026-12-01T08:05:00.000Z",
   "historyComplete": true,
   "source": "solana-transaction-balances+alchemy-prices",
   "transactionCount": 1,
   "discoveryScope": "account-wallet-and-token-accounts"
  },
  "points": [
   {
    "at": "2026-11-24T08:05:00.000Z",
    "valueUsd": "0",
    "pricedValueUsd": "0",
    "holdings": []
   },
   {
    "at": "2026-11-29T08:00:00.000Z",
    "valueUsd": "0",
    "pricedValueUsd": "0",
    "holdings": []
   },
   {
    "at": "2026-11-29T08:05:00.000Z",
    "valueUsd": "2.5",
    "pricedValueUsd": "2.5",
    "holdings": [
     {
      "mint": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "symbol": "USDC",
      "quantity": "2.5",
      "priceUsd": "1",
      "priceQuantityUnit": "raw-decimals",
      "valueUsd": "2.5"
     }
    ]
   },
   {
    "at": "2026-12-01T08:05:00.000Z",
    "valueUsd": "2.5",
    "pricedValueUsd": "2.5",
    "holdings": [
     {
      "mint": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "symbol": "USDC",
      "quantity": "2.5",
      "priceUsd": "1",
      "priceQuantityUnit": "raw-decimals",
      "valueUsd": "2.5"
     }
    ]
   }
  ],
  "performance": {
   "status": "unavailable",
   "changeUsd": "2.5",
   "reason": "unclassified_transfers"
  }
 },
 "portfolioHistoryPartial": {
  "schemaVersion": 1,
  "walletAddress": "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  "period": "1D",
  "observedAt": "2026-12-01T08:05:00.000Z",
  "status": "partial",
  "coverage": {
   "startAt": "2026-12-01T07:00:00.000Z",
   "endAt": "2026-12-01T07:30:00.000Z",
   "historyComplete": false,
   "reason": "history_source_unavailable",
   "source": "account-balance-snapshots+prices",
   "transactionCount": 0,
   "discoveryScope": "account-wallet-and-token-accounts"
  },
  "points": [
   {
    "at": "2026-12-01T07:00:00.000Z",
    "valueUsd": null,
    "pricedValueUsd": "1",
    "holdings": [
     {
      "mint": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "symbol": "USDC",
      "quantity": "1",
      "priceUsd": "1",
      "valueUsd": "1"
     }
    ]
   },
   {
    "at": "2026-12-01T07:30:00.000Z",
    "valueUsd": null,
    "pricedValueUsd": "2.5",
    "holdings": [
     {
      "mint": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "symbol": "USDC",
      "quantity": "2.5",
      "priceUsd": "1",
      "valueUsd": "2.5"
     }
    ]
   }
  ],
  "performance": {
   "status": "unavailable",
   "reason": "incomplete_transaction_history"
  }
 }
};
