//! # Swap guard
//!
//! An OpenZeppelin `stellar-accounts` policy that limits a keeper (an agent
//! signer on a Bondfire vault) to one transaction shape:
//!
//! - a `pool.swap(vault, usdc_idx, ustry_idx, in_amount, out_min)` on one
//!   pinned pool, buying USTRY with USDC, with `in_amount` between
//!   [`MIN_BUY`] and the rule's per-buy maximum and `out_min` at or above the
//!   floor implied by the owner's price ceiling;
//! - paired, in the same ledger, with the `usdc.transfer(vault, pool,
//!   in_amount)` that the pool pulls under the vault's authorization;
//! - at most once per account in a ledger.
//!
//! The contexts the guard sees are the calls the agent signed, not the calls
//! that ran: the host checks an authorization entry once, when its root call
//! runs, and passes every call of the entry in pre-order, including nested
//! ones that never run. The last limit is what ties a payment to a swap that
//! ran. No transfer is accepted before a swap, so the first call accepted in
//! a ledger is the root of its entry: a `pool.swap` that is running and pulls
//! its payment or reverts everything, the guard's state included. The guard
//! then accepts that one payment and nothing else until the next ledger, so
//! a signed swap that never runs cannot open the way for a bare transfer.
//!
//! The vault installs the guard on two rules: the "buy" rule
//! (`CallContract(pool)`, role [`Role::Swap`]) and the "pay" rule
//! (`CallContract(usdc)`, role [`Role::Pay`]), which also carries the
//! OpenZeppelin spending-limit policy. One deployment serves every vault;
//! all state is keyed by `(account, rule_id)` or by account.
//!
//! The guard checks the `out_min` argument. That the pool honours it and
//! pays the vault is the pool's behaviour, stated in the threat model.
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractevent, contractimpl, contractmeta, panic_with_error,
    symbol_short, Address, Env, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
};

mod storage;

pub use storage::{GuardParams, GuardStats, Pending, Role, RuleConfig};

contractmeta!(key = "name", val = "bondfire-swap-guard");
contractmeta!(key = "binver", val = "0.1.0");

// ################## ERRORS ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GuardError {
    /// The context is not the one call this rule allows.
    NotAllowed = 5200,
    /// The call's arguments do not have the expected count or types.
    WrongArgs = 5201,
    /// The swap or transfer is not from (or to) the expected account.
    WrongAccount = 5202,
    /// The swap does not sell USDC for USTRY.
    WrongDirection = 5203,
    /// The amount is below `MIN_BUY` or above the rule's per-buy maximum.
    AmountOutOfRange = 5204,
    /// `out_min` is below the floor set by the price ceiling.
    MinOutTooLow = 5205,
    /// The swap comes before `not_before`.
    TooEarly = 5206,
    /// The transfer does not pay a swap accepted earlier in this ledger.
    UnpairedTransfer = 5207,
    /// A signer of the rule did not sign.
    MissingSigner = 5208,
    /// Checked arithmetic overflowed.
    MathOverflow = 5209,
    /// The guard is not installed on this rule.
    NotInstalled = 5210,
    /// The guard is already installed on this rule.
    AlreadyInstalled = 5211,
    /// The rule's context type is not a call to the pool or to USDC.
    WrongRuleType = 5212,
    /// Per-buy maximum, price ceiling or period is not positive, or the
    /// per-buy maximum is below `MIN_BUY`.
    InvalidTerms = 5213,
    /// A swap of this account was already accepted in this ledger.
    SwapInLedger = 5214,
}

// ################## CONSTANTS ##################

/// Smallest buy: 1 USDC (7 decimals).
pub const MIN_BUY: i128 = 10_000_000;
/// Scale of prices: USDC base units per whole USTRY.
pub const PRICE_SCALE: i128 = 10_000_000;

const DAY_IN_LEDGERS: u32 = 17280;
pub const GUARD_EXTEND_AMOUNT: u32 = 90 * DAY_IN_LEDGERS;
pub const GUARD_TTL_THRESHOLD: u32 = GUARD_EXTEND_AMOUNT - DAY_IN_LEDGERS;

// ################## EVENTS ##################

/// A keeper buy passed the guard: the swap and its payment were paired.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Buy {
    #[topic]
    pub account: Address,
    pub usdc_in: i128,
    pub out_min: i128,
}

pub fn emit_buy(e: &Env, account: &Address, usdc_in: i128, out_min: i128) {
    Buy {
        account: account.clone(),
        usdc_in,
        out_min,
    }
    .publish(e);
}

#[contract]
pub struct SwapGuard;

