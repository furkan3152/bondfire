extern crate std;

use std::sync::OnceLock;

use bondfire_test_keys::LmsTestKey;
use bondfire_verifier_doubles::{double_signature, MlDsaVerifierDouble};
use bondfire_verifier_lms::LmsVerifier;
use proptest::prelude::*;
use soroban_sdk::{
    auth::{Context, ContractContext},
    testutils::{Address as _, Events as _},
    vec,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Event as _, IntoVal, Map, Symbol, Val, Vec,
};
use stellar_accounts::smart_account::{
    AuthDigestPreimage, AuthPayload, ContextRuleType, Signer, SmartAccountError,
};

use crate::{
    check_lms_leaf, Guardians, GuardiansSet, Vault, VaultClient, VaultConfig, VaultError,
    LMS_BAND_START, POP_DOMAIN,
};

// ------------------ harness ------------------

/// The owner's LMS key, built once per test binary.
pub(crate) fn owner_lms() -> &'static LmsTestKey {
    static KEY: OnceLock<LmsTestKey> = OnceLock::new();
    KEY.get_or_init(|| LmsTestKey::new([0x0b; 16], [0x0f; 32]))
}

/// An LMS key that is not the owner's, built once per test binary.
fn stranger_lms() -> &'static LmsTestKey {
    static KEY: OnceLock<LmsTestKey> = OnceLock::new();
    KEY.get_or_init(|| LmsTestKey::new([0x77; 16], [0x66; 32]))
}

pub(crate) const OWNER_MLDSA_HASH: [u8; 32] = [0xa1; 32];
pub(crate) const MAX_WEEKLY_LIMIT: i128 = 100 * 10_000_000;

pub(crate) struct Camp {
    pub e: Env,
    pub vault: VaultClient<'static>,
    pub config: VaultConfig,
}

pub(crate) fn config(e: &Env) -> VaultConfig {
    VaultConfig {
        mldsa_verifier: e.register(MlDsaVerifierDouble, ()),
        lms_verifier: e.register(LmsVerifier, ()),
        spending_limit: Address::generate(e),
        swap_guard: Address::generate(e),
        pool: Address::generate(e),
        usdc: Address::generate(e),
        ustry: Address::generate(e),
        usdc_idx: 1,
        ustry_idx: 0,
        max_weekly_limit: MAX_WEEKLY_LIMIT,
    }
}

pub(crate) fn guardians(e: &Env) -> Guardians {
    Guardians {
        mldsa_key_hash: BytesN::from_array(e, &OWNER_MLDSA_HASH),
        lms_pk: BytesN::from_array(e, &owner_lms().public_key()),
    }
}

/// The proof-of-possession message, computed the way a client would.
pub(crate) fn pop_message(e: &Env, vault: &Address, g: &Guardians) -> Bytes {
    let mut input = Bytes::from_slice(e, POP_DOMAIN);
    input.append(&e.ledger().network_id().into());
    input.append(&vault.clone().to_xdr(e));
    input.append(&g.mldsa_key_hash.clone().into());
    input.append(&g.lms_pk.clone().into());
    e.crypto().sha256(&input).into()
}

pub(crate) struct Pops {
    pub mldsa: Bytes,
    pub lms: Bytes,
}

pub(crate) fn pops(e: &Env, vault: &Address, g: &Guardians, lms_leaf: u32) -> Pops {
    let message = pop_message(e, vault, g);
    Pops {
        mldsa: double_signature(e, &g.mldsa_key_hash.clone().into(), &message),
        lms: Bytes::from_slice(e, &owner_lms().sign(lms_leaf, &to_vec(&message))),
    }
}

pub(crate) fn to_vec(b: &Bytes) -> std::vec::Vec<u8> {
    let mut out = std::vec![0u8; b.len() as usize];
    b.copy_into_slice(&mut out);
    out
}

/// Deploys a camp with the given config, proving possession with LMS leaf
/// `pop_leaf`.
pub(crate) fn deploy_with(e: Env, config: VaultConfig, pop_leaf: u32) -> Camp {
    let address = Address::generate(&e);
    let g = guardians(&e);
    let p = pops(&e, &address, &g, pop_leaf);
    e.register_at(
        &address,
        Vault,
        (config.clone(), g.mldsa_key_hash, g.lms_pk, p.mldsa, p.lms),
    );
    let vault = VaultClient::new(&e, &address);
    Camp { e, vault, config }
}

pub(crate) fn deploy() -> Camp {
    let e = Env::default();
    let c = config(&e);
    deploy_with(e, c, 0)
}

impl Camp {
    pub fn address(&self) -> Address {
        self.vault.address.clone()
    }

    pub fn mldsa_signer(&self) -> Signer {
        Signer::External(
            self.config.mldsa_verifier.clone(),
            Bytes::from_array(&self.e, &OWNER_MLDSA_HASH),
        )
    }

    pub fn lms_signer(&self) -> Signer {
        Signer::External(
            self.config.lms_verifier.clone(),
            Bytes::from_array(&self.e, &owner_lms().public_key()),
        )
    }

    /// A transfer of `asset` from the camp: an owner action under rule 0.
    pub fn take_out(&self) -> Context {
        let e = &self.e;
        Context::Contract(ContractContext {
            contract: self.config.ustry.clone(),
            fn_name: Symbol::new(e, "transfer"),
            args: vec![
                e,
                self.address().into_val(e),
                Address::generate(e).into_val(e),
                10i128.into_val(e),
            ],
        })
    }

    pub fn call_vault(&self, fn_name: &str) -> Context {
        Context::Contract(ContractContext {
            contract: self.address(),
            fn_name: Symbol::new(&self.e, fn_name),
            args: Vec::new(&self.e),
        })
    }

    pub fn digest(&self, payload: &BytesN<32>, rule_ids: &Vec<u32>) -> Bytes {
        AuthDigestPreimage {
            account: self.address(),
            signature_payload: payload.clone(),
            context_rule_ids: rule_ids.clone(),
        }
        .digest(&self.e)
        .into()
    }

    /// Owner signatures over `payload` for `contexts` (all under rule 0),
    /// with LMS leaf `q`; `mldsa` and `lms` choose which signers to include.
    pub fn owner_payload(
        &self,
        payload: &BytesN<32>,
        n: u32,
        q: u32,
        mldsa: bool,
        lms: bool,
    ) -> AuthPayload {
        let e = &self.e;
        let rule_ids = Vec::from_iter(e, (0..n).map(|_| 0u32));
        let digest = self.digest(payload, &rule_ids);
        let mut signers = Map::new(e);
        if mldsa {
            signers.set(
                self.mldsa_signer(),
                double_signature(e, &Bytes::from_array(e, &OWNER_MLDSA_HASH), &digest),
            );
        }
        if lms {
            signers.set(
                self.lms_signer(),
                Bytes::from_slice(e, &owner_lms().sign(q, &to_vec(&digest))),
            );
        }
        AuthPayload {
            signers,
            context_rule_ids: rule_ids,
        }
    }

    pub fn check_auth(
        &self,
        payload: &BytesN<32>,
        auth: AuthPayload,
        contexts: &Vec<Context>,
    ) -> Result<(), Result<SmartAccountError, soroban_sdk::InvokeError>> {
        let auth: Val = auth.into_val(&self.e);
        self.e.try_invoke_contract_check_auth::<SmartAccountError>(
            &self.address(),
            payload,
            auth,
            contexts,
        )
    }

    /// An owner take-out authorized with leaf `q`; returns whether it passed.
    pub fn owner_take_out(&self, q: u32) -> bool {
        let payload = BytesN::from_array(&self.e, &[q as u8; 32]);
        let contexts = vec![&self.e, self.take_out()];
        let auth = self.owner_payload(&payload, 1, q, true, true);
        self.check_auth(&payload, auth, &contexts).is_ok()
    }

    pub fn set_mark(&self, mark: u32) {
        self.e.as_contract(&self.address(), || {
            crate::storage::set_lms_next_leaf(&self.e, mark)
        });
    }
}

/// The contract error a failed check-auth call carried.
pub(crate) fn vault_error(
    r: Result<(), Result<SmartAccountError, soroban_sdk::InvokeError>>,
) -> Option<u32> {
    match r {
        Err(Err(soroban_sdk::InvokeError::Contract(code))) => Some(code),
        Err(Ok(err)) => Some(err as u32),
        _ => None,
    }
}

// ------------------ constructor ------------------

#[test]
fn constructor_installs_dual_rule() {
    let c = deploy();
    // Events of the deployment, read before any other call.
    let events = c.e.events().all();
    let g = guardians(&c.e);
    assert!(events.events().contains(
        &GuardiansSet {
            mldsa_key_hash: g.mldsa_key_hash.clone(),
            lms_pk: g.lms_pk.clone()
        }
        .to_xdr(&c.e, &c.address())
    ));

    let rule = c.vault.get_context_rule(&0);
    assert_eq!(rule.context_type, ContextRuleType::Default);
    assert_eq!(rule.signers, vec![&c.e, c.mldsa_signer(), c.lms_signer()]);
    assert!(rule.policies.is_empty());
    assert_eq!(rule.valid_until, None);
    assert_eq!(c.vault.get_context_rules_count(), 1);
    assert_eq!(c.vault.lms_next_leaf(), 1);
    assert_eq!(c.vault.guardians(), g);
    assert_eq!(c.vault.config(), c.config);
    assert!(c.vault.keeper().is_none());
}

#[test]
fn constructor_sets_mark_after_pop_leaf() {
    let e = Env::default();
    let cfg = config(&e);
    let c = deploy_with(e, cfg, 15);
    assert_eq!(c.vault.lms_next_leaf(), 16);
}

#[test]
#[should_panic(expected = "Error(Contract, #5300)")]
fn constructor_rejects_pop_leaf_over_15() {
    let e = Env::default();
    let cfg = config(&e);
    deploy_with(e, cfg, 16);
}

