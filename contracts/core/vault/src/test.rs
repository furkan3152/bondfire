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

#[test]
fn vault_config_has_no_oracle() {
    let e = Env::default();
    let cfg = config(&e);
    let xdr = to_vec(&cfg.to_xdr(&e));
    let text = std::string::String::from_utf8_lossy(&xdr).to_lowercase();
    for word in ["oracle", "feed", "nav", "price"] {
        assert!(
            !text.contains(word),
            "VaultConfig has a field named like '{word}'"
        );
    }
}

// ------------------ owner authorization ------------------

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

use crate::{KeeperGranted, KeeperInfo, KeeperRevoked, MAX_GRANT, PERIOD};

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
    let e = Env::default();
    e.ledger().set_sequence_number(10_000);
    let mut cfg = config(&e);
    cfg.swap_guard = e.register(SwapGuard, ());
    cfg.spending_limit = e.register(SpendingLimitPolicy, ());
    cfg.pool = e.register(TestPool, ());
    TestPoolClient::new(&e, &cfg.pool).set_reserves(&vec![&e, RESERVE_USTRY, RESERVE_USDC]);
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
