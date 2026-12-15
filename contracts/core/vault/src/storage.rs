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
    /// Largest weekly limit a keeper's pass may carry, in USDC base units.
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
    pub weekly_limit: i128,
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

#[contracttype]
#[derive(Clone)]
pub enum VaultStorageKey {
    Config,
    Guardians,
    Keeper,
    LmsNextLeaf,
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

pub fn set_lms_next_leaf(e: &Env, next: u32) {
    e.storage()
        .instance()
        .set(&VaultStorageKey::LmsNextLeaf, &next);
}