#[test]
#[should_panic(expected = "Error(Contract, #5300)")]
fn constructor_requires_both_pops_mldsa() {
    let e = Env::default();
    let cfg = config(&e);
    let address = Address::generate(&e);
    let g = guardians(&e);
    let p = pops(&e, &address, &g, 0);
    let wrong = Bytes::from_array(&e, &[0u8; 32]);
    e.register_at(
        &address,
        Vault,
        (cfg, g.mldsa_key_hash, g.lms_pk, wrong, p.lms),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5300)")]
fn constructor_requires_both_pops_lms() {
    let e = Env::default();
    let cfg = config(&e);
    let address = Address::generate(&e);
    let g = guardians(&e);
    let p = pops(&e, &address, &g, 0);
    // An LMS signature over another message.
    let wrong = Bytes::from_slice(&e, &owner_lms().sign(0, b"not the pop message"));
    e.register_at(
        &address,
        Vault,
        (cfg, g.mldsa_key_hash, g.lms_pk, p.mldsa, wrong),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5300)")]
fn constructor_rejects_pop_for_another_vault() {
    let e = Env::default();
    let cfg = config(&e);
    let address = Address::generate(&e);
    let other = Address::generate(&e);
    let g = guardians(&e);
    let p = pops(&e, &other, &g, 0);
    e.register_at(
        &address,
        Vault,
        (cfg, g.mldsa_key_hash, g.lms_pk, p.mldsa, p.lms),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5311)")]
fn constructor_rejects_zero_max_weekly_limit() {
    let e = Env::default();
    let mut cfg = config(&e);
    cfg.max_weekly_limit = 0;
    deploy_with(e, cfg, 0);
}

// ------------------ owner authorization ------------------

/// The owner rule needs both families: ML-DSA-65 alone or LMS alone is
/// refused.
#[test]
fn owner_needs_both_sigs() {
    let c = deploy();
    let payload = BytesN::from_array(&c.e, &[1; 32]);
    let contexts = vec![&c.e, c.take_out()];

    let only_mldsa = c.owner_payload(&payload, 1, 1, true, false);
    assert!(c.check_auth(&payload, only_mldsa, &contexts).is_err());
    let only_lms = c.owner_payload(&payload, 1, 1, false, true);
    assert!(c.check_auth(&payload, only_lms, &contexts).is_err());
    let both = c.owner_payload(&payload, 1, 1, true, true);
    assert!(c.check_auth(&payload, both, &contexts).is_ok());
    assert_eq!(c.vault.lms_next_leaf(), 2);
}

#[test]
fn owner_sig_rejected_with_wrong_lms_signature() {
    let c = deploy();
    let payload = BytesN::from_array(&c.e, &[1; 32]);
    let contexts = vec![&c.e, c.take_out()];
    let mut auth = c.owner_payload(&payload, 1, 1, true, true);
    // An LMS signature by the right key and leaf over another message.
    auth.signers.set(
        c.lms_signer(),
        Bytes::from_slice(&c.e, &owner_lms().sign(1, b"other")),
    );
    assert_eq!(
        vault_error(c.check_auth(&payload, auth, &contexts)),
        Some(SmartAccountError::ExternalVerificationFailed as u32)
    );
    assert_eq!(c.vault.lms_next_leaf(), 1, "a failed check leaves the mark");
}

/// A classical Stellar account (`Signer::Delegated`, Ed25519) cannot act as
/// the owner: not alone, not in place of the LMS key, and not added to both
/// owner signatures. Its own authorization is mocked, so it would pass if the
/// owner rule let it through.
#[test]
fn owner_rule_rejects_classical_delegated_signer() {
    let c = deploy();
    c.e.mock_all_auths();
    let payload = BytesN::from_array(&c.e, &[1; 32]);
    let contexts = vec![&c.e, c.take_out()];
    let classical = Signer::Delegated(Address::from_str(
        &c.e,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let with_classical = |mldsa: bool, lms: bool| {
        let mut auth = c.owner_payload(&payload, 1, 1, mldsa, lms);
        auth.signers.set(classical.clone(), Bytes::new(&c.e));
        auth
    };

    use SmartAccountError::{UnauthorizedSigner, UnvalidatedContext};
    for (auth, expected) in [
        (with_classical(false, false), UnvalidatedContext),
        (with_classical(true, false), UnvalidatedContext),
        (with_classical(true, true), UnauthorizedSigner),
    ] {
        assert_eq!(
            vault_error(c.check_auth(&payload, auth, &contexts)),
            Some(expected as u32)
        );
    }
    assert_eq!(c.vault.lms_next_leaf(), 1, "no refusal moved the mark");
}

/// A valid LMS signature from any key but the owner's cannot stand in for
/// the owner's. The ML-DSA-65 case, with real signatures, is
/// `owner_auth_rejects_another_mldsa_key` in `contracts/pq/integration-tests`.
#[test]
fn owner_rule_rejects_another_lms_key() {
    let c = deploy();
    let payload = BytesN::from_array(&c.e, &[1; 32]);
    let mut auth = c.owner_payload(&payload, 1, 1, true, false);
    let digest = c.digest(&payload, &auth.context_rule_ids);
    auth.signers.set(
        Signer::External(
            c.config.lms_verifier.clone(),
            Bytes::from_array(&c.e, &stranger_lms().public_key()),
        ),
        Bytes::from_slice(&c.e, &stranger_lms().sign(1, &to_vec(&digest))),
    );
    assert_eq!(
        vault_error(c.check_auth(&payload, auth, &vec![&c.e, c.take_out()])),
        Some(SmartAccountError::UnvalidatedContext as u32)
    );
    assert_eq!(c.vault.lms_next_leaf(), 1);
}

#[test]
fn owner_sig_not_replayable_other_vault() {
    let a = deploy();
    let e = &a.e;
    let b_address = Address::generate(e);
    let g = guardians(e);
    let p = pops(e, &b_address, &g, 0);
    e.register_at(
        &b_address,
        Vault,
        (a.config.clone(), g.mldsa_key_hash, g.lms_pk, p.mldsa, p.lms),
    );

    let payload = BytesN::from_array(e, &[2; 32]);
    let auth = a.owner_payload(&payload, 1, 1, true, true);
    let contexts = vec![e, a.take_out()];
    let r = e.try_invoke_contract_check_auth::<SmartAccountError>(
        &b_address,
        &payload,
        auth.into_val(e),
        &contexts,
    );
    assert_eq!(
        vault_error(r),
        Some(SmartAccountError::ExternalVerificationFailed as u32)
    );
}

#[test]
fn owner_sig_bound_to_payload() {
    let c = deploy();
    let payload = BytesN::from_array(&c.e, &[3; 32]);
    let other = BytesN::from_array(&c.e, &[4; 32]);
    let auth = c.owner_payload(&payload, 1, 1, true, true);
    assert!(c
        .check_auth(&other, auth, &vec![&c.e, c.take_out()])
        .is_err());
}

// ------------------ LMS leaf mark ------------------

/// A leaf that landed is never accepted again, for any message.
#[test]
fn stale_lms_leaf_rejected() {
    let c = deploy();
    assert!(c.owner_take_out(1));
    assert!(c.owner_take_out(2));
    let payload = BytesN::from_array(&c.e, &[9; 32]);
    let auth = c.owner_payload(&payload, 1, 2, true, true);
    assert_eq!(
        vault_error(c.check_auth(&payload, auth, &vec![&c.e, c.take_out()])),
        Some(VaultError::StaleLmsLeaf as u32)
    );
}

#[test]
fn lms_leaf_gap_within_16_ok() {
    let c = deploy();
    assert!(c.owner_take_out(1 + 16));
    assert_eq!(c.vault.lms_next_leaf(), 18);
}

#[test]
fn lms_leaf_jump_over_16_rejected() {
    let c = deploy();
    let payload = BytesN::from_array(&c.e, &[5; 32]);
    let auth = c.owner_payload(&payload, 1, 1 + 17, true, true);
    assert_eq!(
        vault_error(c.check_auth(&payload, auth, &vec![&c.e, c.take_out()])),
        Some(VaultError::LeafJumpTooLarge as u32)
    );
    assert_eq!(c.vault.lms_next_leaf(), 1);
}

#[test]
fn jump_cannot_cross_into_band() {
    let c = deploy();
    c.set_mark(985);
    let payload = BytesN::from_array(&c.e, &[6; 32]);
    // 985 + 16 = 1001, but nothing from below may land in the band.
    let auth = c.owner_payload(&payload, 1, LMS_BAND_START, true, true);
    assert_eq!(
        vault_error(c.check_auth(&payload, auth, &vec![&c.e, c.take_out()])),
        Some(VaultError::LeafJumpTooLarge as u32)
    );
    assert!(c.owner_take_out(LMS_BAND_START - 1));
    assert_eq!(c.vault.lms_next_leaf(), LMS_BAND_START);
}

#[test]
fn band_rejects_jump_over_1() {
    let c = deploy();
    c.set_mark(LMS_BAND_START);
    let payload = BytesN::from_array(&c.e, &[7; 32]);
    let auth = c.owner_payload(&payload, 1, LMS_BAND_START + 2, true, true);
    assert_eq!(
        vault_error(c.check_auth(&payload, auth, &vec![&c.e, c.take_out()])),
        Some(VaultError::LeafJumpTooLarge as u32)
    );
}

#[test]
fn band_allows_16_sequential_exits() {
    let c = deploy();
    c.set_mark(LMS_BAND_START);
    for q in LMS_BAND_START..LMS_BAND_START + 16 {
        assert!(c.owner_take_out(q), "exit with leaf {q}");
    }
    assert_eq!(c.vault.lms_next_leaf(), LMS_BAND_START + 16);
}

#[test]
fn band_allows_one_unlanded_retry() {
    let c = deploy();
    c.set_mark(LMS_BAND_START);
    // Leaf 992 was signed but never landed; 993 is accepted.
    assert!(c.owner_take_out(LMS_BAND_START + 1));
    assert_eq!(c.vault.lms_next_leaf(), LMS_BAND_START + 2);
}

#[test]
fn reserved_band_rejects_keeper_management() {
    let c = deploy();
    c.set_mark(LMS_BAND_START);
    for f in ["grant_keeper", "update_keeper"] {
        let payload = BytesN::from_array(&c.e, &[8; 32]);
        let auth = c.owner_payload(&payload, 1, LMS_BAND_START, true, true);
        let r = c.check_auth(&payload, auth, &vec![&c.e, c.call_vault(f)]);
        assert_eq!(vault_error(r), Some(VaultError::LeafReserved as u32), "{f}");
    }
}

#[test]
fn reserved_band_allows_revoke_and_transfer() {
    let c = deploy();
    c.set_mark(LMS_BAND_START);
    let payload = BytesN::from_array(&c.e, &[8; 32]);
    let auth = c.owner_payload(&payload, 1, LMS_BAND_START, true, true);
    assert!(c
        .check_auth(&payload, auth, &vec![&c.e, c.call_vault("revoke_keeper")])
        .is_ok());
    assert!(c.owner_take_out(LMS_BAND_START + 1));
}

#[test]
fn mark_at_end_of_key_rejects_everything() {
    let c = deploy();
    c.set_mark(1024);
    let payload = BytesN::from_array(&c.e, &[1; 32]);
    let auth = c.owner_payload(&payload, 1, 1023, true, true);
    assert_eq!(
        vault_error(c.check_auth(&payload, auth, &vec![&c.e, c.take_out()])),
        Some(VaultError::StaleLmsLeaf as u32)
    );
}

#[test]
fn short_lms_signature_rejected() {
    let c = deploy();
    let payload = BytesN::from_array(&c.e, &[1; 32]);
    let mut auth = c.owner_payload(&payload, 1, 1, true, true);
    auth.signers
        .set(c.lms_signer(), Bytes::from_array(&c.e, &[0u8; 3]));
    assert_eq!(
        vault_error(c.check_auth(&payload, auth, &vec![&c.e, c.take_out()])),
        Some(VaultError::StaleLmsLeaf as u32)
    );
}

proptest! {
    /// From any mark, a client that always jumps as far as the contract
    /// allows still reaches the band with all 32 leaves, and inside the band
    /// at least 16 signatures can land.
    #[test]
    fn prop_band_always_keeps_16_signatures(start in 1u32..LMS_BAND_START, retry_every in 1u32..5) {
        let mut mark = start;
        // Worst client below the band: maximum jumps.
        while mark < LMS_BAND_START {
            let q = (mark + 16).min(LMS_BAND_START - 1);
            prop_assert!(check_lms_leaf(mark, q).is_ok());
            mark = q + 1;
        }
        prop_assert_eq!(mark, LMS_BAND_START);
        // Inside the band: every `retry_every`-th signature wastes one leaf.
        let mut landed = 0;
        let mut i = 0;
        while mark < 1024 {
            let q = if i % retry_every == 0 && mark + 1 < 1024 { mark + 1 } else { mark };
            prop_assert!(check_lms_leaf(mark, q).is_ok());
            mark = q + 1;
            landed += 1;
            i += 1;
        }
        prop_assert!(landed >= 16, "only {} signatures landed in the band", landed);
    }

    #[test]
    fn prop_leaf_rules_never_go_backwards_or_jump_far(mark in 0u32..1024, q in 0u32..1024) {
        match check_lms_leaf(mark, q) {
            Ok(()) => {
                prop_assert!(q >= mark);
                if mark < LMS_BAND_START {
                    prop_assert!(q <= mark + 16 && q < LMS_BAND_START);
                } else {
                    prop_assert!(q <= mark + 1);
                }
            }
            Err(VaultError::StaleLmsLeaf) => prop_assert!(q < mark),
            Err(VaultError::LeafJumpTooLarge) => prop_assert!(q > mark),
            Err(other) => prop_assert!(false, "unexpected {:?}", other),
        }
    }
}

// ------------------ keeper's pass ------------------

use bondfire_swap_guard::{min_out_floor, GuardError, SwapGuard, SwapGuardClient};
use soroban_sdk::{contract, contractimpl, symbol_short, testutils::Ledger as _};
use stellar_accounts::policies::{spending_limit, Policy};
use stellar_accounts::smart_account::ContextRule;

use crate::{
    KeeperGranted, KeeperInfo, KeeperRevoked, INSTANCE_EXTEND_AMOUNT, INSTANCE_TTL_THRESHOLD,
    MAX_GRANT, MIN_WEEKLY_LIMIT, PERIOD, PRICE_SCALE,
};

/// The OpenZeppelin spending-limit policy for these tests. It delegates to
/// the same `stellar_accounts::policies::spending_limit` functions as the
/// unmodified example in `contracts/core/spending-limit`, whose module is
/// private and so cannot be registered from here.
#[contract]
pub struct SpendingLimitPolicy;

#[contractimpl]
impl Policy for SpendingLimitPolicy {
    type AccountParams = spending_limit::SpendingLimitAccountParams;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        spending_limit::enforce(
            e,
            &context,
            &authenticated_signers,
            &context_rule,
            &smart_account,
        )
    }

    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        spending_limit::install(e, &install_params, &context_rule, &smart_account)
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        spending_limit::uninstall(e, &context_rule, &smart_account)
    }
}

#[contractimpl]
impl SpendingLimitPolicy {
    pub fn get_spending_limit_data(
        e: Env,
        context_rule_id: u32,
        smart_account: Address,
    ) -> spending_limit::SpendingLimitData {
        spending_limit::get_spending_limit_data(&e, context_rule_id, &smart_account)
    }

    pub fn set_spending_limit(
        e: Env,
        spending_limit: i128,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        spending_limit::set_spending_limit(&e, spending_limit, &context_rule, &smart_account)
    }
}

/// A test double of the pool: only its reserves, which set the spot price.
#[contract]
pub struct TestPool;

#[contractimpl]
impl TestPool {
    pub fn set_reserves(e: Env, reserves: Vec<u128>) {
        e.storage().instance().set(&symbol_short!("r"), &reserves);
    }

    pub fn get_reserves(e: Env) -> Vec<u128> {
        e.storage()
            .instance()
            .get(&symbol_short!("r"))
            .expect("reserves set by the test")
    }
}

const USDC: i128 = 10_000_000;
const AGENT_HASH: [u8; 32] = [0xa9; 32];
const WEEKLY: i128 = 20 * USDC;
/// Reserves as measured on mainnet on 15 Dec: USTRY (index 0), USDC (1).
const RESERVE_USTRY: u128 = 10_159_215_771_321;
const RESERVE_USDC: u128 = 10_987_297_531_219;

pub(crate) struct KeeperCamp {
    pub camp: Camp,
    pub guard: SwapGuardClient<'static>,
    pub limits: SpendingLimitPolicyClient<'static>,
    pub spot: i128,
}

fn keeper_camp() -> KeeperCamp {
    keeper_camp_in(Env::default())
}

/// An environment that writes no test snapshot, for property tests that
/// build one per case.
fn quiet_env() -> Env {
    Env::new_with_config(soroban_sdk::testutils::EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

fn keeper_camp_in(e: Env) -> KeeperCamp {
    let mut cfg = config(&e);
    cfg.pool = e.register(TestPool, ());
    TestPoolClient::new(&e, &cfg.pool).set_reserves(&vec![&e, RESERVE_USTRY, RESERVE_USDC]);
    keeper_camp_with(e, cfg)
}

/// A camp on the pool and tokens of `cfg`, with the real guard and
/// spending-limit code.
fn keeper_camp_with(e: Env, mut cfg: VaultConfig) -> KeeperCamp {
    e.ledger().set_sequence_number(10_000);
    cfg.swap_guard = e.register(SwapGuard, ());
    cfg.spending_limit = e.register(SpendingLimitPolicy, ());
    let guard = SwapGuardClient::new(&e, &cfg.swap_guard);
    let limits = SpendingLimitPolicyClient::new(&e, &cfg.spending_limit);
    let spot = (RESERVE_USDC as i128) * 10_000_000 / (RESERVE_USTRY as i128);
    let camp = deploy_with(e, cfg, 0);
    KeeperCamp {
        camp,
        guard,
        limits,
        spot,
    }
}

impl KeeperCamp {
    fn e(&self) -> &Env {
        &self.camp.e
    }

    fn agent_hash(&self) -> BytesN<32> {
        BytesN::from_array(self.e(), &AGENT_HASH)
    }

    fn agent_signer(&self) -> Signer {
        Signer::External(
            self.camp.config.mldsa_verifier.clone(),
            Bytes::from_array(self.e(), &AGENT_HASH),
        )
    }

    fn ceiling(&self) -> i128 {
        self.spot * 103 / 100
    }

    fn valid_until(&self) -> u32 {
        self.e().ledger().sequence() + MAX_GRANT
    }

    /// Grants with owner auth mocked; owner authorization itself is tested
    /// through `__check_auth` above.
    fn grant(&self, weekly: i128) -> KeeperInfo {
        self.e().mock_all_auths();
        self.camp.vault.grant_keeper(
            &self.agent_hash(),
            &weekly,
            &self.ceiling(),
            &self.valid_until(),
        );
        self.e().set_auths(&[]);
        self.camp.vault.keeper().expect("granted")
    }

    fn swap_ctx(&self, amount: i128, out_min: i128) -> Context {
        let e = self.e();
        let cfg = &self.camp.config;
        Context::Contract(ContractContext {
            contract: cfg.pool.clone(),
            fn_name: Symbol::new(e, "swap"),
            args: vec![
                e,
                self.camp.address().into_val(e),
                cfg.usdc_idx.into_val(e),
                cfg.ustry_idx.into_val(e),
                (amount as u128).into_val(e),
                (out_min as u128).into_val(e),
            ],
        })
    }

    fn pay_ctx(&self, contract: &Address, amount: i128) -> Context {
        let e = self.e();
        Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(e, "transfer"),
            args: vec![
                e,
                self.camp.address().into_val(e),
                self.camp.config.pool.into_val(e),
                amount.into_val(e),
            ],
        })
    }

    /// The agent's authorization of `contexts` under `rule_ids`.
    fn agent_auth(&self, payload: &BytesN<32>, rule_ids: Vec<u32>) -> AuthPayload {
        let e = self.e();
        let digest = self.camp.digest(payload, &rule_ids);
        let mut signers = Map::new(e);
        signers.set(
            self.agent_signer(),
            double_signature(e, &Bytes::from_array(e, &AGENT_HASH), &digest),
        );
        AuthPayload {
            signers,
            context_rule_ids: rule_ids,
        }
    }

    /// A keeper buy of `amount` USDC: the two contexts the host passes to
    /// `__check_auth` for `pool.swap` with its `usdc.transfer`, signed by the
    /// agent under the buy and pay rules.
    fn try_buy(
        &self,
        keeper: &KeeperInfo,
        amount: i128,
    ) -> Result<(), Result<SmartAccountError, soroban_sdk::InvokeError>> {
        let e = self.e();
        let out_min = min_out_floor(e, amount, keeper.max_price);
        let contexts = vec![
            e,
            self.swap_ctx(amount, out_min),
            self.pay_ctx(&self.camp.config.usdc, amount),
        ];
        let payload = BytesN::from_array(e, &[amount as u8; 32]);
        let auth = self.agent_auth(&payload, vec![e, keeper.buy_rule, keeper.pay_rule]);
        self.camp.check_auth(&payload, auth, &contexts)
    }

    /// A keeper buy of any `u128` amount, including amounts no client would
    /// sign (0, above the limit, `u128::MAX`). `out_min` is at the floor
    /// when the floor can be computed, else `u128::MAX`.
    fn try_buy_raw(&self, keeper: &KeeperInfo, amount: u128) -> bool {
        let e = self.e();
        let small = i128::try_from(amount)
            .ok()
            .filter(|a| a.checked_mul(PRICE_SCALE).is_some());
        let out_min = small.map_or(u128::MAX, |a| min_out_floor(e, a, keeper.max_price) as u128);
        let pay = i128::try_from(amount).unwrap_or(i128::MAX);
        let contexts = vec![
            e,
            self.swap_ctx_raw(amount, out_min),
            self.pay_ctx(&self.camp.config.usdc, pay),
        ];
        let payload = BytesN::from_array(e, &[amount as u8; 32]);
        let auth = self.agent_auth(&payload, vec![e, keeper.buy_rule, keeper.pay_rule]);
        self.camp.check_auth(&payload, auth, &contexts).is_ok()
    }

    fn swap_ctx_raw(&self, amount: u128, out_min: u128) -> Context {
        let e = self.e();
        let cfg = &self.camp.config;
        Context::Contract(ContractContext {
            contract: cfg.pool.clone(),
            fn_name: Symbol::new(e, "swap"),
            args: vec![
                e,
                self.camp.address().into_val(e),
                cfg.usdc_idx.into_val(e),
                cfg.ustry_idx.into_val(e),
                amount.into_val(e),
                out_min.into_val(e),
            ],
        })
    }

    /// Renews the pass with `weekly` as the limit (owner auth mocked).
    fn update(&self, weekly: i128) -> KeeperInfo {
        self.e().mock_all_auths();
        self.camp
            .vault
            .update_keeper(&weekly, &self.ceiling(), &self.valid_until());
        self.e().set_auths(&[]);
        self.camp.vault.keeper().expect("granted")
    }

    /// Revokes the pass (owner auth mocked).
    fn revoke(&self) {
        self.e().mock_all_auths();
        self.camp.vault.revoke_keeper();
        self.e().set_auths(&[]);
    }

    fn advance(&self, ledgers: u32) {
        let now = self.e().ledger().sequence();
        self.e().ledger().set_sequence_number(now + ledgers);
    }
}

#[test]
fn grant_installs_two_guarded_rules() {
    let k = keeper_camp();
    k.e().mock_all_auths();
    let valid_until = k.valid_until();
    k.camp
        .vault
        .grant_keeper(&k.agent_hash(), &WEEKLY, &k.ceiling(), &valid_until);
    let events = k.e().events().all();
    assert!(events.events().contains(
        &KeeperGranted {
            agent_key_hash: k.agent_hash(),
            weekly_limit: WEEKLY,
            max_price: k.ceiling(),
            valid_until,
            spot: k.spot
        }
        .to_xdr(k.e(), &k.camp.address())
    ));
    let keeper = k.camp.vault.keeper().expect("granted");
    assert_eq!((keeper.buy_rule, keeper.pay_rule), (1, 2));
    assert_eq!(
        (keeper.weekly_limit, keeper.max_price),
        (WEEKLY, k.ceiling())
    );

    let buy = k.camp.vault.get_context_rule(&1);
    assert_eq!(
        buy.context_type,
        ContextRuleType::CallContract(k.camp.config.pool.clone())
    );
    assert_eq!(buy.signers, vec![k.e(), k.agent_signer()]);
    assert_eq!(buy.policies, vec![k.e(), k.camp.config.swap_guard.clone()]);
    assert_eq!(buy.valid_until, Some(keeper.valid_until));
    let pay = k.camp.vault.get_context_rule(&2);
    assert_eq!(
        pay.context_type,
        ContextRuleType::CallContract(k.camp.config.usdc.clone())
    );
    assert_eq!(pay.policies.len(), 2);
    assert!(pay.policies.contains(&k.camp.config.spending_limit));
    assert!(pay.policies.contains(&k.camp.config.swap_guard));

    let guard_rule = k
        .guard
        .rule(&k.camp.address(), &1)
        .expect("guard installed");
    assert_eq!(
        (guard_rule.per_buy_max, guard_rule.max_price),
        (WEEKLY, k.ceiling())
    );
    assert_eq!(
        k.limits
            .get_spending_limit_data(&2, &k.camp.address())
            .spending_limit,
        WEEKLY
    );
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn grant_requires_owner() {
    let k = keeper_camp();
    k.camp
        .vault
        .grant_keeper(&k.agent_hash(), &WEEKLY, &k.ceiling(), &k.valid_until());
}

#[test]
fn grant_twice_fails_keeper_exists() {
    let k = keeper_camp();
    k.grant(WEEKLY);
    k.e().mock_all_auths();
    let r = k
        .camp
        .vault
        .try_grant_keeper(&k.agent_hash(), &WEEKLY, &k.ceiling(), &k.valid_until());
    assert_eq!(r.err(), Some(Ok(VaultError::KeeperExists.into())));
}

fn grant_error(
    k: &KeeperCamp,
    agent: &BytesN<32>,
    weekly: i128,
    price: i128,
    valid_until: u32,
) -> Option<VaultError> {
    k.e().mock_all_auths();
    match k
        .camp
        .vault
        .try_grant_keeper(agent, &weekly, &price, &valid_until)
    {
        Err(Ok(err)) => VaultError::try_from(err).ok(),
        _ => None,
    }
}

#[test]
fn grant_rejects_limit_over_max() {
    let k = keeper_camp();
    let (a, p, v) = (k.agent_hash(), k.ceiling(), k.valid_until());
    assert_eq!(
        grant_error(&k, &a, MAX_WEEKLY_LIMIT + 1, p, v),
        Some(VaultError::InvalidLimit)
    );
    assert_eq!(
        grant_error(&k, &a, USDC - 1, p, v),
        Some(VaultError::InvalidLimit)
    );
    assert_eq!(grant_error(&k, &a, 0, p, v), Some(VaultError::InvalidLimit));
}

#[test]
fn grant_rejects_price_over_spot_bound() {
    let k = keeper_camp();
    let (a, v) = (k.agent_hash(), k.valid_until());
    let bound = k.spot * 105 / 100;
    assert_eq!(
        grant_error(&k, &a, WEEKLY, bound + 1, v),
        Some(VaultError::InvalidPrice)
    );
    assert_eq!(
        grant_error(&k, &a, WEEKLY, 0, v),
        Some(VaultError::InvalidPrice)
    );
    assert_eq!(grant_error(&k, &a, WEEKLY, bound, v), None);
}

#[test]
fn grant_rejects_expiry_over_max() {
    let k = keeper_camp();
    let (a, p) = (k.agent_hash(), k.ceiling());
    let now = k.e().ledger().sequence();
    assert_eq!(
        grant_error(&k, &a, WEEKLY, p, now + MAX_GRANT + 1),
        Some(VaultError::InvalidExpiry)
    );
    assert_eq!(
        grant_error(&k, &a, WEEKLY, p, now),
        Some(VaultError::InvalidExpiry)
    );
}

#[test]
fn grant_rejects_owner_key_as_agent() {
    let k = keeper_camp();
    let owner = BytesN::from_array(k.e(), &OWNER_MLDSA_HASH);
    assert_eq!(
        grant_error(&k, &owner, WEEKLY, k.ceiling(), k.valid_until()),
        Some(VaultError::AgentKeyIsOwnerKey)
    );
}

#[test]
fn grant_rejects_empty_pool() {
    let k = keeper_camp();
    TestPoolClient::new(k.e(), &k.camp.config.pool).set_reserves(&vec![k.e(), 0u128, RESERVE_USDC]);
    assert_eq!(
        grant_error(&k, &k.agent_hash(), WEEKLY, 10_000_000, k.valid_until()),
        Some(VaultError::InvalidPrice)
    );
}

#[test]
fn update_applies_same_spot_bound() {
    let k = keeper_camp();
    k.grant(WEEKLY);
    k.e().mock_all_auths();
    let r = k
        .camp
        .vault
        .try_update_keeper(&WEEKLY, &(k.spot * 105 / 100 + 1), &k.valid_until());
    assert_eq!(r.err(), Some(Ok(VaultError::InvalidPrice.into())));
}

#[test]
fn update_and_revoke_need_a_keeper() {
    let k = keeper_camp();
    k.e().mock_all_auths();
    assert_eq!(
        k.camp
            .vault
            .try_update_keeper(&WEEKLY, &k.ceiling(), &k.valid_until())
            .err(),
        Some(Ok(VaultError::NoKeeper.into()))
    );
    assert_eq!(
        k.camp.vault.try_revoke_keeper().err(),
        Some(Ok(VaultError::NoKeeper.into()))
    );
}

// ------------------ the agent path ------------------

#[test]
fn agent_buy_within_limit_ok() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    assert!(k.try_buy(&keeper, 15 * USDC).is_ok());
    let stats = k.guard.stats(&k.camp.address());
    assert_eq!((stats.buys, stats.usdc_in), (1, 15 * USDC));
    assert_eq!(
        k.limits
            .get_spending_limit_data(&keeper.pay_rule, &k.camp.address())
            .cached_total_spent,
        15 * USDC
    );
}

#[test]
fn agent_buy_over_limit_fails() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    assert!(k.try_buy(&keeper, 15 * USDC).is_ok());
    k.advance(1);
    // 15 + 10 > 20: OpenZeppelin's SpendingLimitExceeded (3221).
    assert_eq!(
        vault_error(k.try_buy(&keeper, 10 * USDC)),
        Some(spending_limit::SpendingLimitError::SpendingLimitExceeded as u32)
    );
    assert!(k.try_buy(&keeper, 5 * USDC).is_ok());
}

#[test]
fn agent_limit_rolls_after_period() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    assert!(k.try_buy(&keeper, WEEKLY).is_ok());
    k.advance(PERIOD - 1);
    assert!(k.try_buy(&keeper, USDC).is_err());
    k.advance(1);
    assert!(k.try_buy(&keeper, WEEKLY).is_ok());
}

#[test]
fn renew_does_not_reset_weekly_window() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    assert!(k.try_buy(&keeper, WEEKLY).is_ok());
    k.advance(100);
    k.e().mock_all_auths();
    k.camp
        .vault
        .update_keeper(&WEEKLY, &k.ceiling(), &k.valid_until());
    k.e().set_auths(&[]);
    let renewed = k.camp.vault.keeper().expect("still granted");
    assert_eq!(
        (renewed.buy_rule, renewed.pay_rule),
        (keeper.buy_rule, keeper.pay_rule)
    );
    k.advance(1);
    assert!(
        k.try_buy(&renewed, USDC).is_err(),
        "the window of the first buy still applies"
    );
}

