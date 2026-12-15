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
//! - **A keeper's pass** (added later): two agent rules bounded by the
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
    Bytes, BytesN, Env, Map, String, Symbol, Vec,
};
use stellar_accounts::smart_account::{
    self, AuthPayload, ContextRule, ContextRuleType, Signer, SmartAccountError,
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

#[cfg(test)]
mod test;
