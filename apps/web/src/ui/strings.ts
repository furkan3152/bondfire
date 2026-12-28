/** UI strings, English only. The scene carries most of the meaning. */
import type { KeeperMode } from "./practice.ts";

declare const __NETWORK__: "testnet" | "mainnet";
const PRACTICE_SITE = __NETWORK__ === "testnet";

/** Said only on the practice site; left out of a mainnet build, which never shows them. */
const PRACTICE_STRINGS = {
  practiceHint: "free test money",
  practice: "Get started",
  /** Testnet: what the app really carries in, once (packages/core TESTNET_CONVERT_MAX). */
  aboveFirstTest: (n: string, max: string) =>
    `On this practice site, up to $${max} of the XLM above ${n} becomes USDC in your account, once; the rest waits in your entry wallet.`,
  /** Testnet's rent price is its own and can be hundreds of times mainnet's (docs/COSTS.md). */
  testFees: "Fees on the test network can be much higher than that; the free test money is plenty.",
  /** Testnet, once the camp exists: nothing more is carried in automatically. */
  laterXlmTest:
    "On this practice site money moves into your account once; XLM you add now waits in your entry wallet.",
  testFuel: "Get free test money",
  friendbot: "Free play money from Stellar's test faucet, instead of an exchange.",
  /** The funding details, folded away on the practice site, where the button above is enough. */
  woodDetails: "How the XLM is used",
  otherWays: "Or send XLM or USDC yourself",
  practiceLabel: "Practice",
  runKeeper: "Run the bot now",
  buyByRule: "Buy by rule now",
  rogue: "Hacked bot",
  /** The button says what it does; the toast keeps the short name. */
  rogueTry: "Pretend the bot is hacked",
  refused: "refused",
  /** Said once under the five lines, when all five were refused. */
  rogueHow:
    "5 of 5 refused. Signed with the bot's real key and checked against the live contracts, not submitted.",
  notRun: "Not run: the account's balance cannot cover it",
  notRunWhy:
    "Not run means the account's balance cannot cover the request, so the plan is never reached. With bonds and USDC in your account (a $5 or $10 plan, after the bot's first buy) all five run.",
  sendAwayBySpendingLimit:
    "The allowance of this period is spent, so the spending limit refused the send first. While allowance remains, the swap guard refuses the same send (#5202 WrongAccount): npm run demo shows it, as does a new practice account before its first buy.",
  /** Which of the camp's controls refused a rogue request (packages/practice rogue.ts). */
  refusedBy: {
    "spending limit": "by the spending limit",
    "swap guard": "by the swap guard",
    "camp rules": "by the account's rules",
    other: "by another check",
  },
  askingFriendbot: "The test faucet is sending XLM…",
  keeperRunning: "The bot is deciding and buying, up to 40 seconds…",
  simulating: "Trying five ways to misuse the key…",
  woodComing: "Your money is on its way in, about 20 seconds. The bot can buy once it is there.",
  /** Refusals of the practice service (packages/practice), by their `error` code. */
  practiceErrors: {
    camp: "This is not an account address. Nothing was run.",
    not_a_camp:
      "The practice service does not know this account. It runs only accounts made on this network.",
    no_model_wait:
      "Buy by rule now follows only a run in which the model chose to wait. Run the bot first.",
    practice_request:
      "Buy by rule now follows only a run in which the model chose to wait. Run the bot first.",
    camp_has_no_published_keeper: "This test needs a plan for the hosted bot.",
    /** The 409 above when the pass names the published keeper but has not started yet. */
    not_yet_valid:
      "This test needs a plan in force. This plan has not started yet: its start date is above.",
    expired: "This test needs a plan in force. This plan has ended: renew it.",
    rate_limited: "Too many practice requests from here. Try again in a minute.",
    busy: "The practice bot is busy with other accounts. Try again in a minute.",
  } as Record<string, string>,
  /** The pass's price limit is taken from the practice pool's target, so the pool must be at it. */
  poolOffTarget: PRACTICE_SITE
    ? "The practice pool is not back at its usual price yet. Nothing was signed. Try again in a minute."
    : "",
  poolPriceUnknown: PRACTICE_SITE
    ? "The practice service did not answer with a price. Nothing was signed. Try again in a minute."
    : "",
  practiceRefused: "The practice service refused this request. Nothing was run.",
  practiceFailed: "The practice service failed. Check the account before trying again.",
  practiceUnreachable: "Can't reach the practice service. Check the account before trying again.",
  practiceUnreadable:
    "The practice service sent a reply this page can't read. Check the account before trying again.",
  step1Test: (max: string) =>
    `Send XLM from your exchange to your entry wallet. On this practice site up to $${max} of it becomes USDC and moves into your account, once. The entry wallet is not post-quantum: money waits there on its way in and out.`,
  fineTestnet:
    "On this practice site the bond is pUSTRY, a practice stand-in made by this project; USTRY is the mainnet asset.",
  dipPractice: "Here its worth is the practice pool's target price.",
  notRefused: "Not refused",
  /** Not-run requests are counted apart: they never reached the pass, so they are not passes. */
  rogueSummary: (c: { refused: number; notRefused: number; notRun: number }) =>
    [
      `Hacked bot: ${String(c.refused)} refused`,
      ...(c.notRefused > 0 ? [`${String(c.notRefused)} NOT refused`] : []),
      ...(c.notRun > 0
        ? [`${String(c.notRun)} not run: the account's balance cannot cover them yet`]
        : []),
    ].join(", "),
  standInsLine: (ustry: string) =>
    `${ustry}, made by this project, and a labelled testnet Aquarius pool. USTRY is the mainnet asset.`,
  noMainnetIds:
    "The mainnet contracts are listed in docs/DEPLOYMENTS.md; this is the practice site.",
  networkTest: "Stellar testnet. Play money: nothing here has value.",
  /** The gift page's wallet kit is only on the practice site: the origin of a mainnet build holds owner keys. */
  connect: "Connect a wallet",
  opening: "Opening wallets…",
  waitingWallet: "Waiting for your wallet…",
  cancel: "Cancel",
  wallets: "Wallets",
  testedCi: "Tested in CI (testnet)",
  notTested: "Not tested by us",
  noWalletTested: "No gift-page wallet is tested in CI yet.",
  amountUsdc: "Amount in USDC",
};

