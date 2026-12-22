/**
 * Transactions on record (docs/DEPLOYMENTS.md): what `npm run proof` reads
 * back, and what `npm run demo` points to when testnet cannot run the flow.
 */

/**
 * Testnet. The first four are one run of `npm run demo` on 22 Dec 2026, so
 * the keeper's key is that run's throwaway one: the key its recorded pass
 * names. `secondSwapRefused` is a keeper's transaction that the swap guard
 * refused on the ledger. `plan` is one camp with a daily plan and dip buying:
 * its pass, both buys and a third the spending limit refused on the ledger,
 * all by the keeper key the pass names. `change` is a weekly plan that bought
 * and was then changed to a daily one.
 */
export const RECORDED = {
  campDeploy: "0583de3afa762875003c2a11c8afe05811628cf0506f74f1131d6bd75727eb4c",
  ownerGrant: "b616870fb7012516dc3cf2c0ce10a62f8f8f36e944a8abc3bcc9b9b6451a5ac0",
  keeperBuy: "6d3e2880032d00f6e8017fca02ecab4655c7900b905fc32bfe942126a436349f",
  ownerTakeOut: "8cb20f280ec59b40a876bf05f8d2a7e06ca902bcf0db833e58f1c93b5ddbedbb",
  secondSwapRefused: "97eadfcf818c1af9222ff66d092693914183522d030a5fab0d0c78be4aa5aa11",
  plan: {
    grant: "99649092a73861cbae736050b39eb73ab3c895fd025f630151a6edc326f6118f",
    regular: "225779e00e27a3b9440c4b4e4e4b5e13dbe680d301e90a272c3d723c21f36acb",
    dip: "c8195def1050d49cdb99f243d4732b4616a8d619c06dc73a6fccd77048aca116",
    thirdRefused: "bfc9967c2b41207f62b91d44d964212424517f7e1d9dd6002de3dde54f79ce21",
  },
  change: "b885c642fb1ff4599b4f1d09e43d36dbe33ff9f40578eba527096a294243c8d8",
};

/** Mainnet, 22 Dec 2026: the project's own camp and what the docs say of it, in base units. */
export const MAINNET_RECORDED = {
  camp: "CDFSYSSRFZHJH5H3YVRXVV4KZQWLSUT2WOZD6YG5AMD5NA2VFUIGGDDD",
  pass: "0c6367e645a3f015d737b104307cf9807d985c5430b73a7d9f4ff3c41d09a56d",
  buy: "53457c2578ef9162793da77e3e00f7ab41d568fd11f87312e774593ee46281a3",
  takeOut: "4047395d2c24a912388b39e3dcb5f47df5df351a87be4280c0958294d45a310e",
  /** The USDC the keeper buy spent. */
  usdc: 14_314_710n,
  /** The USTRY it bought; the take-out moved all of it. */
  ustry: 13_177_943n,
};
