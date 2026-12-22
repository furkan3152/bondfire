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
//! ## The pass is a plan
//!
//! A pass carries `amount` (the most one buy may spend), `buys` (1, or 2
//! with dip buying) and `period` (a day, a week or 30 days). The chain
//! enforces two limits from it: each buy is at most `amount`, and all buys
//! in any `period` ledgers together are at most `amount * buys`.
//!
//! What the chain does not enforce: it does not count buys (several smaller
//! ones may share the total), and it cannot tell a dip buy from a regular
//! one. Whoever holds the agent key can spend the second `amount` without a
//! dip.
//!
//! Whatever plans follow each other, the agent key never spends more than
//! `max_weekly_limit` in any 7 days ([`PERIOD_WEEK`] ledgers):
//!
//! - A weekly or 30-day plan totals at most `max_weekly_limit` per period,
//!   and a daily one at most a seventh of it.
//! - New terms for the same period apply in place: the spending history
//!   stays, so what was already spent counts against the new total.
//! - A new grant, or a change of period, installs new rules with an empty
//!   history. After a buy, their first swap waits until the longer of two
//!   periods has passed: the new plan's, and that of the plan that made the
//!   buy (`opening_delay`). A plan that never bought adds nothing to later
//!   waits. So of the plans that bought, two in a row are at least the longer
//!   of their periods apart, and a stretch of ledgers no longer than either
//!   period never holds buys of both; the same follows for plans further
//!   apart. In particular, 7 days that hold a buy of a weekly or 30-day plan
//!   hold no other plan's buys, and 7 days that hold only daily plans are
//!   seven days of at most a seventh each.
//!
//! Days are counted in ledgers, because the policies count ledgers: a day is
//! 17,280 of them, which is 24 hours when a ledger closes every 5 seconds.
//! The limits hold exactly in ledgers. If the network closes ledgers faster,
//! every period and every pass gets shorter by the clock, and the agent key
//! can spend proportionally more per calendar week (at 4 seconds, a quarter
//! more). The constants cannot change after the deploy.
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

pub use storage::{GuardParams, GuardStats, Guardians, KeeperInfo, LastPlan, VaultConfig};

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
    /// The amount is below 1 USDC, `buys` is not 1 or 2, or the total of a
    /// period is above the vault's maximum for it.
    InvalidLimit = 5304,
    /// The price ceiling is not positive or above pool spot x 1.05.
    InvalidPrice = 5305,
    /// The pass expiry is not in the future, is beyond `MAX_GRANT`, or is
    /// before the first ledger the pass could buy in.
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
    /// The period is not a day, a week or 30 days.
    InvalidPeriod = 5312,
}

// ################## CONSTANTS ##################

/// A daily plan: 17,280 ledgers, a day at 5 seconds per ledger.
pub const PERIOD_DAY: u32 = 17_280;
/// A weekly plan: 120,960 ledgers, 7 days at 5 seconds per ledger.
pub const PERIOD_WEEK: u32 = 7 * PERIOD_DAY;
/// A monthly plan: 518,400 ledgers, 30 days at 5 seconds per ledger.
pub const PERIOD_MONTH: u32 = 30 * PERIOD_DAY;
/// Most buys of the full amount per period: the regular one and a dip buy.
pub const MAX_BUYS: u32 = 2;
/// Longest keeper's pass: 535,680 ledgers, 31 days at 5 seconds per ledger.
/// It is a day longer than the longest wait of new rules ([`PERIOD_MONTH`]),
/// so an expiry after the first possible buy always exists.
pub const MAX_GRANT: u32 = 535_680;
/// First leaf of the reserved band: the last 32 leaves of the LMS key.
pub const LMS_BAND_START: u32 = 992;
/// Largest move of the leaf mark per signature below the band.
pub const LMS_MAX_JUMP: u32 = 16;
/// The proof of possession must use one of the first 16 leaves.
pub const LMS_POP_MAX_LEAF: u32 = 15;
/// Smallest amount of a plan: one minimum keeper buy, 1 USDC (7 decimals).
pub const MIN_AMOUNT: i128 = 10_000_000;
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
    pub amount: i128,
    pub buys: u32,
    pub period: u32,
    pub max_price: i128,
    pub valid_until: u32,
    /// Pool spot price used for the price bound.
    pub spot: i128,
}

