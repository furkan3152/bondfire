//! # Bondfire vault (a camp)
//!
//! An OpenZeppelin `stellar-accounts` smart account with:
//!
//! - **Rule 0, the owner:** a `Default` rule with two `External` signers and
//!   no policy, so every owner action needs both an ML-DSA-65 signature
//!   (lattice, Protocol 30 host function) and an LMS signature (hash-based,
//!   RFC 8554). Both keys prove possession on-chain at construction.
//! - **An LMS leaf mark:** LMS keys are stateful, so `__check_auth` reads the
//!   leaf `q` of every owner signature and only accepts leaves at or above
//!   the mark, with a bounded jump and a reserved band (see
//!   [`check_lms_leaf`]). The mark is kept on-chain.
//! - **A keeper's pass:** two agent rules bounded by the
//!   OpenZeppelin spending-limit policy and the Bondfire swap guard.
//!
//! The vault exports no upgrade function and no generic rule management:
//! rule 0 cannot be removed or edited.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contractmeta,
    crypto::Hash,
    panic_with_error,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, IntoVal, Map, String, Symbol, Val, Vec,
};
use stellar_accounts::{
    policies::spending_limit::SpendingLimitAccountParams,
    smart_account::{self, AuthPayload, ContextRule, ContextRuleType, Signer, SmartAccountError},
};

mod storage;

pub use storage::{GuardParams, Guardians, KeeperInfo, VaultConfig};

contractmeta!(key = "name", val = "bondfire-vault");
contractmeta!(key = "binver", val = "0.1.0");

// ################## ERRORS ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    /// A proof of possession did not verify, or the LMS proof used a leaf
    /// above 15.
    InvalidPop = 5300,
    /// The LMS signature uses a leaf below the on-chain mark.
    // Also raised for a signature too short to carry a leaf index
    // (`lms_leaf`). A plain comment: the variant's doc is part of the wasm.
    StaleLmsLeaf = 5301,
    /// The LMS signature jumps further ahead than allowed.
    LeafJumpTooLarge = 5302,
    /// Keeper management with a leaf from the reserved band.
    LeafReserved = 5303,
    /// The weekly limit is not positive or above the vault's maximum.
    InvalidLimit = 5304,
    /// The price ceiling is not positive or above pool spot x 1.05.
    InvalidPrice = 5305,
    /// The pass expiry is not in the future or beyond `MAX_GRANT`.
    InvalidExpiry = 5306,
    /// The agent key is the owner's ML-DSA key.
    AgentKeyIsOwnerKey = 5307,
    /// There is no keeper's pass.
    NoKeeper = 5308,
    /// A keeper's pass already exists.
    KeeperExists = 5309,
    /// Checked arithmetic overflowed.
    MathOverflow = 5310,
    /// The vault configuration is not valid.
    InvalidConfig = 5311,
}

// ################## CONSTANTS ##################

/// Length of the spending window: 120,960 ledgers, about 7 days.
pub const PERIOD: u32 = 120_960;
/// Longest keeper's pass: 535,680 ledgers, about 31 days.
pub const MAX_GRANT: u32 = 535_680;
/// First leaf of the reserved band: the last 32 leaves of the LMS key.
pub const LMS_BAND_START: u32 = 992;
/// Largest move of the leaf mark per signature below the band.
pub const LMS_MAX_JUMP: u32 = 16;
/// The proof of possession must use one of the first 16 leaves.
pub const LMS_POP_MAX_LEAF: u32 = 15;
/// Smallest weekly limit: one minimum keeper buy, 1 USDC (7 decimals).
pub const MIN_WEEKLY_LIMIT: i128 = 10_000_000;
/// Scale of prices: USDC base units per whole USTRY.
pub const PRICE_SCALE: i128 = 10_000_000;
/// The price ceiling may be at most 5% above pool spot: `spot * 105 / 100`.
pub const PRICE_BOUND_NUM: i128 = 105;
pub const PRICE_BOUND_DEN: i128 = 100;
/// Domain separator of the proof-of-possession message.
pub const POP_DOMAIN: &[u8] = b"bondfire/v1/pop";

const DAY_IN_LEDGERS: u32 = 17280;
pub const INSTANCE_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
pub const INSTANCE_TTL_THRESHOLD: u32 = INSTANCE_EXTEND_AMOUNT - DAY_IN_LEDGERS;

// ################## EVENTS ##################

/// The owner's two keys were set at construction.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardiansSet {
    pub mldsa_key_hash: BytesN<32>,
    pub lms_pk: BytesN<56>,
}