#[contractimpl]
impl Policy for SwapGuard {
    type AccountParams = GuardParams;

    /// Checks one context of a keeper transaction. Fails closed: any context
    /// that is not exactly the allowed call panics.
    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        let rule = storage::rule_or_panic(e, &smart_account, context_rule.id);
        require_all_signers(e, &context_rule, &authenticated_signers);
        let Context::Contract(call) = context else {
            panic_with_error!(e, GuardError::NotAllowed)
        };
        match rule.role {
            Role::Swap => enforce_swap(e, &smart_account, &rule, &call),
            Role::Pay => enforce_pay(e, &smart_account, &rule, &call),
        }
    }

    /// Installs the guard on a keeper rule. The role comes from the rule's
    /// context type. If the account ever bought, the rule only accepts swaps
    /// from `last_buy_ledger + period`, so a new grant cannot spend inside
    /// the window of an earlier one.
    fn install(e: &Env, params: GuardParams, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let role = match &context_rule.context_type {
            ContextRuleType::CallContract(c) if *c == params.pool => Role::Swap,
            ContextRuleType::CallContract(c) if *c == params.usdc => Role::Pay,
            _ => panic_with_error!(e, GuardError::WrongRuleType),
        };
        check_terms(e, params.per_buy_max, params.max_price);
        if params.period == 0 {
            panic_with_error!(e, GuardError::InvalidTerms);
        }
        if storage::get_rule(e, &smart_account, context_rule.id).is_some() {
            panic_with_error!(e, GuardError::AlreadyInstalled);
        }
        let stats = storage::get_stats(e, &smart_account);
        let not_before = if stats.buys > 0 {
            stats
                .last_buy_ledger
                .checked_add(params.period)
                .unwrap_or_else(|| panic_with_error!(e, GuardError::MathOverflow))
        } else {
            0
        };
        let rule = RuleConfig {
            role,
            pool: params.pool,
            usdc: params.usdc,
            usdc_idx: params.usdc_idx,
            ustry_idx: params.ustry_idx,
            per_buy_max: params.per_buy_max,
            max_price: params.max_price,
            not_before,
        };
        storage::set_rule(e, &smart_account, context_rule.id, &rule);
    }

    /// Removes the guard from a rule and drops any unpaired swap of the
    /// account. Lifetime statistics are kept.
    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        storage::rule_or_panic(e, &smart_account, context_rule.id);
        storage::remove_rule(e, &smart_account, context_rule.id);
        storage::remove_pending(e, &smart_account);
    }
}

#[contractimpl]
impl SwapGuard {
    /// Changes the per-buy maximum and price ceiling of an installed rule.
    /// Never changes `not_before`, the pending swap or the statistics.
    pub fn set_terms(e: Env, account: Address, rule_id: u32, per_buy_max: i128, max_price: i128) {
        account.require_auth();
        let mut rule = storage::rule_or_panic(&e, &account, rule_id);
        check_terms(&e, per_buy_max, max_price);
        rule.per_buy_max = per_buy_max;
        rule.max_price = max_price;
        storage::set_rule(&e, &account, rule_id, &rule);
    }

    /// The configuration of a rule, if the guard is installed on it.
    pub fn rule(e: Env, account: Address, rule_id: u32) -> Option<RuleConfig> {
        storage::get_rule(&e, &account, rule_id)
    }

    /// Lifetime buy statistics of an account.
    pub fn stats(e: Env, account: Address) -> GuardStats {
        storage::get_stats(&e, &account)
    }
}

/// The buy rule: one `pool.swap(account, usdc_idx, ustry_idx, in_amount,
/// out_min)` inside the terms, the account's first in this ledger. Records it
/// as the account's pending swap.
fn enforce_swap(e: &Env, account: &Address, rule: &RuleConfig, call: &ContractContext) {
    if call.contract != rule.pool || call.fn_name != symbol_short!("swap") {
        panic_with_error!(e, GuardError::NotAllowed);
    }
    if call.args.len() != 5 {
        panic_with_error!(e, GuardError::WrongArgs);
    }
    if arg::<Address>(e, &call.args, 0) != *account {
        panic_with_error!(e, GuardError::WrongAccount);
    }
    if arg::<u32>(e, &call.args, 1) != rule.usdc_idx
        || arg::<u32>(e, &call.args, 2) != rule.ustry_idx
    {
        panic_with_error!(e, GuardError::WrongDirection);
    }
    let in_amount = to_i128(e, arg::<u128>(e, &call.args, 3));
    let out_min = to_i128(e, arg::<u128>(e, &call.args, 4));
    if in_amount < MIN_BUY || in_amount > rule.per_buy_max {
        panic_with_error!(e, GuardError::AmountOutOfRange);
    }
    if out_min < min_out_floor(e, in_amount, rule.max_price) {
        panic_with_error!(e, GuardError::MinOutTooLow);
    }
    let ledger = e.ledger().sequence();
    if ledger < rule.not_before {
        panic_with_error!(e, GuardError::TooEarly);
    }
    // One swap per ledger: a second one may be a signed call that never runs
    // (see the module docs).
    let stats = storage::get_stats(e, account);
    if storage::get_pending(e, account).is_some_and(|p| p.ledger == ledger)
        || (stats.buys > 0 && stats.last_buy_ledger == ledger)
    {
        panic_with_error!(e, GuardError::SwapInLedger);
    }
    storage::set_pending(
        e,
        account,
        &Pending {
            amount: in_amount,
            out_min,
            ledger,
        },
    );
}

