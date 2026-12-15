use soroban_sdk::{contracttype, panic_with_error, Address, Env};

use crate::{GuardError, GUARD_EXTEND_AMOUNT, GUARD_TTL_THRESHOLD};

// ################## TYPES ##################

/// What a rule lets the agent do. Derived from the rule's context type at
/// install time and never chosen by the caller.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Role {
    /// The rule is `CallContract(pool)`: one `pool.swap` USDC -> USTRY.
    Swap,
    /// The rule is `CallContract(usdc)`: the USDC transfer that pays that
    /// swap.
    Pay,
}

/// Install parameters, passed by the vault for both keeper rules.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardParams {
    pub pool: Address,
    pub usdc: Address,
    /// Index of USDC in the pool's token list.
    pub usdc_idx: u32,
    /// Index of USTRY in the pool's token list.
    pub ustry_idx: u32,
    /// Largest USDC amount of one buy, in base units.
    pub per_buy_max: i128,
    /// Price ceiling: USDC base units per whole USTRY (7 decimals).
    pub max_price: i128,
    /// Length of the spending window in ledgers, used to carry the window
    /// of an earlier grant into a new one.
    pub period: u32,
}

/// The stored configuration of one rule of one account.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuleConfig {
    pub role: Role,
    pub pool: Address,
    pub usdc: Address,
    pub usdc_idx: u32,
    pub ustry_idx: u32,
    pub per_buy_max: i128,
    pub max_price: i128,
    /// No swap is accepted before this ledger.
    pub not_before: u32,
}

/// A swap accepted for an account and not yet paired with its transfer.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Pending {
    pub amount: i128,
    pub out_min: i128,
    pub ledger: u32,
}

/// Lifetime buy statistics of an account. Never deleted, so that a new
/// grant after a revoke cannot reopen a spending window.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct GuardStats {
    pub buys: u32,
    pub usdc_in: i128,
    pub last_buy_ledger: u32,
}

#[contracttype]
#[derive(Clone)]
pub enum GuardStorageKey {
    Rule(Address, u32),
    Pending(Address),
    Stats(Address),
}

// ################## QUERY STATE ##################

/// Returns the configuration of a rule, if installed, extending its TTL.
pub fn get_rule(e: &Env, account: &Address, rule_id: u32) -> Option<RuleConfig> {
    let key = GuardStorageKey::Rule(account.clone(), rule_id);
    let rule = e.storage().persistent().get::<_, RuleConfig>(&key);
    if rule.is_some() {
        e.storage()
            .persistent()
            .extend_ttl(&key, GUARD_TTL_THRESHOLD, GUARD_EXTEND_AMOUNT);
    }
    rule
}

/// Returns the configuration of a rule, or panics with `NotInstalled`.
pub fn rule_or_panic(e: &Env, account: &Address, rule_id: u32) -> RuleConfig {
    get_rule(e, account, rule_id).unwrap_or_else(|| panic_with_error!(e, GuardError::NotInstalled))
}

/// Returns the pending swap of an account, if any, extending its TTL.
pub fn get_pending(e: &Env, account: &Address) -> Option<Pending> {
    let key = GuardStorageKey::Pending(account.clone());
    let pending = e.storage().persistent().get::<_, Pending>(&key);
    if pending.is_some() {
        e.storage()
            .persistent()
            .extend_ttl(&key, GUARD_TTL_THRESHOLD, GUARD_EXTEND_AMOUNT);
    }
    pending
}

/// Returns the lifetime statistics of an account (zero if it never bought),
/// extending their TTL.
pub fn get_stats(e: &Env, account: &Address) -> GuardStats {
    let key = GuardStorageKey::Stats(account.clone());
    if let Some(stats) = e.storage().persistent().get::<_, GuardStats>(&key) {
        e.storage()
            .persistent()
            .extend_ttl(&key, GUARD_TTL_THRESHOLD, GUARD_EXTEND_AMOUNT);
        stats
    } else {
        GuardStats::default()
    }
}

// ################## CHANGE STATE ##################

pub fn set_rule(e: &Env, account: &Address, rule_id: u32, rule: &RuleConfig) {
    e.storage()
        .persistent()
        .set(&GuardStorageKey::Rule(account.clone(), rule_id), rule);
}

pub fn remove_rule(e: &Env, account: &Address, rule_id: u32) {
    e.storage()
        .persistent()
        .remove(&GuardStorageKey::Rule(account.clone(), rule_id));
}

pub fn set_pending(e: &Env, account: &Address, pending: &Pending) {
    e.storage()
        .persistent()
        .set(&GuardStorageKey::Pending(account.clone()), pending);
}

pub fn remove_pending(e: &Env, account: &Address) {
    e.storage()
        .persistent()
        .remove(&GuardStorageKey::Pending(account.clone()));
}

pub fn set_stats(e: &Env, account: &Address, stats: &GuardStats) {
    e.storage()
        .persistent()
        .set(&GuardStorageKey::Stats(account.clone()), stats);
}