#[test]
fn update_raises_limit_at_once() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    assert!(k.try_buy(&keeper, WEEKLY).is_ok());
    k.e().mock_all_auths();
    k.camp
        .vault
        .update_keeper(&(2 * WEEKLY), &k.ceiling(), &k.valid_until());
    k.e().set_auths(&[]);
    k.advance(1);
    let keeper = k.camp.vault.keeper().expect("granted");
    assert!(k.try_buy(&keeper, WEEKLY).is_ok());
    assert!(k.try_buy(&keeper, USDC).is_err());
}

#[test]
fn update_on_expired_rules_revives() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    k.advance(keeper.valid_until - k.e().ledger().sequence() + 1);
    assert_eq!(
        vault_error(k.try_buy(&keeper, USDC)),
        Some(SmartAccountError::UnvalidatedContext as u32)
    );
    k.e().mock_all_auths();
    k.camp
        .vault
        .update_keeper(&WEEKLY, &k.ceiling(), &k.valid_until());
    k.e().set_auths(&[]);
    assert!(k
        .try_buy(&k.camp.vault.keeper().expect("granted"), USDC)
        .is_ok());
}

#[test]
fn revoke_removes_both_rules() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    k.e().mock_all_auths();
    k.camp.vault.revoke_keeper();
    let events = k.e().events().all();
    assert!(events.events().contains(
        &KeeperRevoked {
            buy_rule: 1,
            pay_rule: 2
        }
        .to_xdr(k.e(), &k.camp.address())
    ));
    k.e().set_auths(&[]);
    assert!(k.camp.vault.keeper().is_none());
    assert!(k.camp.vault.try_get_context_rule(&1).is_err());
    assert!(k.camp.vault.try_get_context_rule(&2).is_err());
    assert!(k.guard.rule(&k.camp.address(), &1).is_none());
    assert!(k.try_buy(&keeper, USDC).is_err(), "agent_revoked_fails");
    // Rule 0 is untouched.
    assert_eq!(k.camp.vault.get_context_rule(&0).signers.len(), 2);
}