pub fn emit_guardians_set(e: &Env, guardians: &Guardians) {
    GuardiansSet {
        mldsa_key_hash: guardians.mldsa_key_hash.clone(),
        lms_pk: guardians.lms_pk.clone(),
    }
    .publish(e);
}

/// A keeper's pass was granted.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeeperGranted {
    pub agent_key_hash: BytesN<32>,
    pub weekly_limit: i128,
    pub max_price: i128,
    pub valid_until: u32,
    /// Pool spot price used for the price bound.
    pub spot: i128,
}

pub fn emit_keeper_granted(e: &Env, keeper: &KeeperInfo, spot: i128) {
    KeeperGranted {
        agent_key_hash: keeper.agent_key_hash.clone(),
        weekly_limit: keeper.weekly_limit,
        max_price: keeper.max_price,
        valid_until: keeper.valid_until,
        spot,
    }
    .publish(e);
}

/// The keeper's pass was renewed or its terms changed.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeeperUpdated {
    pub weekly_limit: i128,
    pub max_price: i128,
    pub valid_until: u32,
    pub spot: i128,
}

pub fn emit_keeper_updated(e: &Env, keeper: &KeeperInfo, spot: i128) {
    KeeperUpdated {
        weekly_limit: keeper.weekly_limit,
        max_price: keeper.max_price,
        valid_until: keeper.valid_until,
        spot,
    }
    .publish(e);
}

/// The keeper's pass was revoked and both keeper rules removed.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeeperRevoked {
    pub buy_rule: u32,
    pub pay_rule: u32,
}

