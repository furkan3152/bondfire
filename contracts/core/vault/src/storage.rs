use soroban_sdk::{contracttype, panic_with_error, Address, BytesN, Env};

use crate::VaultError;

// ################## TYPES ##################

/// Network-wide settings, set by the factory and fixed for the vault's life.
/// There is no oracle field: no Bondfire contract reads a price feed.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultConfig {
    pub mldsa_verifier: Address,
    pub lms_verifier: Address,
    pub spending_limit: Address,
    pub swap_guard: Address,
    pub pool: Address,
    pub usdc: Address,
    pub ustry: Address,
    /// Index of USDC in the pool's token list.
    pub usdc_idx: u32,
    /// Index of USTRY in the pool's token list.
    pub ustry_idx: u32,
    /// Most a keeper's pass may spend per week or 30 days, in USDC base
    /// units. A daily plan may spend a seventh of it per day.
    pub max_weekly_limit: i128,
}

/// The owner's two keys: the SHA-256 hash of the ML-DSA-65 public key and
/// the LMS public key.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Guardians {
    pub mldsa_key_hash: BytesN<32>,
    pub lms_pk: BytesN<56>,
}

/// The keeper's pass in force.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeeperInfo {
    pub buy_rule: u32,
    pub pay_rule: u32,
    pub agent_key_hash: BytesN<32>,
    /// Most one buy may spend, in USDC base units.
    pub amount: i128,
    /// 1, or 2 with dip buying: a period's buys total at most
    /// `amount * buys`.
    pub buys: u32,
    /// Length of the plan's rolling window, in ledgers.
    pub period: u32,
    pub max_price: i128,
    pub valid_until: u32,
}

/// Install parameters of the swap guard. Field names and types match
/// `bondfire-swap-guard`'s `GuardParams`, which decodes them.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardParams {
    pub pool: Address,
    pub usdc: Address,
    pub usdc_idx: u32,
    pub ustry_idx: u32,
    pub per_buy_max: i128,
    pub max_price: i128,
    pub period: u32,
}

/// Lifetime buy statistics the swap guard keeps for an account. Field names
/// and types match `bondfire-swap-guard`'s `GuardStats`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardStats {
    pub buys: u32,
    pub usdc_in: i128,
    pub last_buy_ledger: u32,
}

/// The plan whose rules were installed last, and what the next one needs to
/// know about the plans before it. Kept after a revoke, so that a new grant
/// cannot open inside an earlier plan's window.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LastPlan {
    pub period: u32,
    /// The guard's count of the vault's buys when the rules were installed.
    /// The plan has bought if the count is higher now.
    pub buys: u32,
    /// Period of the last plan before this one that bought; 0 if none did.
    pub bought_period: u32,
    /// First ledger its rules could buy in; 0 if the vault had never bought.
    pub opens_at: u32,
}

#[contracttype]
#[derive(Clone)]
pub enum VaultStorageKey {
    Config,
    Guardians,
    Keeper,
    LmsNextLeaf,
    LastPlan,
}

// ################## QUERY STATE ##################

pub fn get_config(e: &Env) -> VaultConfig {
    e.storage()
        .instance()
        .get(&VaultStorageKey::Config)
        .expect("config is set by the constructor")
}

pub fn get_guardians(e: &Env) -> Guardians {
    e.storage()
        .instance()
        .get(&VaultStorageKey::Guardians)
        .expect("guardians are set by the constructor")
}

pub fn get_keeper(e: &Env) -> Option<KeeperInfo> {
    e.storage().instance().get(&VaultStorageKey::Keeper)
}

pub fn keeper_or_panic(e: &Env) -> KeeperInfo {
    get_keeper(e).unwrap_or_else(|| panic_with_error!(e, VaultError::NoKeeper))
}

pub fn get_last_plan(e: &Env) -> Option<LastPlan> {
    e.storage().instance().get(&VaultStorageKey::LastPlan)
}

pub fn get_lms_next_leaf(e: &Env) -> u32 {
    e.storage()
        .instance()
        .get(&VaultStorageKey::LmsNextLeaf)
        .expect("leaf mark is set by the constructor")
}

// ################## CHANGE STATE ##################

pub fn set_config(e: &Env, config: &VaultConfig) {
    e.storage().instance().set(&VaultStorageKey::Config, config);
}

pub fn set_guardians(e: &Env, guardians: &Guardians) {
    e.storage()
        .instance()
        .set(&VaultStorageKey::Guardians, guardians);
}

pub fn set_keeper(e: &Env, keeper: &KeeperInfo) {
    e.storage().instance().set(&VaultStorageKey::Keeper, keeper);
}

pub fn remove_keeper(e: &Env) {
    e.storage().instance().remove(&VaultStorageKey::Keeper);
}

pub fn set_last_plan(e: &Env, plan: &LastPlan) {
    e.storage().instance().set(&VaultStorageKey::LastPlan, plan);
}

pub fn set_lms_next_leaf(e: &Env, next: u32) {
    e.storage()
        .instance()
        .set(&VaultStorageKey::LmsNextLeaf, &next);
}