#[test]
fn revoke_then_grant_again_ok() {
    let k = keeper_camp();
    let first = k.grant(WEEKLY);
    assert!(k.try_buy(&first, USDC).is_ok());
    k.e().mock_all_auths();
    k.camp.vault.revoke_keeper();
    k.e().set_auths(&[]);
    let second = k.grant(WEEKLY);
    assert_eq!((second.buy_rule, second.pay_rule), (3, 4));
    // regrant_does_not_reset_weekly_window: the guard carries the window.
    k.advance(1);
    let early = k.try_buy(&second, USDC);
    assert_eq!(vault_error(early), Some(GuardError::TooEarly as u32));
    k.advance(PERIOD);
    assert!(k.try_buy(&second, USDC).is_ok());
}

#[test]
fn agent_cannot_use_rule_0() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    let e = k.e();
    let amount = USDC;
    let contexts = vec![
        e,
        k.swap_ctx(amount, min_out_floor(e, amount, keeper.max_price)),
        k.pay_ctx(&k.camp.config.usdc, amount),
    ];
    let payload = BytesN::from_array(e, &[1; 32]);
    let auth = k.agent_auth(&payload, vec![e, 0, 0]);
    // Rule 0 has no policy, so OpenZeppelin requires both owner signers.
    assert_eq!(
        vault_error(k.camp.check_auth(&payload, auth, &contexts)),
        Some(SmartAccountError::UnvalidatedContext as u32)
    );
}