pub fn emit_keeper_revoked(e: &Env, keeper: &KeeperInfo) {
    KeeperRevoked {
        buy_rule: keeper.buy_rule,
        pay_rule: keeper.pay_rule,
    }
    .publish(e);
}

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    /// Creates the vault with the owner's two keys, after checking that the
    /// holder of each key signed the proof-of-possession message
    /// ([`pop_message`]). Installs rule 0 and sets the LMS leaf mark to the
    /// leaf after the one the proof used.
    ///
    /// # Errors
    ///
    /// * [`VaultError::InvalidConfig`] - `max_weekly_limit` is not positive.
    /// * [`VaultError::InvalidPop`] - A proof does not verify, or the LMS
    ///   proof uses a leaf above [`LMS_POP_MAX_LEAF`].
    /// * The verifiers' errors for malformed keys or signatures.
    pub fn __constructor(
        e: Env,
        config: VaultConfig,
        mldsa_key_hash: BytesN<32>,
        lms_pk: BytesN<56>,
        pop_mldsa: Bytes,
        pop_lms: Bytes,
    ) {
        if config.max_weekly_limit <= 0 {
            panic_with_error!(&e, VaultError::InvalidConfig);
        }
        let guardians = Guardians {
            mldsa_key_hash,
            lms_pk,
        };
        let message: Bytes = pop_message(&e, &guardians).into();
        let mldsa_key: Bytes = guardians.mldsa_key_hash.clone().into();
        let lms_key: Bytes = guardians.lms_pk.clone().into();

        if !VerifierClient::new(&e, &config.mldsa_verifier).verify(&message, &mldsa_key, &pop_mldsa)
            || !VerifierClient::new(&e, &config.lms_verifier).verify(&message, &lms_key, &pop_lms)
        {
            panic_with_error!(&e, VaultError::InvalidPop);
        }
        let pop_leaf = lms_leaf(&e, &pop_lms);
        if pop_leaf > LMS_POP_MAX_LEAF {
            panic_with_error!(&e, VaultError::InvalidPop);
        }

        smart_account::add_context_rule(
            &e,
            &ContextRuleType::Default,
            &String::from_str(&e, "owner"),
            None,
            &Vec::from_array(
                &e,
                [
                    Signer::External(config.mldsa_verifier.clone(), mldsa_key),
                    Signer::External(config.lms_verifier.clone(), lms_key),
                ],
            ),
            &Map::new(&e),
        );

        storage::set_config(&e, &config);
        storage::set_guardians(&e, &guardians);
        storage::set_lms_next_leaf(&e, pop_leaf + 1);
        emit_guardians_set(&e, &guardians);
    }

    /// Grants a keeper's pass: two rules for the agent's ML-DSA key.
    ///
    /// - "keeper buy": `CallContract(pool)`, guarded by the swap guard.
    /// - "keeper pay": `CallContract(usdc)`, guarded by the OpenZeppelin
    ///   spending-limit policy (`weekly_limit` per [`PERIOD`]) and the swap
    ///   guard.
    ///
    /// Both expire at `valid_until`. Owner only: only rule 0 can authorize
    /// the vault's own address.
    ///
    /// # Errors
    ///
    /// * [`VaultError::KeeperExists`] - A pass already exists.
    /// * [`VaultError::AgentKeyIsOwnerKey`] - The agent key is the owner's.
    /// * The errors of [`Vault::update_keeper`]'s bounds: `InvalidLimit`,
    ///   `InvalidExpiry`, `InvalidPrice`, `MathOverflow`.
    pub fn grant_keeper(
        e: Env,
        agent_key_hash: BytesN<32>,
        weekly_limit: i128,
        max_price: i128,
        valid_until: u32,
    ) {
        e.current_contract_address().require_auth();
        e.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
        if storage::get_keeper(&e).is_some() {
            panic_with_error!(&e, VaultError::KeeperExists);
        }
        if agent_key_hash == storage::get_guardians(&e).mldsa_key_hash {
            panic_with_error!(&e, VaultError::AgentKeyIsOwnerKey);
        }
        let config = storage::get_config(&e);
        let spot = check_terms(&e, &config, weekly_limit, max_price, valid_until);

        let agent = Vec::from_array(
            &e,
            [Signer::External(
                config.mldsa_verifier.clone(),
                agent_key_hash.clone().into(),
            )],
        );
        let guard: Val = guard_params(&config, weekly_limit, max_price).into_val(&e);
        let limit: Val = SpendingLimitAccountParams {
            spending_limit: weekly_limit,
            period_ledgers: PERIOD,
        }
        .into_val(&e);

        let mut buy_policies: Map<Address, Val> = Map::new(&e);
        buy_policies.set(config.swap_guard.clone(), guard);
        let buy = smart_account::add_context_rule(
            &e,
            &ContextRuleType::CallContract(config.pool.clone()),
            &String::from_str(&e, "keeper buy"),
            Some(valid_until),
            &agent,
            &buy_policies,
        );
        let mut pay_policies: Map<Address, Val> = Map::new(&e);
        pay_policies.set(config.spending_limit.clone(), limit);
        pay_policies.set(config.swap_guard.clone(), guard);
        let pay = smart_account::add_context_rule(
            &e,
            &ContextRuleType::CallContract(config.usdc.clone()),
            &String::from_str(&e, "keeper pay"),
            Some(valid_until),
            &agent,
            &pay_policies,
        );

        let keeper = KeeperInfo {
            buy_rule: buy.id,
            pay_rule: pay.id,
            agent_key_hash,
            weekly_limit,
            max_price,
            valid_until,
        };
        storage::set_keeper(&e, &keeper);
        emit_keeper_granted(&e, &keeper, spot);
    }

    /// Renews the pass or changes its terms in place. The rule ids and the
    /// spending history stay, so the rolling window is never reset.
    ///
    /// # Errors
    ///
    /// * [`VaultError::NoKeeper`] - There is no pass.
    /// * [`VaultError::InvalidLimit`] - `weekly_limit` is below 1 USDC or
    ///   above the vault's maximum.
    /// * [`VaultError::InvalidExpiry`] - `valid_until` is not after the
    ///   current ledger or is more than [`MAX_GRANT`] ahead.
    /// * [`VaultError::InvalidPrice`] - `max_price` is not positive or is
    ///   above pool spot x 1.05.
    pub fn update_keeper(e: Env, weekly_limit: i128, max_price: i128, valid_until: u32) {
        e.current_contract_address().require_auth();
        e.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
        let mut keeper = storage::keeper_or_panic(&e);
        let config = storage::get_config(&e);
        let spot = check_terms(&e, &config, weekly_limit, max_price, valid_until);
        let me = e.current_contract_address();

        smart_account::update_context_rule_valid_until(&e, keeper.buy_rule, Some(valid_until));
        let pay_rule =
            smart_account::update_context_rule_valid_until(&e, keeper.pay_rule, Some(valid_until));
        SpendingLimitClient::new(&e, &config.spending_limit).set_spending_limit(
            &weekly_limit,
            &pay_rule,
            &me,
        );
        let guard = GuardClient::new(&e, &config.swap_guard);
        guard.set_terms(&me, &keeper.buy_rule, &weekly_limit, &max_price);
        guard.set_terms(&me, &keeper.pay_rule, &weekly_limit, &max_price);

        keeper.weekly_limit = weekly_limit;
        keeper.max_price = max_price;
        keeper.valid_until = valid_until;
        storage::set_keeper(&e, &keeper);
        emit_keeper_updated(&e, &keeper, spot);
    }

    /// Revokes the pass: removes both keeper rules whole, with their
    /// policies. Allowed in the reserved band.
    ///
    /// # Errors
    ///
    /// * [`VaultError::NoKeeper`] - There is no pass.
    pub fn revoke_keeper(e: Env) {
        e.current_contract_address().require_auth();
        e.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
        let keeper = storage::keeper_or_panic(&e);
        smart_account::remove_context_rule(&e, keeper.buy_rule);
        smart_account::remove_context_rule(&e, keeper.pay_rule);
        storage::remove_keeper(&e);
        emit_keeper_revoked(&e, &keeper);
    }

    /// The vault's configuration.
    pub fn config(e: Env) -> VaultConfig {
        storage::get_config(&e)
    }

    /// The owner's two keys.
    pub fn guardians(e: Env) -> Guardians {
        storage::get_guardians(&e)
    }

    /// The keeper's pass in force, if any.
    pub fn keeper(e: Env) -> Option<KeeperInfo> {
        storage::get_keeper(&e)
    }

    /// The lowest LMS leaf the next owner signature may use.
    pub fn lms_next_leaf(e: Env) -> u32 {
        storage::get_lms_next_leaf(&e)
    }

    /// A context rule by id (OpenZeppelin read view).
    pub fn get_context_rule(e: Env, context_rule_id: u32) -> ContextRule {
        smart_account::get_context_rule(&e, context_rule_id)
    }

    /// Number of context rules ever created (OpenZeppelin read view).
    pub fn get_context_rules_count(e: Env) -> u32 {
        smart_account::get_context_rules_count(&e)
    }
}