/// The pay rule: one `usdc.transfer(account, pool, amount)` that pays the
/// swap accepted earlier in this ledger. Consumes the pending swap, records
/// the buy and emits `Buy`.
fn enforce_pay(e: &Env, account: &Address, rule: &RuleConfig, call: &ContractContext) {
    if call.contract != rule.usdc || call.fn_name != symbol_short!("transfer") {
        panic_with_error!(e, GuardError::NotAllowed);
    }
    if call.args.len() != 3 {
        panic_with_error!(e, GuardError::WrongArgs);
    }
    if arg::<Address>(e, &call.args, 0) != *account || arg::<Address>(e, &call.args, 1) != rule.pool
    {
        panic_with_error!(e, GuardError::WrongAccount);
    }
    let amount = arg::<i128>(e, &call.args, 2);
    let ledger = e.ledger().sequence();
    let pending = storage::get_pending(e, account)
        .filter(|p| p.ledger == ledger && p.amount == amount)
        .unwrap_or_else(|| panic_with_error!(e, GuardError::UnpairedTransfer));
    storage::remove_pending(e, account);

    let mut stats = storage::get_stats(e, account);
    stats.buys = stats
        .buys
        .checked_add(1)
        .unwrap_or_else(|| panic_with_error!(e, GuardError::MathOverflow));
    stats.usdc_in = stats
        .usdc_in
        .checked_add(amount)
        .unwrap_or_else(|| panic_with_error!(e, GuardError::MathOverflow));
    stats.last_buy_ledger = ledger;
    storage::set_stats(e, account, &stats);
    emit_buy(e, account, amount, pending.out_min);
}

/// The smallest acceptable `out_min` for a buy of `in_amount` USDC at the
/// price ceiling: `ceil(in_amount * PRICE_SCALE / max_price)` USTRY base
/// units. Rounding up keeps the effective price at or below the ceiling.
pub fn min_out_floor(e: &Env, in_amount: i128, max_price: i128) -> i128 {
    let scaled = in_amount
        .checked_mul(PRICE_SCALE)
        .unwrap_or_else(|| panic_with_error!(e, GuardError::MathOverflow));
    let floor = scaled / max_price;
    if scaled % max_price == 0 {
        floor
    } else {
        floor + 1
    }
}

fn arg<T: TryFromVal<Env, Val>>(e: &Env, args: &Vec<Val>, i: u32) -> T {
    let val = args
        .get(i)
        .unwrap_or_else(|| panic_with_error!(e, GuardError::WrongArgs));
    T::try_from_val(e, &val).unwrap_or_else(|_| panic_with_error!(e, GuardError::WrongArgs))
}

fn to_i128(e: &Env, value: u128) -> i128 {
    i128::try_from(value).unwrap_or_else(|_| panic_with_error!(e, GuardError::MathOverflow))
}

fn check_terms(e: &Env, per_buy_max: i128, max_price: i128) {
    if per_buy_max < MIN_BUY || max_price <= 0 {
        panic_with_error!(e, GuardError::InvalidTerms);
    }
}

/// Every signer of the rule must have signed. OpenZeppelin leaves this check
/// to the policies when a rule has any, so the guard does it; an empty set
/// never passes.
fn require_all_signers(e: &Env, rule: &ContextRule, authenticated: &Vec<Signer>) {
    if authenticated.is_empty() || rule.signers.is_empty() {
        panic_with_error!(e, GuardError::MissingSigner);
    }
    for signer in rule.signers.iter() {
        if !authenticated.contains(&signer) {
            panic_with_error!(e, GuardError::MissingSigner);
        }
    }
}

#[cfg(test)]
mod test;