#[test]
fn agent_cannot_transfer_ustry() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    let e = k.e();
    let contexts = vec![e, k.pay_ctx(&k.camp.config.ustry, USDC)];
    let payload = BytesN::from_array(e, &[2; 32]);
    for rule in [keeper.buy_rule, keeper.pay_rule] {
        let auth = k.agent_auth(&payload, vec![e, rule]);
        assert_eq!(
            vault_error(k.camp.check_auth(&payload, auth, &contexts)),
            Some(SmartAccountError::UnvalidatedContext as u32)
        );
    }
}

#[test]
fn agent_cannot_call_vault() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    let e = k.e();
    for f in ["grant_keeper", "update_keeper", "revoke_keeper"] {
        let contexts = vec![e, k.camp.call_vault(f)];
        let payload = BytesN::from_array(e, &[3; 32]);
        let auth = k.agent_auth(&payload, vec![e, keeper.buy_rule]);
        assert_eq!(
            vault_error(k.camp.check_auth(&payload, auth, &contexts)),
            Some(SmartAccountError::UnvalidatedContext as u32),
            "{f}"
        );
    }
}

#[test]
fn agent_cannot_call_policy() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    let e = k.e();
    let call = Context::Contract(ContractContext {
        contract: k.camp.config.swap_guard.clone(),
        fn_name: Symbol::new(e, "set_terms"),
        args: Vec::new(e),
    });
    let payload = BytesN::from_array(e, &[4; 32]);
    let auth = k.agent_auth(&payload, vec![e, keeper.pay_rule]);
    assert_eq!(
        vault_error(k.camp.check_auth(&payload, auth, &vec![e, call])),
        Some(SmartAccountError::UnvalidatedContext as u32)
    );
}

/// The keeper cannot move the owner's LMS mark, so it cannot burn the
/// owner's leaves: an LMS signer in a keeper payload, its own key or the
/// owner's with a signature that is not the owner's, is outside the keeper
/// rules and refused, and the refusal reverts the mark.
#[test]
fn agent_cannot_move_lms_mark() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    let e = k.e();
    let contexts = vec![
        e,
        k.swap_ctx(USDC, min_out_floor(e, USDC, keeper.max_price)),
        k.pay_ctx(&k.camp.config.usdc, USDC),
    ];
    let payload = BytesN::from_array(e, &[9; 32]);
    let rule_ids = vec![e, keeper.buy_rule, keeper.pay_rule];
    let digest = to_vec(&k.camp.digest(&payload, &rule_ids));
    // The furthest leaf the mark would accept.
    let far = k.camp.vault.lms_next_leaf() + 16;
    let strangers_key = Signer::External(
        k.camp.config.lms_verifier.clone(),
        Bytes::from_array(e, &stranger_lms().public_key()),
    );
    for signer in [strangers_key, k.camp.lms_signer()] {
        let mut auth = k.agent_auth(&payload, rule_ids.clone());
        auth.signers.set(
            signer,
            Bytes::from_slice(e, &stranger_lms().sign(far, &digest)),
        );
        assert_eq!(
            vault_error(k.camp.check_auth(&payload, auth, &contexts)),
            Some(SmartAccountError::UnauthorizedSigner as u32)
        );
        assert_eq!(k.camp.vault.lms_next_leaf(), 1);
    }
    assert!(k.try_buy(&keeper, USDC).is_ok());
    assert_eq!(k.camp.vault.lms_next_leaf(), 1);
}

/// The keeper's USDC can only go to the pool, paying the swap it signed:
/// the same buy paying anyone else is refused.
#[test]
fn agent_cannot_pay_usdc_to_anyone_but_the_pool() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    let e = k.e();
    let to_stranger = Context::Contract(ContractContext {
        contract: k.camp.config.usdc.clone(),
        fn_name: Symbol::new(e, "transfer"),
        args: vec![
            e,
            k.camp.address().into_val(e),
            Address::generate(e).into_val(e),
            USDC.into_val(e),
        ],
    });
    let contexts = vec![
        e,
        k.swap_ctx(USDC, min_out_floor(e, USDC, keeper.max_price)),
        to_stranger,
    ];
    let payload = BytesN::from_array(e, &[8; 32]);
    let auth = k.agent_auth(&payload, vec![e, keeper.buy_rule, keeper.pay_rule]);
    assert_eq!(
        vault_error(k.camp.check_auth(&payload, auth, &contexts)),
        Some(GuardError::WrongAccount as u32)
    );
    assert_eq!(k.guard.stats(&k.camp.address()).buys, 0);
}

#[test]
fn agent_swap_without_transfer_records_nothing() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    let e = k.e();
    let contexts = vec![
        e,
        k.swap_ctx(USDC, min_out_floor(e, USDC, keeper.max_price)),
    ];
    let payload = BytesN::from_array(e, &[5; 32]);
    let auth = k.agent_auth(&payload, vec![e, keeper.buy_rule]);
    assert!(k.camp.check_auth(&payload, auth, &contexts).is_ok());
    assert_eq!(k.guard.stats(&k.camp.address()).buys, 0);
}

#[test]
fn agent_transfer_without_swap_fails() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    let e = k.e();
    let contexts = vec![e, k.pay_ctx(&k.camp.config.usdc, USDC)];
    let payload = BytesN::from_array(e, &[6; 32]);
    let auth = k.agent_auth(&payload, vec![e, keeper.pay_rule]);
    assert_eq!(
        vault_error(k.camp.check_auth(&payload, auth, &contexts)),
        Some(GuardError::UnpairedTransfer as u32)
    );
}

#[test]
fn owner_sig_bound_to_rule_ids() {
    let k = keeper_camp();
    k.grant(WEEKLY);
    let e = k.e();
    let payload = BytesN::from_array(e, &[7; 32]);
    let contexts = vec![e, k.pay_ctx(&k.camp.config.usdc, USDC)];
    // Owner signatures made for rule 0, presented with rule id 2.
    let mut auth = k.camp.owner_payload(&payload, 1, 1, true, true);
    auth.context_rule_ids = vec![e, 2];
    assert!(k.camp.check_auth(&payload, auth, &contexts).is_err());
    assert_eq!(k.camp.vault.lms_next_leaf(), 1);
}

#[test]
fn owner_can_take_out_while_keeper_granted() {
    let k = keeper_camp();
    k.grant(WEEKLY);
    assert!(k.camp.owner_take_out(1));
}

#[test]
fn agent_buy_before_not_before_fails() {
    let k = keeper_camp();
    let first = k.grant(WEEKLY);
    assert!(k.try_buy(&first, USDC).is_ok());
    let bought_at = k.e().ledger().sequence();
    k.revoke();
    let second = k.grant(WEEKLY);
    let not_before = bought_at + PERIOD;
    assert_eq!(
        k.guard
            .rule(&k.camp.address(), &second.buy_rule)
            .expect("installed")
            .not_before,
        not_before
    );
    k.advance(not_before - 1 - k.e().ledger().sequence());
    assert_eq!(
        vault_error(k.try_buy(&second, USDC)),
        Some(GuardError::TooEarly as u32)
    );
    k.advance(1);
    assert!(k.try_buy(&second, USDC).is_ok());
}

#[test]
fn regrant_does_not_reset_weekly_window() {
    let k = keeper_camp();
    let first = k.grant(WEEKLY);
    assert!(k.try_buy(&first, WEEKLY).is_ok());
    let bought_at = k.e().ledger().sequence();
    k.advance(10);
    k.revoke();
    // The new grant has fresh rules with an empty spending history, and
    // even a higher limit; the guard still keeps the old window closed.
    let second = k.grant(2 * WEEKLY);
    for at in [
        bought_at + 11,
        bought_at + PERIOD / 2,
        bought_at + PERIOD - 1,
    ] {
        k.e().ledger().set_sequence_number(at);
        assert!(
            k.try_buy(&second, USDC).is_err(),
            "inside the window at {at}"
        );
    }
    k.advance(1);
    assert!(k.try_buy(&second, 2 * WEEKLY).is_ok());
}

#[test]
fn agent_rule_expired_fails() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    // Valid up to and including `valid_until`.
    k.advance(keeper.valid_until - k.e().ledger().sequence());
    assert!(k.try_buy(&keeper, USDC).is_ok());
    k.advance(1);
    assert_eq!(
        vault_error(k.try_buy(&keeper, USDC)),
        Some(SmartAccountError::UnvalidatedContext as u32)
    );
}