#[contractimpl]
impl CustomAccountInterface for Vault {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    /// Applies the LMS leaf rules ([`check_lms_leaf`]) to the owner's LMS
    /// signature, if the payload carries one, moves the mark past its leaf,
    /// and then runs OpenZeppelin's `do_check_auth` unchanged. If the
    /// transaction fails later, the mark is reverted with everything else.
    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), SmartAccountError> {
        e.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
        let config = storage::get_config(&e);
        // The mark moves for any signer under the LMS verifier, before any
        // signature is checked. That is safe because `do_check_auth` below
        // refuses a signer outside the selected rules (`UnauthorizedSigner`)
        // and a signature that does not verify, and either refusal reverts
        // the mark: a keeper's payload cannot move it (test
        // `agent_cannot_move_lms_mark`).
        //
        // Security warning: the mark only records signatures that landed.
        // An owner signature published in a transaction that failed is not
        // recorded, so the chain would accept its leaf again for another
        // message. Never signing twice with a leaf whose signature has been
        // published is the client's job (`publishedLeaf` in
        // `packages/core/src/entry/leaf.ts`).
        for (signer, sig_data) in signatures.signers.iter() {
            let Signer::External(verifier, _) = signer else {
                continue;
            };
            if verifier != config.lms_verifier {
                continue;
            }
            let q = lms_leaf(&e, &sig_data);
            let mark = storage::get_lms_next_leaf(&e);
            if let Err(err) = check_lms_leaf(mark, q) {
                panic_with_error!(&e, err);
            }
            if q >= LMS_BAND_START && manages_keeper(&e, &auth_contexts) {
                panic_with_error!(&e, VaultError::LeafReserved);
            }
            storage::set_lms_next_leaf(&e, q + 1);
        }
        smart_account::do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

/// Checks the leaf `q` of an owner LMS signature against the mark (the
/// lowest unused leaf):
///
/// - `q` is never below the mark (`StaleLmsLeaf`);
/// - below the band (mark < 992) the mark may move at most 16 leaves and a
///   signature from below never lands in the band: `q <= min(mark + 16,
///   991)`;
/// - inside the band (mark >= 992) it may move at most one extra leaf, for
///   one signature that never landed: `q <= mark + 1`.
///
/// So the band always starts with all 32 leaves, and at least 16 signatures
/// remain once it is reached.
pub fn check_lms_leaf(mark: u32, q: u32) -> Result<(), VaultError> {
    if q < mark {
        return Err(VaultError::StaleLmsLeaf);
    }
    let highest = if mark < LMS_BAND_START {
        (mark + LMS_MAX_JUMP).min(LMS_BAND_START - 1)
    } else {
        mark + 1
    };
    if q > highest {
        return Err(VaultError::LeafJumpTooLarge);
    }
    Ok(())
}

/// Checks a pass's terms and returns the pool spot price used for the price
/// bound (USDC base units per whole USTRY, rounded down).
fn check_terms(
    e: &Env,
    config: &VaultConfig,
    weekly_limit: i128,
    max_price: i128,
    valid_until: u32,
) -> i128 {
    if weekly_limit < MIN_WEEKLY_LIMIT || weekly_limit > config.max_weekly_limit {
        panic_with_error!(e, VaultError::InvalidLimit);
    }
    let now = e.ledger().sequence();
    let latest = now
        .checked_add(MAX_GRANT)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::MathOverflow));
    if valid_until <= now || valid_until > latest {
        panic_with_error!(e, VaultError::InvalidExpiry);
    }
    let spot = pool_spot(e, config);
    let bound = spot
        .checked_mul(PRICE_BOUND_NUM)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::MathOverflow))
        / PRICE_BOUND_DEN;
    if max_price <= 0 || max_price > bound {
        panic_with_error!(e, VaultError::InvalidPrice);
    }
    spot
}

