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