#[test]
fn agent_revoked_fails() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    assert!(k.try_buy(&keeper, USDC).is_ok());
    k.revoke();
    k.advance(1);
    assert!(k.try_buy(&keeper, USDC).is_err());
    // Nor under any other rule id the agent might try.
    for rules in [[0u32, 0], [keeper.buy_rule, 0], [0, keeper.pay_rule]] {
        let e = k.e();
        let contexts = vec![
            e,
            k.swap_ctx(USDC, min_out_floor(e, USDC, keeper.max_price)),
            k.pay_ctx(&k.camp.config.usdc, USDC),
        ];
        let payload = BytesN::from_array(e, &[0x5a; 32]);
        let auth = k.agent_auth(&payload, vec![e, rules[0], rules[1]]);
        assert!(k.camp.check_auth(&payload, auth, &contexts).is_err());
    }
    assert_eq!(k.guard.stats(&k.camp.address()).buys, 1);
}

#[test]
fn update_keeps_rule_ids_and_history() {
    let k = keeper_camp();
    let keeper = k.grant(WEEKLY);
    assert!(k.try_buy(&keeper, 15 * USDC).is_ok());
    let history = k
        .limits
        .get_spending_limit_data(&keeper.pay_rule, &k.camp.address())
        .spending_history;
    k.advance(50);
    let updated = k.update(WEEKLY / 2);

    assert_eq!(
        (updated.buy_rule, updated.pay_rule),
        (keeper.buy_rule, keeper.pay_rule)
    );
    assert_eq!(updated.agent_key_hash, keeper.agent_key_hash);
    assert_eq!(updated.weekly_limit, WEEKLY / 2);
    assert_eq!(k.camp.vault.get_context_rules_count(), 3);
    let data = k
        .limits
        .get_spending_limit_data(&keeper.pay_rule, &k.camp.address());
    assert_eq!(data.spending_history, history);
    assert_eq!(
        (data.spending_limit, data.cached_total_spent),
        (WEEKLY / 2, 15 * USDC)
    );
    let stats = k.guard.stats(&k.camp.address());
    assert_eq!((stats.buys, stats.usdc_in), (1, 15 * USDC));
    for rule in [keeper.buy_rule, keeper.pay_rule] {
        let r = k.guard.rule(&k.camp.address(), &rule).expect("installed");
        assert_eq!((r.per_buy_max, r.not_before), (WEEKLY / 2, 0));
    }
    // 15 already spent is over the new limit of 10: nothing more this week.
    assert!(k.try_buy(&updated, USDC).is_err());
}

// ------------------ owner calls with real signatures ------------------

use soroban_sdk::xdr::{
    self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
    ScAddress, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
    SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
};
use soroban_sdk::TryFromVal;

impl Camp {
    /// The authorization entry a client attaches to call `fn_name(args)` on
    /// the vault as the owner: the host computes the signature payload from
    /// it and runs `__check_auth` with both owner signatures (LMS leaf `q`).
    fn owner_entry(&self, fn_name: &str, args: Vec<Val>, q: u32) -> SorobanAuthorizationEntry {
        let root = invocation(&self.e, &self.address(), fn_name, args, std::vec![]);
        signed_entry(&self.e, &self.address(), i64::from(q), root, |payload| {
            self.owner_payload(payload, 1, q, true, true)
        })
    }
}

/// One call of an authorization entry, with the calls signed under it.
fn invocation(
    e: &Env,
    contract: &Address,
    fn_name: &str,
    args: Vec<Val>,
    sub_invocations: std::vec::Vec<SorobanAuthorizedInvocation>,
) -> SorobanAuthorizedInvocation {
    let args: std::vec::Vec<ScVal> = args
        .iter()
        .map(|v| ScVal::try_from_val(e, &v).expect("argument converts"))
        .collect();
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: ScAddress::from(contract),
            function_name: fn_name.try_into().expect("symbol"),
            args: args.try_into().expect("few arguments"),
        }),
        sub_invocations: sub_invocations.try_into().expect("few calls"),
    }
}

/// The authorization entry of `address` for `root_invocation`, signed by
/// `sign` over the payload the host computes from it.
fn signed_entry(
    e: &Env,
    address: &Address,
    nonce: i64,
    root_invocation: SorobanAuthorizedInvocation,
    sign: impl FnOnce(&BytesN<32>) -> AuthPayload,
) -> SorobanAuthorizationEntry {
    let expiry = e.ledger().sequence() + 100;
    let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: xdr::Hash(e.ledger().network_id().to_array()),
        nonce,
        signature_expiration_ledger: expiry,
        invocation: root_invocation.clone(),
    });
    let preimage = preimage.to_xdr(Limits::none()).expect("encodes");
    let payload = e
        .crypto()
        .sha256(&Bytes::from_slice(e, &preimage))
        .to_bytes();
    let auth: Val = sign(&payload).into_val(e);
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: ScAddress::from(address),
            nonce,
            signature_expiration_ledger: expiry,
            signature: ScVal::try_from_val(e, &auth).expect("payload converts"),
        }),
        root_invocation,
    }
}

impl KeeperCamp {
    fn grant_args(&self, weekly: i128) -> Vec<Val> {
        let e = self.e();
        vec![
            e,
            self.agent_hash().into_val(e),
            weekly.into_val(e),
            self.ceiling().into_val(e),
            self.valid_until().into_val(e),
        ]
    }
}

#[test]
fn mark_reverts_when_tx_fails() {
    let k = keeper_camp();
    let (e, vault) = (k.e(), &k.camp.vault);
    assert_eq!(vault.lms_next_leaf(), 1);

    // Both owner signatures are valid and `__check_auth` moves the mark to
    // 2, but the call then fails on its limit: the mark is reverted.
    let bad = k.grant_args(MAX_WEEKLY_LIMIT + 1);
    e.set_auths(&[k.camp.owner_entry("grant_keeper", bad, 1)]);
    let r = vault.try_grant_keeper(
        &k.agent_hash(),
        &(MAX_WEEKLY_LIMIT + 1),
        &k.ceiling(),
        &k.valid_until(),
    );
    assert_eq!(r.err(), Some(Ok(VaultError::InvalidLimit.into())));
    assert_eq!(vault.lms_next_leaf(), 1, "the failed call left no mark");
    assert!(vault.keeper().is_none());

    // The chain keeps no record of the failed attempt, but its signature for
    // leaf 1 is now public: signing another message with leaf 1 would be
    // the reuse LMS forbids. The client moves to the next leaf itself.
    e.set_auths(&[k.camp.owner_entry("grant_keeper", k.grant_args(WEEKLY), 2)]);
    vault.grant_keeper(&k.agent_hash(), &WEEKLY, &k.ceiling(), &k.valid_until());
    assert_eq!(vault.lms_next_leaf(), 3);
    assert!(vault.keeper().is_some());
}

#[test]
fn instance_ttl_extended_on_use() {
    use soroban_sdk::testutils::storage::Instance as _;
    let k = keeper_camp();
    let (e, address) = (k.e(), k.camp.address());
    let ttl = || e.as_contract(&address, || e.storage().instance().get_ttl());
    // Lets the TTL fall below the threshold, then checks that `step`
    // extends it to the full amount.
    let check = |name: &str, step: &dyn Fn()| {
        let now = e.ledger().sequence();
        let live_until = now + ttl();
        let target = live_until.saturating_sub(INSTANCE_TTL_THRESHOLD);
        if target > now {
            e.ledger().set_sequence_number(target);
        }
        assert!(ttl() <= INSTANCE_TTL_THRESHOLD, "{name}: below threshold");
        step();
        assert_eq!(ttl(), INSTANCE_EXTEND_AMOUNT, "{name}");
    };

    check("owner __check_auth", &|| assert!(k.camp.owner_take_out(1)));
    check("grant_keeper", &|| {
        k.grant(WEEKLY);
    });
    check("agent __check_auth", &|| {
        let keeper = k.camp.vault.keeper().expect("granted");
        assert!(k.try_buy(&keeper, USDC).is_ok());
    });
    check("update_keeper", &|| {
        k.update(WEEKLY);
    });
    check("revoke_keeper", &|| k.revoke());
}

// ------------------ a leaked agent key, with real calls ------------------

use soroban_sdk::{
    contracttype,
    token::{StellarAssetClient, TokenClient},
};

/// A test double of the pool that trades: it takes the user's authorization
/// of `swap`, pulls `in_amount`, pays out at the constant-product price less
/// the 0.3% fee and refuses below `out_min`, as the real pool does.
#[contract]
pub struct TradingPool;

#[contractimpl]
impl TradingPool {
    pub fn set_tokens(e: Env, tokens: Vec<Address>) {
        e.storage().instance().set(&symbol_short!("t"), &tokens);
    }

    pub fn get_reserves(e: Env) -> Vec<u128> {
        let tokens: Vec<Address> = e
            .storage()
            .instance()
            .get(&symbol_short!("t"))
            .expect("tokens set by the test");
        let me = e.current_contract_address();
        Vec::from_iter(
            &e,
            tokens
                .iter()
                .map(|t| TokenClient::new(&e, &t).balance(&me) as u128),
        )
    }

    pub fn swap(
        e: Env,
        user: Address,
        in_idx: u32,
        out_idx: u32,
        in_amount: u128,
        out_min: u128,
    ) -> u128 {
        user.require_auth();
        let tokens: Vec<Address> = e
            .storage()
            .instance()
            .get(&symbol_short!("t"))
            .expect("tokens set by the test");
        let reserves = Self::get_reserves(e.clone());
        let token = |i| TokenClient::new(&e, &tokens.get(i).expect("a token"));
        let reserve = |i| reserves.get(i).expect("a reserve");
        let out = reserve(out_idx) * in_amount / (reserve(in_idx) + in_amount) * 997 / 1000;
        assert!(out >= out_min, "below out_min");
        let me = e.current_contract_address();
        token(in_idx).transfer(&user, &me, &(in_amount as i128));
        token(out_idx).transfer(&me, &user, &(out as i128));
        out
    }
}

/// One call a thief makes with the agent's signatures.
#[contracttype]
#[derive(Clone)]
pub enum Move {
    /// `pool.swap` of this much USDC.
    Swap(i128),
    /// A swap whose transaction frame fails after it, with the failure
    /// caught: the host rolls the swap and its authorization back.
    SwapRolledBack(i128),
    /// A bare `usdc.transfer(camp, pool, amount)`.
    Pay(i128),
}

/// The failure `swap_and_fail` ends with once its swap went through.
const AFTER_THE_SWAP: soroban_sdk::Error = soroban_sdk::Error::from_contract_error(1);

/// What the thief calls.
#[contracttype]
#[derive(Clone)]
pub struct Target {
    pub camp: Address,
    pub pool: Address,
    pub usdc: Address,
    pub max_price: i128,
    /// A second `Thief`, whose failure the first one catches.
    pub helper: Address,
}

/// A contract anyone can deploy, making several calls in one transaction.
#[contract]
pub struct Thief;