/// Spot price of the constant-product pool from its reserves:
/// `reserve(USDC) * PRICE_SCALE / reserve(USTRY)`, rounded down.
fn pool_spot(e: &Env, config: &VaultConfig) -> i128 {
    let reserves = PoolClient::new(e, &config.pool).get_reserves();
    let (Some(usdc), Some(ustry)) = (
        reserves.get(config.usdc_idx),
        reserves.get(config.ustry_idx),
    ) else {
        panic_with_error!(e, VaultError::InvalidPrice)
    };
    let usdc =
        i128::try_from(usdc).unwrap_or_else(|_| panic_with_error!(e, VaultError::MathOverflow));
    let ustry =
        i128::try_from(ustry).unwrap_or_else(|_| panic_with_error!(e, VaultError::MathOverflow));
    if ustry == 0 || usdc == 0 {
        panic_with_error!(e, VaultError::InvalidPrice);
    }
    usdc.checked_mul(PRICE_SCALE)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::MathOverflow))
        / ustry
}

fn guard_params(config: &VaultConfig, weekly_limit: i128, max_price: i128) -> GuardParams {
    GuardParams {
        pool: config.pool.clone(),
        usdc: config.usdc.clone(),
        usdc_idx: config.usdc_idx,
        ustry_idx: config.ustry_idx,
        per_buy_max: weekly_limit,
        max_price,
        period: PERIOD,
    }
}

/// The proof-of-possession message both owner keys sign at construction:
/// `sha256("bondfire/v1/pop" || network_id || XDR(vault address) ||
/// mldsa_key_hash || lms_pk)`. It binds the proof to this network, this
/// vault and these two keys.
pub fn pop_message(e: &Env, guardians: &Guardians) -> BytesN<32> {
    let mut input = Bytes::from_slice(e, POP_DOMAIN);
    input.append(&e.ledger().network_id().into());
    input.append(&e.current_contract_address().to_xdr(e));
    input.append(&guardians.mldsa_key_hash.clone().into());
    input.append(&guardians.lms_pk.clone().into());
    e.crypto().sha256(&input).to_bytes()
}

/// The leaf index `q`: the first four bytes of an LMS signature, big-endian.
///
/// # Errors
///
/// * [`VaultError::StaleLmsLeaf`] - The signature is shorter than four
///   bytes, so it has no leaf index.
fn lms_leaf(e: &Env, sig_data: &Bytes) -> u32 {
    if sig_data.len() < 4 {
        panic_with_error!(e, VaultError::StaleLmsLeaf);
    }
    let mut q = [0u8; 4];
    sig_data.slice(0..4).copy_into_slice(&mut q);
    u32::from_be_bytes(q)
}

/// Whether any context calls this vault's `grant_keeper` or `update_keeper`.
fn manages_keeper(e: &Env, contexts: &Vec<Context>) -> bool {
    let me = e.current_contract_address();
    let grant = Symbol::new(e, "grant_keeper");
    let update = Symbol::new(e, "update_keeper");
    contexts.iter().any(|c| {
        matches!(c, Context::Contract(call)
            if call.contract == me && (call.fn_name == grant || call.fn_name == update))
    })
}

// ################## CLIENTS ##################

#[soroban_sdk::contractclient(name = "VerifierClient")]
pub trait VerifierInterface {
    fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool;
}

#[soroban_sdk::contractclient(name = "PoolClient")]
pub trait PoolInterface {
    fn get_reserves(e: Env) -> Vec<u128>;
}

#[soroban_sdk::contractclient(name = "SpendingLimitClient")]
pub trait SpendingLimitInterface {
    fn set_spending_limit(
        e: Env,
        spending_limit: i128,
        context_rule: ContextRule,
        smart_account: Address,
    );
}

#[soroban_sdk::contractclient(name = "GuardClient")]
pub trait GuardInterface {
    fn set_terms(e: Env, account: Address, rule_id: u32, per_buy_max: i128, max_price: i128);
}

#[cfg(test)]
mod test;