export const STRINGS = {
  ...(PRACTICE_SITE ? PRACTICE_STRINGS : ({} as typeof PRACTICE_STRINGS)),
  /** The desk: its head, the plan and the log. */
  myAccount: "My account",
  myPlan: "My plan",
  botBuys: "The bot buys",
  highestPrice: "Highest price",
  perBond: (p: string) => `$${p} a bond`,
  nextBuyRow: "Next buy",
  nextRunRow: "The bot's next run",
  ends: "Ends",
  endedRow: "Ended",
  noPlanYet: "No plan yet. The bot buys nothing.",
  campLog: "Camp log",
  botBought: "The bot bought",
  more: "More",
  beforeStart: "Before you start",
  tagline: "A little into US Treasuries, every week.",
  /** The story in two lines under the tagline (README: the owner key and the keeper's limit). */
  story1: "A bot buys for you.",
  story2: "Only you can take money out, with two post-quantum keys.",
  light: "Get started",
  realMoney: "Real money.",
  /** The real-money screen before a camp is made (realmoney.tsx). */
  realMoneyRisks: "New and not audited: use small amounts only.",
  realMoneyCap: (cap: string) => `The app carries at most $${cap} into an account for now.`,
  realMoneyWho: "USTRY is only for eligible persons outside the U.S.",
  realMoneyIssuer: "Etherfuse issues USTRY and can freeze it or take it back.",
  risk1: "USTRY is issued by Etherfuse. They can freeze or take back tokens.",
  risk2: "Its price can change. This is not a bank account.",
  risk3: "New and not audited.",
  risk4: "A PIN stops a borrowed phone, not malware.",
  understand: "I understand · not a U.S. person, not in a sanctioned country",
  saveKey: "Save your key",
  stepOf: (n: number) => `Step ${String(n)} of 3`,
  saveKey1: "This file is your only backup. Lose it and nobody can open this account.",
  /** Why the copy on the device does not count (Safari clears script-made storage after 7 days). */
  deviceCopy:
    "A browser, Safari above all, can delete the copy on this device after a week without a visit.",
  saveKey2: "Never share this file or paste its contents into another app.",
  saveFile: "Save file",
  back: "Back",
  saveAgain: "Save the key file again",
  savedAgain: "Look for the file in your downloads and keep it somewhere safe.",
  otherSite: PRACTICE_SITE ? "Real money" : "Play money",
  otherSiteHint: PRACTICE_SITE
    ? "Go to the app on Stellar mainnet, with real money"
    : "Try the same app on testnet, with play money",
  feedback: "Feedback",
  tellUs: "Tell us what you think",
  /** `navigator.storage.persist()` said no. */
  notKept: "This browser may delete its copy of your key. Keep the key file safe.",
  openKey: "Open your saved key",
  openKeyHint: "Choose the file you just saved. This checks it really opens your account.",
  otherCamp: "This file is for another account.",
  notAKey: "This is not a Bondfire key file.",
  otherNetwork: PRACTICE_SITE
    ? "This key is for the real-money site (mainnet), not for this practice site. Keep the file safe."
    : "This key is for the practice site (testnet), not for real money. Keep the file for that site.",
  damagedKey: "This key file is damaged: its 24 words do not check. Use another copy.",
  otherDeployment: "This key file is for another Bondfire deployment.",
  campExists:
    "This browser already holds an account. Open it with its PIN, or restore from its key file.",
  replaceCamp: (incoming: string, stored: string | null) =>
    `This file opens another account (entry ${incoming}). The account on this browser${stored === null ? "" : ` (entry ${stored})`} will be replaced here; keep its key file. Replace it?`,
  sackActions: "Sell, move or send",
  setPin: "Set a 6-digit PIN",
  pinHint: "A PIN stops a borrowed phone, not malware.",
  enterPin: "Enter your PIN",
  wrongPin: "Wrong PIN.",
  openWithKey: "Open with saved key",
  keyRestored: "Key restored.",
  addWood: "Add money",
  pass: "Plan",
  takeOut: "Take out",
  bonds: "bonds",
  nextBuy: "next buy",
  nextRun: "the bot's next run",
  noPass: "no plan yet",
  needWood: "add money",
  moneyLands: "when your money lands",
  accountFull: "none: your account is full",
  needWoodBefore: (d: string) => `add money before ${d}`,
  navUnavailable: "NAV unavailable",
  sendAtLeast: (n: string) => `Send at least ${n} XLM from your exchange. No memo needed.`,
  /** What the first N XLM pay for, and what stays (packages/core fundingMinimum). */
  firstXlm: (n: string, keeps: string) =>
    `The first ${n} XLM set up the account: ${keeps} XLM stay in your entry wallet for Stellar's reserve and fees; the rest pays for making the account and its first plan.`,
  /** Mainnet: the camp limit as a number (packages/core CAMP_CAP). */
  aboveFirst: (cap: string) =>
    `XLM above that becomes USDC in your account, up to $${cap}; more waits in your entry wallet as XLM, whose price moves.`,
  /** Mainnet, once the camp exists: what a new deposit does. */
  laterXlm: (cap: string) =>
    `XLM you add now becomes USDC in your account, up to the account limit of $${cap}; more waits in your entry wallet as XLM, whose price moves.`,
  /** The camp address takes USDC only; anything else is not shown, and the app does not take it out. */
  usdcOnlyHere:
    "Send USDC only. XLM or other tokens sent to this address are not shown here; npm run exit recovers XLM.",
  entryNotPq: "Entry wallet: not post-quantum. Money waits there on its way in and out.",
  copy: "Copy",
  copied: "Copied",
  waitingXlm: "Waiting for XLM…",
  received: (x: string, y: string) => `Received ${x} XLM. Send at least ${y} more.`,
  otherWallets: "Other wallets",
  checkEnds: (a: string, b: string) => `Check the first and last 4 characters: ${a} … ${b}.`,
  varial: "Varial (formerly Freighter) can send to an account address (read in its source).",
  keeperMayBuy: "The bot may buy bonds",
  howOften: "How often",
  everyDay: "Daily",
  everyWeek: "Weekly",
  everyMonth: "Monthly",
  howMuch: "How much each time",
  otherAmount: "Other",
  otherAmountLabel: "Whole dollars",
  amountBounds: (min: string, max: string) => `A whole number from $${min} to $${max}.`,
  dip: "Buy the dip",
  /** What the switch does (packages/keeper: the second buy of a period). */
  dipHow: "Buys once more when the pool sells the bond for less than it is worth.",
  /** The chain cannot tell a dip buy from a regular one (vault module docs). */
  dipChain: "The chain limits the total; it can't check for a dip.",
  endsOn: "Ends",
  moreOptions: "More options",
  /** When the chain lets the first buy of this pass happen (packages/core firstPossibleBuy). */
  buyNow: (first: boolean) => `${first ? "First" : "Next"} buy: can come at the bot's next run.`,
  buyFrom: (first: boolean, d: string) => `${first ? "First" : "Next"} buy: not before ${d}.`,
  firstBuyWhy: "A plan with another period waits, counted from the bot's last buy.",
  /** Another period after a buy: the pass runs shorter than it waits (vault: same terms keep the start). */
  mostlyWaits: (from: string, to: string) =>
    `No buys until ${from}, and this plan ends ${to}. You can renew it any day before that; renewing does not restart the wait.`,
  capChanged: (p: string) =>
    `The price went up: the plan would now pay at most $${p} a bond. Nothing was signed. Check it and hold again.`,
  firstBuyReading: "Checking the earliest buy date…",
  firstBuyUnknown: "Can't read when this plan could buy. Nothing is signed until it can be read.",
  noEndLeft: "No end date is late enough for a buy.",
  nextBuyOrDip: (d: string) => `Next buy: not before ${d}, or sooner on a dip.`,
  firstBuyMoved:
    "The bot has just bought, so the dates changed. Nothing was signed. Check them and hold again.",
  monthly: "A plan runs at most 31 days, so a monthly plan needs your signature once a month.",
  passNow: "Your plan now",
  passNext: "Renew or change it",
  /** The pass's ceiling follows the lower of the pool's price and the NAV (packages/core passCeiling). */
  poolOff:
    "The pool's price is more than 2% away from the bond's NAV. Your price cap follows the lower one; you can also wait.",
  poolNoNav: "The bond's NAV can't be read now, so the pool's price could not be compared with it.",
  upTo: (usd: string, period: "day" | "week" | "month") =>
    `Up to $${usd} a ${period}${period === "month" ? " (30 days)" : ""}`,
  andOneMore: (each: string, usd: string) => `${each}, and one more $${usd} on a dip`,
  paysAtMost: (p: string) => `Pays at most $${p} a bond`,
  /** Before signing: the ceiling beside the pool's price now, so the two can be compared. */
  paysAtMostNow: (p: string, now: string) => `At most $${p} a bond (now $${now})`,
  until: (d: string) => `Until ${d}`,
  /** The same after the plan, on its line. */
  untilToo: (d: string) => `, until ${d}`,
  cantWithdraw: "Can't withdraw or send.",
  /** Who decides on the service's keeper runs, from /healthz (practice.ts `readKeeperMode`). */
  keeperMode: (m: KeeperMode) =>
    m.model
      ? `The bot asks ${m.id ?? "a model"}, inside this plan.`
      : m.keySet
        ? "The bot follows a fixed rule (today's model calls are used up)."
        : "The bot follows a fixed rule.",
  holdToSign: "Hold to sign",
  keepHolding: "Keep holding…",
  renew: "Hold to renew",
  sendHome: "Hold to stop the bot",
  /** The hosted keeper is switched off, or its fee account cannot pay (/healthz `buying`). */
  keeperPaused: "The hosted bot is not buying now.",
  keeperPausedShort: "the bot is paused",
  sentHome: "The bot is stopped. It can no longer buy.",
  sendHomeTitle: "Stop the bot",
  holdToSend: "Hold to send to exchange",
  notYetUntil: (d: string) => `the plan starts ${d}`,
  saleUnknown: "The sale's result is not known yet. Check your entry wallet before selling again.",
  passStarts: (d: string) => `Starts ${d}`,
  passEnded: (d: string) => `Ended ${d}. Renew to let the bot buy again.`,
  passEndedShort: "plan ended",
  passStartsShort: (d: string) => `${d}, when the plan starts`,
  /** A pass signed after a buy waits, counted from that buy (swap guard `not_before`). */
  newPassWaits: (d: string) => `If you stop the bot, a new plan can buy from ${d} at the earliest.`,
  /** Home: the plan, and what the wood in camp is enough for. */
  lasts: (usd: string, n: number) => `$${usd} lasts ${String(n)} more ${n === 1 ? "buy" : "buys"}`,
  /** Less than one whole buy is left, and still enough for a smaller one. */
  lastsSmaller: (usd: string) => `$${usd} is enough for one smaller buy`,
  /** Home: the pass ends within days. */
  endsSoon: (d: string) => `Your plan ends ${d}. Renew it`,
  endedRenew: "Your plan has ended. Renew it",
  afterRenewal: (d: string) => `${d}, after you renew the plan`,
  orOnDip: (d: string) => `${d}, or sooner on a dip`,
  readingPrice: "Reading the price…",
  leavesCamp: (b: string) => `Leaves your account: ${b} bonds`,
  soldAtLeast: (u: string) => `Sold for at least $${u}`,
  fuelLeaves: (u: string) => `USDC leaves your account: $${u}`,
  /** The issuer froze an asset: it cannot leave, and the other one still can. */
  bondsFrozen: (b: string) => `The issuer froze your bonds: ${b} stay in your account for now.`,
  usdcFrozen: (u: string) => `The issuer froze this USDC: $${u} stays in your account for now.`,
  twoSignatures: "Bonds and USDC leave separately: two signatures.",
  nothingToTakeOut: "Nothing to take out.",
  noSaleWithoutTap: "NAV unavailable. Nothing is sold without your tap.",
  belowMinimum: (bond: string) => `Price below your minimum. Kept as ${bond}.`,
  holdToSell: (u: string) => `Hold to sell at $${u}`,
  /** Bonds in the entry wallet against the NAV, and what the owner should know before selling. */
  bondsWorth: (u: string) => `Worth about $${u} at the bond's NAV.`,
  offerBelowNav: "This price is more than 2% below that. You can also wait.",
  offerNoNav: "The bond's NAV can't be read now, so this price could not be compared with it.",
  offerUnread: "One market could not be read, so a better price may exist. You can also wait.",
  noOffer: "No price for these bonds right now.",
  asBond: (bond: string) => `As ${bond}`,
  leavesAs: "Leaves the account as",
  reachesAs: "Reaches the exchange as",
  /** Folded before signing; the signing sheet shows every line again. */
  whereItGoes: "Where the money goes, line by line",
  toExchange: "To exchange",
  exchangeAddress: "Exchange address",
  memo: "Memo",
  noMemo: "My exchange gives no memo",
  memoWarn: "Exchanges need the memo. Without it the money can be lost.",
  asXlm: "As XLM",
  asUsdc: "As USDC",
  usdcOnly: "Only if your exchange accepts USDC on Stellar.",
  viaEntry:
    "Between the account and your exchange, money passes through your entry wallet (not post-quantum).",
  inEntry: "In your entry wallet · not post-quantum",
  /** After a take-out: the account is empty and the money waits one step further on. */
  inEntryNow: (u: string) =>
    `$${u} USDC is in your entry wallet. It has left your account and is not at an exchange yet.`,
  /** The end of a take-out that was not sent on: where the money is, and the next step. */
  inEntryNext:
    "Your money is in your entry wallet now, not at an exchange. To send it on, tick To exchange here and enter your exchange's address.",
  sendToExchange: "Send to exchange",
  sendFailedKept: "Not sent to the exchange: the money is in your entry wallet.",
  /** Bonds in the entry wallet (taken out and not sold). */
  entryBonds: (b: string, bond: string) => `In your entry wallet: ${b} bonds (${bond})`,
  moveBack: "Move back into your account",
  movedBack: (b: string) => `${b} bonds moved back into your account.`,
  keptWhere: (bond: string) =>
    `Kept as ${bond} in your entry wallet. Sell them or move them back into your account from Take out.`,
  bondsStay: "The bonds stay in your entry wallet; a send to an exchange never moves them.",
  /** What a send to an exchange moves (packages/core previewExchangeSend). */
  reachesXlm: (x: string) => `Reaches the exchange: about ${x} XLM, in one payment`,
  reachesBoth: (x: string, u: string) => `Reaches the exchange: ${x} XLM and $${u} USDC`,
  alsoFromEntry: (x: string, u: string) =>
    `Also leaves your entry wallet: ${x} XLM and $${u} USDC already there`,
  plusTakeOut: "Plus what this take-out brings, once it lands.",
  staysXlm: (x: string) => `Stays in your entry wallet: ${x} XLM for its reserve and fees`,
  /** `As XLM`: the conversion usually brings a little more than the payment counts on. */
  staysMargin: (x: string) =>
    `About ${x} XLM more stays there: the conversion's 2% price margin, yours to send later.`,
  staysMarginLater:
    "Up to 2% of the converted money also stays there as XLM: the conversion's price margin.",
  /** `As USDC`: what reached the exchange. */
  sentToExchange: (x: string, u: string, dest: string, memo: string | null) =>
    `Sent ${x} XLM and $${u} USDC to ${dest}${memo === null ? "" : `, memo ${memo}`}`,
  /** A memo sent as text (a leading zero, or not only digits), so the receipt says which kind. */
  memoText: (m: string) => `${m} (text)`,
  /** `As XLM`: the USDC was converted in the entry wallet, in the same transaction as the payment. */
  sentAsXlm: (x: string, u: string, dest: string, memo: string | null) =>
    `Sent ${x} XLM to ${dest}${memo === null ? "" : `, memo ${memo}`} ($${u} USDC converted to XLM first)`,
  convertedOnTheWay:
    "The USDC is converted to XLM in your entry wallet first; the exchange receives one XLM payment.",
  /** A send whose reply was lost, found on the ledger afterwards. */
  sentNoReply: (dest: string, memo: string | null) =>
    `Sent to ${dest}${memo === null ? "" : `, memo ${memo}`}. Stellar's answer was lost, but the send is on the ledger.`,
  sendMaybe:
    "The send may or may not have gone through. Check your entry wallet before sending again.",
  nothingToSend: "Nothing to send: the entry wallet keeps only its reserve.",
  priceChanged: (u: string) => `Price changed: now at least $${u}. Hold again.`,
  partlyDone: "Done so far, linked above. The rest did not happen.",
  sending: "Sending…",
  signing: "Signing…",
  readingCamp: "Reading the account…",
  doneCount: (n: number) => `Done: ${String(n)} ${n === 1 ? "transaction" : "transactions"}.`,
  doneLinked: (n: number) =>
    `Done: ${String(n)} ${n === 1 ? "transaction" : "transactions"}, linked above.`,
  stillWorking: "Still working. Your funds are safe.",
  cantReach: "Can't reach Stellar.",
  retry: "Retry",
  reload: "Reload",
  cantLoad: "Can't load this screen. Check your connection.",
  /** One sentence per failure (ui/errors.ts). */
  errors: {
    campEmpty: "The account is empty.",
    cantReach: "Can't reach Stellar.",
    cantReachSent: "Can't reach Stellar. Check the account in a minute before trying again.",
    wrongCamp:
      "The Stellar server gave a wrong address for this account. Send nothing now. Try again later.",
    xlmPrice: (reason: "unavailable" | "differs") =>
      `${reason === "unavailable" ? "The XLM price can't be checked with a second source right now." : "Two sources disagree on the XLM price."} Nothing was converted or sent: your money stays in your entry wallet.`,
    horizonBehind: "Stellar's servers are still catching up. Try again in a minute.",
    busy: "Stellar is busy. Nothing was sent. Try again in a few seconds.",
    notConfirmed: "Sent, not confirmed yet. Check the account before trying again.",
    failedOnChain: (code: number | null) =>
      `Stellar did not accept this${code === null ? "" : ` (#${String(code)})`}. This step moved nothing; only its fee was paid. Try again.`,
    poolMoved:
      "The pool changed while this was sent. Nothing moved; only the fee was paid. Try again.",
    priceMoved: "The pool price moved. Nothing was sent. Hold again.",
    clock: "Your device clock is wrong. Set it and try again. Nothing was sent.",
    tooLate: "Stellar refused it: it waited too long. Nothing was sent. Try again.",
    landed: "This was signed earlier and has landed.",
    waiting: (when: string) =>
      `An earlier signed request is still waiting until ${when}. Nothing new was signed.`,
    friendbotBusy: PRACTICE_SITE ? "Friendbot is busy. Try again in a minute." : "",
    friendbotDown: PRACTICE_SITE ? "Friendbot did not answer. Try again in a minute." : "",
    noCampHere: "This browser no longer holds the key. Open it with your saved key file.",
    otherWindow: "Another window is using this account. Reload. Nothing was sent.",
    noDestination: "This address does not exist on Stellar. Nothing was sent.",
    noTrust: "This address cannot receive USDC (no USDC trustline). Nothing was sent.",
    lineFull: "This address cannot hold that much USDC. Nothing was sent.",
    underfunded: "Not enough in the entry wallet. Nothing was sent.",
    refusedCode: (code: number) =>
      `Stellar refused this before sending (error #${String(code)}). Nothing was sent.`,
    refused: "Stellar refused the transaction. Nothing was sent.",
    unknown: "Something failed. Check the account before trying again.",
  },
  /** The camp could not be read again: the figures shown are from the last read. */
  updated: (m: number) =>
    `Can't reach Stellar. Last read ${m < 1 ? "just now" : `${String(m)} min ago`} · Retry`,
  menu: "Menu",
  proof: "Proof",
  riskMenu: "Risk",
  restore: "Restore",
  networkMenu: "Network",
  close: "Close",
  bought: (usd: string) => `The bot bought $${usd} of bonds.`,
  boughtDip: (usd: string) => `The bot bought $${usd} of bonds on a dip.`,
  /** After a buy over the NAV: the total counts bonds at NAV, the buy paid the pool. */
  overNavNote:
    "The bonds cost a little more than their official value (NAV), so the total went down a little.",
  ranNothing: "The bot did nothing for this account.",
  /** The model the service names on /healthz (`modelId`); without one, no name is claimed. */
  decidedModel: (id: string | null) => `Decided by: ${id ?? "the model"}`,
  /** The rule's cause in words; without a model there is none, and an unknown one shows none. */
  decidedRule: (cause: string | undefined) =>
    cause === undefined ? "Decided by: fixed rule" : `Decided by: fixed rule (${cause})`,
  /** Why the fixed rule decided (packages/keeper RuleCause), in words. */
  causes: {
    model_timeout: "model unavailable",
    log_unreachable: "model unavailable",
    budget: "model unavailable",
    model_invalid: "model answer refused",
    small_amount: "small amount",
    deadline: "USDC waited too long",
    practice_request: PRACTICE_SITE ? "you asked for it in practice" : "",
  } as Record<string, string>,
  waiting: "The bot is waiting.",
  noBuy: (why: string) => `No buy: ${why}.`,
  /** Why a keeper run skipped a camp (packages/keeper outcome reasons), in words. */
  skipReasons: {
    no_keeper: "no plan in force",
    other_agent: "the plan names another bot",
    expired: "the plan has ended",
    not_yet_valid: "the plan is not in force yet",
    bought_this_period: "this period's buy is already made",
    history_unclear: "the last buy is still being recorded; the next run looks again",
    no_dip: "the regular buy is made, and the pool's price is not low enough for a second one",
    below_min_buy: "less than $1 of USDC or of this plan's limit is left",
    rpc_error: "Stellar could not be read; the next run tries again",
    run_budget: "this run's buys are used up; the next run goes on",
    price_above_cap: "price above your cap; nothing spent. Renew the plan to set a new cap",
    recheck_pending: "the model asked to look again later",
    grace:
      "the model could not be asked or did not answer; the fixed rule waits up to a day for it",
    buy_outcome_unknown: "the result of the buy is not known yet; the next run checks",
    buy_failed: "the buy failed; nothing spent",
    pool_wasm_changed: "the pool's code changed; no buys until it is checked",
    pool_swap_killed: "the pool has stopped swaps",
    price_above_nav: "the pool asks over 1% more than the bond's NAV; nothing spent",
    nav_stale: "there is no fresh NAV to compare the pool's price with; nothing spent",
    camp_mismatch: "the account or its plan does not match this site's contracts; nothing spent",
    already_bought: "the bot has just bought for this account",
  } as Record<string, string>,
  signLines: "You are signing",
  fee: "Fee: from your entry wallet",
  planLines:
    "These lines are what you take out; each transfer out of the account is built from it.",
  deploying: "Making your account…",
  campMade: "Your account is ready.",
  granted: "Plan signed (2 post-quantum signatures).",
  swept: "The money is in your account.",
  sweeping: "Moving money into your account…",
  overCap: "Over the account limit. Kept in your entry wallet.",
  addXlm: "Add XLM to your entry wallet.",
  /** A key file opened while the app deploys or carries wood in. */
  restoreWait: "The app is moving money now. Open the key file when it is done.",
  heldFor: (usd: string) => `Held for take-out: $${usd}`,
  moveIntoCamp: (usd: string) => `Move $${usd} into your account`,
  lastBuyLabel: "The bot's last buy",
  unfinished: "What is unfinished",
  howTitle: "How it works",
  /** The three steps in short; the longer words are folded under each. */
  step1Short: PRACTICE_SITE
    ? "Take free test money here, or send XLM from your exchange."
    : "Send XLM from your exchange. It becomes USDC in your account.",
  step2Short:
    "Daily, weekly or monthly, how much, a price cap and an end date. The bot can't withdraw or send.",
  step3Short: (bond: string) => `Sell for USDC or keep ${bond}. Only you can take money out.`,
  step1Title: "Add money",
  step1: (cap: string) =>
    `Send XLM from your exchange to your entry wallet. It becomes USDC and moves into your account, up to the account limit of $${cap}. The entry wallet is not post-quantum: money waits there on its way in and out.`,
  step2Title: "Sign a plan",
  step2: (bond: string) =>
    `You sign a plan: how often, how much, a price cap and an end date. The bot buys ${bond} bonds inside it, and the chain refuses everything else: it can't withdraw or send. Savings sit for years, so your own key is two post-quantum signatures, ML-DSA-65 and LMS.`,
  step3Title: "Take out",
  step3: (bond: string) =>
    `Sell for USDC or keep ${bond}. Between the account and your exchange, money passes through your entry wallet (not post-quantum).`,
  /** What a saver earns, with no figure and no promise. */
  earns:
    "What you earn is the change in a bond's price, which follows the US Treasuries behind it; it can rise or fall. Bondfire adds no return of its own.",
  source: "Source and proof:",
  /** The hosted keeper's decider, from /healthz; nothing is said when the reply does not say. */
  keeperHere: (m: KeeperMode) =>
    m.model
      ? `Here the bot asks ${m.id ?? "a model"}, inside the same limit.`
      : m.keySet
        ? "Here the bot runs its fixed rule today: the model's daily calls are used up."
        : "Here the bot runs its fixed rule: no model key is set on this service.",
  openInChrome: "Open in Chrome",
  openInBrowser:
    "Open this page in your browser to use an account. The key file you save there is your only backup.",
  openInSafari:
    "Open this page in Safari to use an account. The key file you save there is your only backup: Safari can delete its own copy after a week without a visit. Copy the address:",
  entryWallet: "Entry wallet",
  notPq: "not post-quantum",
  cantRead: "Can't read this request. Not signing.",
  toEntryWallet: (a: string) => `To your entry wallet ${a}`,
  goesTo: (a: string, memo: string | null) =>
    memo === null ? `Goes to exchange ${a}` : `Goes to exchange ${a}, memo ${memo}`,
  feeXlm: (x: string) => `Fee: at most ${x} XLM from your entry wallet`,
  /** The entry wallet's fee question (packages/core FEE_LIMIT). */
  feeHighTitle: "High network fee",
  feeHigh: (x: string) => `This step's network fee is up to ${x} XLM, from your entry wallet.`,
  feeHighWhy:
    "It is usually under 1 XLM. It can be this high when the contracts have not been used for a long time, or when Stellar's storage price rises. If you do not pay it, nothing is sent.",
  feeHighPay: (x: string) => `Hold to pay up to ${x} XLM`,
  notNow: "Not now",
  signedBoth: "Signed with both post-quantum keys: ML-DSA-65 and LMS.",
  keeperStops: "The bot stops buying.",
  change: "Hold to change",
  giftToast: (u: string) => `A friend added $${u}.`,
  away: (n: number) => `While you were away: ${String(n)} ${n === 1 ? "buy" : "buys"}.`,
  rejectedShort: "Rejected",
  onNextRun: "the bot's next run",
  noDecisionList: "Recent bot decisions with their signature check are not shown here yet.",
  noRegistryNames: "Stellar Registry names are not shown here yet.",
  checkAll: "Check the contracts and the claims below yourself:",
  inRepository: "in the repository",
  builtFrom: "this site is built from",
  proofLive: "This account",
  campLabel: "Account (its transactions)",
  ownerGroup: "Owner key: two post-quantum signatures",
  mldsaVerifier: "ML-DSA-65 verifier",
  lmsVerifier: "LMS verifier",
  checkAllMain: "Check the contracts below against this repository yourself:",
  ownerCheck:
    "npm run proof (section 2) reads a live account's owner rule: both signatures, 2 of 2.",
  keeperGroup: "The bot: buys only, inside limits the chain enforces",
  swapGuard: "Swap guard (buy only)",
  spendingLimit: "Spending limit (OpenZeppelin)",
  poolLabel: "Pool",
  passInForce: "This account's plan",
  keeperKey: "Bot key (sha256)",
  hostedKeeper: "Hosted bot",
  assetGroup: "The asset",
  buildGroup: "Built from this repository",
  factory: "Factory (makes accounts)",
  wasmSums: "Wasm sha256, as in wasm/SHA256SUMS",
  loopFinished: "Last run finished",
  loopUtc: (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`,
  loopNone: "No run has finished since the service last started.",
  loopRunning: "A run is going now.",
  loopFailed: "The run failed before it went through every account.",
  loopBought: "Accounts bought for",
  loopWaited: "Accounts where the bot waited",
  loopSkipped: (why: string) => `Skipped: ${why}`,
  loopOther: "another reason",
  buysLabel: "The bot's buys",
  spentLabel: "USDC spent by the bot",
  lastBuy: (n: number) => (n > 0 ? `ledger ${String(n)}` : "none yet"),
  leavesUsed: (n: number) => `Owner signatures used: ${String(n)} of 1,024`,
  receipts: "Receipts on this device (last 12)",
  noReceipts: "None yet.",
  navLine: "USTRY NAV on mainnet (RedStone)",
  notAudited: "Not audited.",
  restoreHint: "Open the key file you saved. One phone per account.",
  forgotPin:
    "Forgot your PIN? Open the key file you saved and set a new one. One phone per account.",
  showPin: "Show",
  hidePin: "Hide",
  networkMain: "Stellar mainnet. Real money.",
  loading: "Loading",
  inCamp: "in account",
  /** A gift whose sender wallet lacks the USDC (token error #10 or #13). */
  giftNoUsdc: "This wallet has no USDC, or not enough. Nothing was sent.",
  /** A gift that failed after its signed transaction was sent: it may have landed. */
  giftMaybeSent:
    "The gift may or may not have gone through. Check your wallet before sending again.",
  giftTitle: "Add money to this account",
  giftsFinal: "Gifts can't be undone.",
  checkingCamp: "Checking this account…",
  notACamp: "This link is not a Bondfire account. Nothing can be sent.",
  cantCheckCamp: "Can't check this account right now.",
  onItsWay: "The money is on its way.",
  seeTx: "See the transaction",
  nothingSent: "Nothing was sent.",
  fromWalletApp: PRACTICE_SITE ? "Or send from a wallet app" : "Send USDC from a wallet app",
  noExchange: "Exchanges can't send to an account. Use a wallet app.",
  campReceives: (c: string) => `The account receives USDC (${c}…).`,
  keeperRunningNow: "the bot is running now",
  noCampLink: "This gift link has no account address.",
};

export type T = typeof STRINGS;