#[contractimpl]
impl Thief {
    pub fn run(e: Env, target: Target, moves: Vec<Move>) {
        for m in moves.iter() {
            match m {
                Move::Swap(amount) => {
                    let out_min = min_out_floor(&e, amount, target.max_price) as u128;
                    TradingPoolClient::new(&e, &target.pool).swap(
                        &target.camp,
                        &1,
                        &0,
                        &(amount as u128),
                        &out_min,
                    );
                }
                Move::SwapRolledBack(amount) => {
                    let failed =
                        ThiefClient::new(&e, &target.helper).try_swap_and_fail(&target, &amount);
                    assert_eq!(failed, Err(Ok(AFTER_THE_SWAP)));
                }
                Move::Pay(amount) => {
                    TokenClient::new(&e, &target.usdc).transfer(
                        &target.camp,
                        &target.pool,
                        &amount,
                    );
                }
            }
        }
    }

    pub fn swap_and_fail(e: Env, target: Target, amount: i128) {
        Self::run(e.clone(), target, vec![&e, Move::Swap(amount)]);
        soroban_sdk::panic_with_error!(&e, AFTER_THE_SWAP);
    }
}

/// A call the agent signs: a swap or a payment, with the calls under it.
enum Signed {
    Swap(i128, std::vec::Vec<Signed>),
    Pay(i128, std::vec::Vec<Signed>),
}

fn swap(amount: i128, subs: std::vec::Vec<Signed>) -> Signed {
    Signed::Swap(amount, subs)
}

fn pay(amount: i128) -> Signed {
    Signed::Pay(amount, std::vec![])
}

/// The swap a keeper signs: `pool.swap` and the payment the pool pulls.
fn buy(amount: i128) -> Signed {
    swap(amount, std::vec![pay(amount)])
}

/// A camp with 100 USDC and a pass for all of it, real token contracts and a
/// pool that trades.
struct LeakedKey {
    k: KeeperCamp,
    keeper: KeeperInfo,
    thief: ThiefClient<'static>,
    helper: Address,
}

const HOLDING: i128 = 100 * USDC;

fn leaked_key() -> LeakedKey {
    let e = Env::default();
    e.mock_all_auths();
    let issuer = Address::generate(&e);
    let mut cfg = config(&e);
    cfg.usdc = e
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    cfg.ustry = e.register_stellar_asset_contract_v2(issuer).address();
    cfg.pool = e.register(TradingPool, ());
    let mint = |token: &Address, to: &Address, amount: i128| {
        StellarAssetClient::new(&e, token).mint(to, &amount);
    };
    TradingPoolClient::new(&e, &cfg.pool).set_tokens(&vec![
        &e,
        cfg.ustry.clone(),
        cfg.usdc.clone(),
    ]);
    mint(&cfg.ustry, &cfg.pool, RESERVE_USTRY as i128);
    mint(&cfg.usdc, &cfg.pool, RESERVE_USDC as i128);
    let k = keeper_camp_with(e.clone(), cfg);
    mint(&k.camp.config.usdc, &k.camp.address(), HOLDING);
    let thief = ThiefClient::new(&e, &e.register(Thief, ()));
    let keeper = k.grant(HOLDING);
    let helper = e.register(Thief, ());
    LeakedKey {
        k,
        keeper,
        thief,
        helper,
    }
}

impl LeakedKey {
    /// The signed call tree, and in `rules` the rule of each of its calls in
    /// the order the host passes them.
    fn tree(&self, call: &Signed, rules: &mut Vec<u32>) -> SorobanAuthorizedInvocation {
        let e = self.k.e();
        let (context, rule, subs) = match call {
            Signed::Swap(amount, subs) => {
                let out_min = min_out_floor(e, *amount, self.keeper.max_price);
                let context = self.k.swap_ctx(*amount, out_min);
                (context, self.keeper.buy_rule, subs)
            }
            Signed::Pay(amount, subs) => {
                let context = self.k.pay_ctx(&self.k.camp.config.usdc, *amount);
                (context, self.keeper.pay_rule, subs)
            }
        };
        let Context::Contract(c) = context else {
            unreachable!("both are contract calls")
        };
        rules.push_back(rule);
        let subs = subs.iter().map(|s| self.tree(s, rules)).collect();
        let fn_name = std::string::ToString::to_string(&c.fn_name);
        invocation(e, &c.contract, &fn_name, c.args, subs)
    }

    /// Makes `moves` in one transaction, with one authorization entry of the
    /// camp for each of `signed`. Whether it lands.
    fn run(&self, signed: &[Signed], moves: &[Move]) -> bool {
        let e = self.k.e();
        let entries: std::vec::Vec<_> = signed
            .iter()
            .enumerate()
            .map(|(i, call)| {
                let mut rules = Vec::new(e);
                let root = self.tree(call, &mut rules);
                let nonce = i64::from(e.ledger().sequence()) * 100 + i as i64;
                signed_entry(e, &self.k.camp.address(), nonce, root, |payload| {
                    self.k.agent_auth(payload, rules)
                })
            })
            .collect();
        e.set_auths(&entries);
        let target = Target {
            camp: self.k.camp.address(),
            pool: self.k.camp.config.pool.clone(),
            usdc: self.k.camp.config.usdc.clone(),
            max_price: self.keeper.max_price,
            helper: self.helper.clone(),
        };
        self.thief
            .try_run(&target, &Vec::from_slice(e, moves))
            .is_ok()
    }

    /// The camp's USDC and USTRY.
    fn balances(&self) -> (i128, i128) {
        let camp = self.k.camp.address();
        let of = |token| TokenClient::new(self.k.e(), token).balance(&camp);
        (of(&self.k.camp.config.usdc), of(&self.k.camp.config.ustry))
    }

    /// Every USDC the camp spent bought USTRY at or below the ceiling.
    fn assert_spent_at_most_the_ceiling(&self, spent: i128) {
        let (usdc, ustry) = self.balances();
        assert_eq!(usdc, HOLDING - spent);
        if spent > 0 {
            assert!(ustry >= min_out_floor(self.k.e(), spent, self.keeper.max_price));
        } else {
            assert_eq!(ustry, 0);
        }
    }
}

/// A buy the pool really makes passes, and so does one in a later ledger and
/// one in a later week.
#[test]
fn agent_real_buys_ok() {
    let l = leaked_key();
    assert!(l.run(&[buy(60 * USDC)], &[Move::Swap(60 * USDC)]));
    l.assert_spent_at_most_the_ceiling(60 * USDC);
    l.k.advance(1);
    assert!(l.run(&[buy(20 * USDC)], &[Move::Swap(20 * USDC)]));
    l.assert_spent_at_most_the_ceiling(80 * USDC);
    l.k.advance(PERIOD);
    assert!(l.run(&[buy(20 * USDC)], &[Move::Swap(20 * USDC)]));
    l.assert_spent_at_most_the_ceiling(100 * USDC);
}

/// The host checks what the agent signed, not what ran: a swap signed under
/// a real one and never made must not let a bare transfer give the camp's
/// USDC to the pool for nothing.
#[test]
fn agent_phantom_swap_does_not_pay_for_a_bare_transfer() {
    let (real, gift) = (USDC, 99 * USDC);
    let phantom = |amount| swap(amount, std::vec![]);
    let signed: [(&str, std::vec::Vec<Signed>); 6] = [
        (
            "after the payment",
            std::vec![swap(real, std::vec![pay(real), phantom(gift)]), pay(gift)],
        ),
        (
            "before the payment",
            std::vec![swap(real, std::vec![phantom(gift), pay(real)]), pay(gift)],
        ),
        (
            "under the payment",
            std::vec![
                swap(real, std::vec![Signed::Pay(real, std::vec![phantom(gift)])]),
                pay(gift),
            ],
        ),
        (
            "with a payment of its own",
            std::vec![swap(real, std::vec![pay(real), buy(gift)]), pay(gift)],
        ),
        (
            "in an entry of its own",
            std::vec![buy(real), phantom(gift), pay(gift)],
        ),
        ("none", std::vec![buy(real), pay(gift)]),
    ];
    for (name, entries) in signed {
        let l = leaked_key();
        let moves = [Move::Swap(real), Move::Pay(gift)];
        assert!(!l.run(&entries, &moves), "phantom swap {name}");
        l.assert_spent_at_most_the_ceiling(0);
    }

    // The bare transfer in a later transaction of the same ledger.
    let l = leaked_key();
    assert!(l.run(&[buy(real)], &[Move::Swap(real)]));
    assert!(!l.run(&[phantom(gift), pay(gift)], &[Move::Pay(gift)]));
    assert!(!l.run(&[pay(real)], &[Move::Pay(real)]));
    l.assert_spent_at_most_the_ceiling(real);

    // The bare transfer first.
    let l = leaked_key();
    let moves = [Move::Pay(gift), Move::Swap(real)];
    assert!(!l.run(&[pay(gift), buy(real)], &moves));
    l.assert_spent_at_most_the_ceiling(0);
}

/// The refusal comes from the guard, on the swap that never ran.
#[test]
fn agent_phantom_swap_refused_by_the_guard() {
    let l = leaked_key();
    let (k, e) = (&l.k, l.k.e());
    let usdc = &k.camp.config.usdc;
    let floor = |amount| min_out_floor(e, amount, l.keeper.max_price);
    let contexts = vec![
        e,
        k.swap_ctx(USDC, floor(USDC)),
        k.pay_ctx(usdc, USDC),
        k.swap_ctx(99 * USDC, floor(99 * USDC)),
    ];
    let (buy, pay) = (l.keeper.buy_rule, l.keeper.pay_rule);
    let payload = BytesN::from_array(e, &[0x5b; 32]);
    let auth = k.agent_auth(&payload, vec![e, buy, pay, buy]);
    assert_eq!(
        vault_error(k.camp.check_auth(&payload, auth, &contexts)),
        Some(GuardError::SwapInLedger as u32)
    );
}

#[test]
fn agent_two_real_swaps_in_one_ledger_fail() {
    // In one transaction.
    let l = leaked_key();
    let moves = [Move::Swap(USDC), Move::Swap(2 * USDC)];
    assert!(!l.run(&[buy(USDC), buy(2 * USDC)], &moves));
    l.assert_spent_at_most_the_ceiling(0);
    // In two transactions.
    assert!(l.run(&[buy(USDC)], &[Move::Swap(USDC)]));
    assert!(!l.run(&[buy(2 * USDC)], &[Move::Swap(2 * USDC)]));
    l.assert_spent_at_most_the_ceiling(USDC);
}