pub fn emit_keeper_granted(e: &Env, keeper: &KeeperInfo, spot: i128) {
    KeeperGranted {
        agent_key_hash: keeper.agent_key_hash.clone(),
        amount: keeper.amount,
        buys: keeper.buys,
        period: keeper.period,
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
    pub amount: i128,
    pub buys: u32,
    pub period: u32,
    pub max_price: i128,
    pub valid_until: u32,
    pub spot: i128,
}

pub fn emit_keeper_updated(e: &Env, keeper: &KeeperInfo, spot: i128) {
    KeeperUpdated {
        amount: keeper.amount,
        buys: keeper.buys,
        period: keeper.period,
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

    /// Grants a keeper's pass: two rules for the agent's ML-DSA key, for a
    /// plan of `buys` buys of up to `amount` USDC base units per `period`.
    ///
    /// - "keeper buy": `CallContract(pool)`, guarded by the swap guard
    ///   (`amount` per buy).
    /// - "keeper pay": `CallContract(usdc)`, guarded by the OpenZeppelin
    ///   spending-limit policy (`amount * buys` per `period`) and the swap
    ///   guard.
    ///
    /// Both expire at `valid_until`. If the vault ever bought, the first swap
    /// waits as the module docs describe; the guard's `rule` view shows the
    /// ledger (`not_before`). Owner only: only rule 0 can authorize the
    /// vault's own address.
    ///
    /// # Errors
    ///
    /// * [`VaultError::KeeperExists`] - A pass already exists.
    /// * [`VaultError::AgentKeyIsOwnerKey`] - The agent key is the owner's.
    /// * The errors of [`Vault::update_keeper`]'s bounds: `InvalidPeriod`,
    ///   `InvalidLimit`, `InvalidExpiry`, `InvalidPrice`, `MathOverflow`.
    pub fn grant_keeper(
        e: Env,
        agent_key_hash: BytesN<32>,
        amount: i128,
        buys: u32,
        period: u32,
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
        let mut keeper = KeeperInfo {
            // Set by `install_pass`.
            buy_rule: 0,
            pay_rule: 0,
            agent_key_hash,
            amount,
            buys,
            period,
            max_price,
            valid_until,
        };
        let spot = check_terms(&e, &config, &keeper);
        install_pass(&e, &config, &mut keeper);
        storage::set_keeper(&e, &keeper);
        emit_keeper_granted(&e, &keeper, spot);
    }

    /// Renews the pass or changes its terms, in one owner signature.
    ///
    /// - Same `period`: in place. The rule ids and the spending history
    ///   stay, so the rolling window is never reset.
    /// - Another `period`: both rules are replaced by new ones, with new
    ///   ids. If the vault ever bought, the first swap under them waits as
    ///   the module docs describe.
    ///
    /// # Errors
    ///
    /// * [`VaultError::NoKeeper`] - There is no pass.
    /// * [`VaultError::InvalidPeriod`] - `period` is not [`PERIOD_DAY`],
    ///   [`PERIOD_WEEK`] or [`PERIOD_MONTH`].
    /// * [`VaultError::InvalidLimit`] - `buys` is not 1 or 2, `amount` is
    ///   below 1 USDC, or `amount * buys` is above the vault's
    ///   `max_weekly_limit` (for a daily plan, a seventh of it).
    /// * [`VaultError::InvalidExpiry`] - `valid_until` is not after the
    ///   current ledger, is more than [`MAX_GRANT`] ahead, or is before the
    ///   first ledger the rules may swap in, so that the pass could never buy.
    /// * [`VaultError::InvalidPrice`] - `max_price` is not positive or is
    ///   above pool spot x 1.05.
    pub fn update_keeper(
        e: Env,
        amount: i128,
        buys: u32,
        period: u32,
        max_price: i128,
        valid_until: u32,
    ) {
        e.current_contract_address().require_auth();
        e.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
        let old = storage::keeper_or_panic(&e);
        let config = storage::get_config(&e);
        let mut keeper = KeeperInfo {
            amount,
            buys,
            period,
            max_price,
            valid_until,
            ..old.clone()
        };
        let spot = check_terms(&e, &config, &keeper);
        if period == old.period {
            change_in_place(&e, &config, &keeper);
        } else {
            // The new rules go in first: the agent's key and the policies
            // stay registered, so no entry is deleted and written again.
            install_pass(&e, &config, &mut keeper);
            smart_account::remove_context_rule(&e, old.buy_rule);
            smart_account::remove_context_rule(&e, old.pay_rule);
        }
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
fn check_terms(e: &Env, config: &VaultConfig, keeper: &KeeperInfo) -> i128 {
    let max_total = match keeper.period {
        PERIOD_DAY => config.max_weekly_limit / 7,
        PERIOD_WEEK | PERIOD_MONTH => config.max_weekly_limit,
        _ => panic_with_error!(e, VaultError::InvalidPeriod),
    };
    if keeper.buys == 0 || keeper.buys > MAX_BUYS {
        panic_with_error!(e, VaultError::InvalidLimit);
    }
    // Divided, not multiplied: `amount * buys <= max_total` without overflow.
    if keeper.amount < MIN_AMOUNT || keeper.amount > max_total / i128::from(keeper.buys) {
        panic_with_error!(e, VaultError::InvalidLimit);
    }
    let now = e.ledger().sequence();
    let latest = now
        .checked_add(MAX_GRANT)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::MathOverflow));
    if keeper.valid_until <= now || keeper.valid_until > latest {
        panic_with_error!(e, VaultError::InvalidExpiry);
    }
    let spot = pool_spot(e, config);
    let bound = spot
        .checked_mul(PRICE_BOUND_NUM)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::MathOverflow))
        / PRICE_BOUND_DEN;
    if keeper.max_price <= 0 || keeper.max_price > bound {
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

/// The most a plan may spend per period. [`check_terms`] has bounded it.
fn period_total(keeper: &KeeperInfo) -> i128 {
    keeper.amount * i128::from(keeper.buys)
}

/// Installs both keeper rules for the plan in `keeper`, with an empty
/// spending history, and sets their ids in it.
fn install_pass(e: &Env, config: &VaultConfig, keeper: &mut KeeperInfo) {
    let agent = Vec::from_array(
        e,
        [Signer::External(
            config.mldsa_verifier.clone(),
            keeper.agent_key_hash.clone().into(),
        )],
    );
    let guard: Val = GuardParams {
        pool: config.pool.clone(),
        usdc: config.usdc.clone(),
        usdc_idx: config.usdc_idx,
        ustry_idx: config.ustry_idx,
        per_buy_max: keeper.amount,
        max_price: keeper.max_price,
        // The guard opens at the last buy plus this many ledgers.
        period: opening_delay(e, config, keeper),
    }
    .into_val(e);
    let limit: Val = SpendingLimitAccountParams {
        spending_limit: period_total(keeper),
        period_ledgers: keeper.period,
    }
    .into_val(e);

    let mut buy_policies: Map<Address, Val> = Map::new(e);
    buy_policies.set(config.swap_guard.clone(), guard);
    keeper.buy_rule = smart_account::add_context_rule(
        e,
        &ContextRuleType::CallContract(config.pool.clone()),
        &String::from_str(e, "keeper buy"),
        Some(keeper.valid_until),
        &agent,
        &buy_policies,
    )
    .id;
    let mut pay_policies: Map<Address, Val> = Map::new(e);
    pay_policies.set(config.spending_limit.clone(), limit);
    pay_policies.set(config.swap_guard.clone(), guard);
    keeper.pay_rule = smart_account::add_context_rule(
        e,
        &ContextRuleType::CallContract(config.usdc.clone()),
        &String::from_str(e, "keeper pay"),
        Some(keeper.valid_until),
        &agent,
        &pay_policies,
    )
    .id;
}

/// Gives both keeper rules the terms in `keeper`, whose period is the one
/// they were installed with. The guard's `not_before` and the spending
/// history stay.
fn change_in_place(e: &Env, config: &VaultConfig, keeper: &KeeperInfo) {
    let opens_at = storage::get_last_plan(e).map_or(0, |plan| plan.opens_at);
    check_can_buy(e, keeper, opens_at);
    let me = e.current_contract_address();
    let valid_until = Some(keeper.valid_until);
    smart_account::update_context_rule_valid_until(e, keeper.buy_rule, valid_until);
    let pay_rule = smart_account::update_context_rule_valid_until(e, keeper.pay_rule, valid_until);
    SpendingLimitClient::new(e, &config.spending_limit).set_spending_limit(
        &period_total(keeper),
        &pay_rule,
        &me,
    );
    let guard = GuardClient::new(e, &config.swap_guard);
    guard.set_terms(&me, &keeper.buy_rule, &keeper.amount, &keeper.max_price);
    guard.set_terms(&me, &keeper.pay_rule, &keeper.amount, &keeper.max_price);
}

/// How many ledgers after the vault's last buy new rules for the plan in
/// `keeper` may first swap, and records the plan for the one after it.
///
/// It is the longer of the plan's own period and the period of the last plan
/// that bought. Plans in between that never bought do not count: they spent
/// nothing. The record outlives a revoke, so a revoke and a new grant wait
/// like a change of period.
fn opening_delay(e: &Env, config: &VaultConfig, keeper: &KeeperInfo) -> u32 {
    let stats = GuardClient::new(e, &config.swap_guard).stats(&e.current_contract_address());
    let bought_period = match storage::get_last_plan(e) {
        Some(last) if stats.buys > last.buys => last.period,
        Some(last) => last.bought_period,
        None => 0,
    };
    let wait = keeper.period.max(bought_period);
    let opens_at = if stats.buys > 0 {
        stats
            .last_buy_ledger
            .checked_add(wait)
            .unwrap_or_else(|| panic_with_error!(e, VaultError::MathOverflow))
    } else {
        0
    };
    check_can_buy(e, keeper, opens_at);
    storage::set_last_plan(
        e,
        &LastPlan {
            period: keeper.period,
            buys: stats.buys,
            bought_period,
            opens_at,
        },
    );
    wait
}

/// Refuses a pass that ends before `opens_at`, the first ledger its rules may
/// swap in. A rule is still valid in the ledger `valid_until`.
fn check_can_buy(e: &Env, keeper: &KeeperInfo, opens_at: u32) {
    if keeper.valid_until < opens_at {
        panic_with_error!(e, VaultError::InvalidExpiry);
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
    fn stats(e: Env, account: Address) -> GuardStats;
    fn set_terms(e: Env, account: Address, rule_id: u32, per_buy_max: i128, max_price: i128);
}

#[cfg(test)]
mod test;