/// A swap that is rolled back leaves no pending swap behind, and does not
/// use up the ledger's one swap.
#[test]
fn agent_rolled_back_swap_leaves_nothing() {
    let l = leaked_key();
    for entries in [
        std::vec![buy(USDC), pay(USDC)],
        std::vec![swap(USDC, std::vec![]), pay(USDC)],
    ] {
        let moves = [Move::SwapRolledBack(USDC), Move::Pay(USDC)];
        assert!(!l.run(&entries, &moves));
        l.assert_spent_at_most_the_ceiling(0);
    }
    let moves = [Move::SwapRolledBack(USDC), Move::Swap(USDC)];
    assert!(l.run(&[buy(USDC)], &moves));
    l.assert_spent_at_most_the_ceiling(USDC);
    assert_eq!(l.k.guard.stats(&l.k.camp.address()).buys, 1);
}

// ------------------ property tests: the keeper's outflow ------------------

/// An amount the agent tries to spend, resolved against the limit `l` in
/// force when the step runs.
#[derive(Clone, Debug)]
enum Amount {
    Zero,
    One,
    Limit,
    LimitPlusOne,
    U128Max,
    Fraction(u8),
    Any(u128),
}

impl Amount {
    fn resolve(&self, l: i128) -> u128 {
        let l = l as u128;
        match self {
            Amount::Zero => 0,
            Amount::One => 1,
            Amount::Limit => l,
            Amount::LimitPlusOne => l + 1,
            Amount::U128Max => u128::MAX,
            Amount::Fraction(d) => l / u128::from(*d),
            Amount::Any(a) => *a,
        }
    }
}

#[derive(Clone, Debug)]
enum Step {
    Buy(Amount),
    Wait(u32),
    /// The owner renews the pass with the same limit.
    Renew,
    /// The owner changes the limit (and renews).
    SetLimit(i128),
    /// The owner revokes the pass and grants a new one.
    Regrant(i128),
}

fn amount_strategy() -> impl Strategy<Value = Amount> {
    prop_oneof![
        Just(Amount::Zero),
        Just(Amount::One),
        Just(Amount::Limit),
        Just(Amount::LimitPlusOne),
        Just(Amount::U128Max),
        (2u8..6).prop_map(Amount::Fraction),
        (0u128..=2 * MAX_WEEKLY_LIMIT as u128).prop_map(Amount::Any),
    ]
}

fn limit_strategy() -> impl Strategy<Value = i128> {
    prop_oneof![
        Just(MIN_WEEKLY_LIMIT),
        Just(MAX_WEEKLY_LIMIT),
        MIN_WEEKLY_LIMIT..=MAX_WEEKLY_LIMIT,
    ]
}

fn step_strategy() -> impl Strategy<Value = Step> {
    prop_oneof![
        5 => amount_strategy().prop_map(Step::Buy),
        3 => prop_oneof![
            Just(1u32),
            Just(PERIOD - 1),
            Just(PERIOD),
            1u32..PERIOD,
            PERIOD..2 * PERIOD,
        ]
        .prop_map(Step::Wait),
        1 => Just(Step::Renew),
        1 => limit_strategy().prop_map(Step::SetLimit),
        1 => limit_strategy().prop_map(Step::Regrant),
    ]
}

/// What the chain should do, from the rules as written: OpenZeppelin's
/// rolling window (entries at or before `now - PERIOD` drop out), the
/// guard's per-buy bounds, `not_before` and one buy per ledger, and rule
/// expiry.
struct OutflowModel {
    limit: i128,
    valid_until: u32,
    not_before: u32,
    /// Spending history of the pay rule in force.
    history: std::vec::Vec<(u32, i128)>,
    /// Every buy that landed, across all grants.
    landed: std::vec::Vec<(u32, i128)>,
}

impl OutflowModel {
    fn window_sum(entries: &[(u32, i128)], now: u32) -> i128 {
        let cutoff = now.saturating_sub(PERIOD);
        entries
            .iter()
            .filter(|(ledger, _)| *ledger > cutoff)
            .map(|(_, a)| a)
            .sum()
    }

    fn should_pass(&self, now: u32, amount: u128) -> bool {
        let Ok(a) = i128::try_from(amount) else {
            return false;
        };
        now <= self.valid_until
            && now >= self.not_before
            && self.landed.last().is_none_or(|(ledger, _)| *ledger < now)
            && (MIN_WEEKLY_LIMIT..=self.limit).contains(&a)
            && Self::window_sum(&self.history, now) + a <= self.limit
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    /// I4: in every `PERIOD`-ledger window the agent's USDC outflow is at
    /// most the limit in force, across renewals, limit changes and revoke
    /// followed by a new grant, for any amount the agent signs (including
    /// 0, 1, L, L + 1 and `u128::MAX`). The chain also accepts exactly the
    /// buys the written rules allow.
    #[test]
    fn prop_agent_outflow_never_exceeds_limit(
        first_limit in limit_strategy(),
        steps in prop::collection::vec(step_strategy(), 1..16),
    ) {
        let k = keeper_camp_in(quiet_env());
        let mut keeper = k.grant(first_limit);
        let mut m = OutflowModel {
            limit: first_limit,
            valid_until: keeper.valid_until,
            not_before: 0,
            history: std::vec::Vec::new(),
            landed: std::vec::Vec::new(),
        };
        for step in steps {
            let now = k.e().ledger().sequence();
            match step {
                Step::Buy(pick) => {
                    let amount = pick.resolve(m.limit);
                    let expected = m.should_pass(now, amount);
                    let landed = k.try_buy_raw(&keeper, amount);
                    prop_assert_eq!(landed, expected, "buy {} at {}", amount, now);
                    if landed {
                        let a = amount as i128;
                        m.history.push((now, a));
                        m.landed.push((now, a));
                        let spent = OutflowModel::window_sum(&m.landed, now);
                        prop_assert!(
                            spent <= m.limit,
                            "{} spent in the window, limit {}", spent, m.limit
                        );
                    }
                }
                Step::Wait(ledgers) => k.advance(ledgers),
                Step::Renew => {
                    keeper = k.update(m.limit);
                    m.valid_until = keeper.valid_until;
                }
                Step::SetLimit(limit) => {
                    keeper = k.update(limit);
                    m.limit = limit;
                    m.valid_until = keeper.valid_until;
                }
                Step::Regrant(limit) => {
                    k.revoke();
                    keeper = k.grant(limit);
                    m.limit = limit;
                    m.valid_until = keeper.valid_until;
                    m.history.clear();
                    m.not_before = m.landed.last().map_or(0, |(ledger, _)| ledger + PERIOD);
                }
            }
        }
    }

    /// I11 inside the reserved band: an owner signature moves the mark by
    /// at most two leaves (its own and one that never landed), a stale or
    /// further leaf is refused and leaves the mark where it was.
    #[test]
    fn prop_band_mark_moves_at_most_two(
        start in LMS_BAND_START..=1024u32,
        offsets in prop::collection::vec(-2i32..=3, 1..8),
    ) {
        let e = quiet_env();
        let cfg = config(&e);
        let c = deploy_with(e, cfg, 0);
        c.set_mark(start);
        for offset in offsets {
            let mark = c.vault.lms_next_leaf();
            let Ok(q) = u32::try_from(mark as i32 + offset) else { continue };
            if q >= 1024 {
                continue;
            }
            let landed = c.owner_take_out(q);
            let after = c.vault.lms_next_leaf();
            prop_assert_eq!(landed, (0..=1).contains(&offset), "q {} at mark {}", q, mark);
            prop_assert!(after >= mark && after - mark <= 2);
            prop_assert_eq!(after, if landed { q + 1 } else { mark });
        }
    }
}

// ------------------ cross-language vectors ------------------

/// The client (`packages/core/src/auth.ts`) must produce the same digest and
/// `AuthPayload` bytes as OpenZeppelin's types. Both test suites read the
/// same fixture.
const AUTH_VECTORS: &str =
    include_str!("../../../../packages/core/test/fixtures/auth-vectors.json");

fn fixture_field(name: &str) -> std::string::String {
    let key = std::format!("\"{name}\":");
    let after = AUTH_VECTORS.find(&key).expect("field present") + key.len();
    let start = after + AUTH_VECTORS[after..].find('"').expect("opening quote") + 1;
    let len = AUTH_VECTORS[start..].find('"').expect("closing quote");
    AUTH_VECTORS[start..start + len].into()
}

fn hex_of(b: &Bytes) -> std::string::String {
    to_vec(b).iter().map(|x| std::format!("{x:02x}")).collect()
}

#[test]
fn auth_vectors_match_fixture() {
    use soroban_sdk::String as SorobanString;
    let e = Env::default();
    let account = Address::from_string(&SorobanString::from_str(&e, &fixture_field("account")));
    let verifier_a =
        Address::from_string(&SorobanString::from_str(&e, &fixture_field("verifier_a")));
    let verifier_b =
        Address::from_string(&SorobanString::from_str(&e, &fixture_field("verifier_b")));
    let payload = BytesN::from_array(&e, &[7u8; 32]);

    let digest = AuthDigestPreimage {
        account,
        signature_payload: payload,
        context_rule_ids: vec![&e, 1u32, 2u32],
    }
    .digest(&e);
    assert_eq!(hex_of(&digest.into()), fixture_field("digest_rules_1_2"));

    let mut signers = Map::new(&e);
    signers.set(
        Signer::External(verifier_b, Bytes::from_array(&e, &[2u8; 4])),
        Bytes::from_array(&e, &[0xbb; 3]),
    );
    signers.set(
        Signer::External(verifier_a.clone(), Bytes::from_array(&e, &[9u8; 4])),
        Bytes::from_array(&e, &[0xa9; 3]),
    );
    signers.set(
        Signer::External(verifier_a, Bytes::from_array(&e, &[1u8; 4])),
        Bytes::from_array(&e, &[0xa1; 3]),
    );
    let payload = AuthPayload {
        signers,
        context_rule_ids: vec![&e, 0u32],
    };
    let val: Val = payload.into_val(&e);
    assert_eq!(hex_of(&val.to_xdr(&e)), fixture_field("auth_payload_xdr"));
}

#[test]
fn pop_message_matches_fixture() {
    use soroban_sdk::String as SorobanString;
    let e = Env::default();
    let passphrase = fixture_field("pop_network_passphrase");
    let network_id = e
        .crypto()
        .sha256(&Bytes::from_slice(&e, passphrase.as_bytes()));
    e.ledger()
        .with_mut(|l| l.network_id = network_id.to_array());
    let camp = Address::from_string(&SorobanString::from_str(&e, &fixture_field("account")));
    let guardians = Guardians {
        mldsa_key_hash: BytesN::from_array(&e, &[0x11; 32]),
        lms_pk: BytesN::from_array(&e, &[0x22; 56]),
    };
    assert_eq!(
        hex_of(&Bytes::from_array(&e, &[0x11; 32])),
        fixture_field("pop_mldsa_key_hash")
    );
    assert_eq!(
        hex_of(&Bytes::from_array(&e, &[0x22; 56])),
        fixture_field("pop_lms_pk")
    );
    assert_eq!(
        hex_of(&pop_message(&e, &camp, &guardians)),
        fixture_field("pop_message")
    );
}
