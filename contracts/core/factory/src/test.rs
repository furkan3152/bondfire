extern crate std;

use std::sync::OnceLock;

use bondfire_test_keys::LmsTestKey;
use bondfire_verifier_doubles::{double_signature, MlDsaVerifierDouble};
use bondfire_verifier_lms::LmsVerifier;
use soroban_sdk::{
    testutils::{Address as _, Events as _},
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Event as _,
};

use crate::{Factory, FactoryClient, FactoryError, VaultConfig, VaultCreated};

mod vault {
    soroban_sdk::contractimport!(file = "../../../wasm/bondfire_vault.wasm");
}

fn lms_key() -> &'static LmsTestKey {
    static KEY: OnceLock<LmsTestKey> = OnceLock::new();
    KEY.get_or_init(|| LmsTestKey::new([0x1c; 16], [0x2d; 32]))
}

struct Setup {
    e: Env,
    factory: FactoryClient<'static>,
    config: VaultConfig,
}

fn setup() -> Setup {
    let e = Env::default();
    let wasm_hash = e.deployer().upload_contract_wasm(vault::WASM);
    let config = VaultConfig {
        mldsa_verifier: e.register(MlDsaVerifierDouble, ()),
        lms_verifier: e.register(LmsVerifier, ()),
        spending_limit: Address::generate(&e),
        swap_guard: Address::generate(&e),
        pool: Address::generate(&e),
        usdc: Address::generate(&e),
        ustry: Address::generate(&e),
        usdc_idx: 1,
        ustry_idx: 0,
        max_weekly_limit: 1_000_000_000,
    };
    let id = e.register(Factory, (wasm_hash, config.clone()));
    let factory = FactoryClient::new(&e, &id);
    Setup { e, factory, config }
}

struct Owner {
    mldsa_key_hash: BytesN<32>,
    lms_pk: BytesN<56>,
}

impl Setup {
    fn owner(&self, tag: u8) -> Owner {
        Owner {
            mldsa_key_hash: BytesN::from_array(&self.e, &[tag; 32]),
            lms_pk: BytesN::from_array(&self.e, &lms_key().public_key()),
        }
    }

    fn salt(&self, tag: u8) -> BytesN<32> {
        BytesN::from_array(&self.e, &[tag; 32])
    }

    /// Both proofs of possession for the camp at `vault`.
    fn pops(&self, vault: &Address, o: &Owner, leaf: u32) -> (Bytes, Bytes) {
        let e = &self.e;
        let mut input = Bytes::from_slice(e, b"bondfire/v1/pop");
        input.append(&e.ledger().network_id().into());
        input.append(&vault.clone().to_xdr(e));
        input.append(&o.mldsa_key_hash.clone().into());
        input.append(&o.lms_pk.clone().into());
        let message: Bytes = e.crypto().sha256(&input).into();
        let mut m = std::vec![0u8; 32];
        message.copy_into_slice(&mut m);
        (
            double_signature(e, &o.mldsa_key_hash.clone().into(), &message),
            Bytes::from_slice(e, &lms_key().sign(leaf, &m)),
        )
    }

    fn deploy(&self, o: &Owner, salt: &BytesN<32>) -> Address {
        let predicted = self
            .factory
            .predict_address(&o.mldsa_key_hash, &o.lms_pk, salt);
        let (pm, pl) = self.pops(&predicted, o, 0);
        self.factory
            .deploy(&o.mldsa_key_hash, &o.lms_pk, &pm, &pl, salt)
    }
}

#[test]
fn predict_matches_deploy() {
    let s = setup();
    let o = s.owner(1);
    let predicted = s
        .factory
        .predict_address(&o.mldsa_key_hash, &o.lms_pk, &s.salt(7));
    let deployed = s.deploy(&o, &s.salt(7));
    assert_eq!(predicted, deployed);

    let events = s.e.events().all();
    assert!(events.events().contains(
        &VaultCreated {
            vault: deployed.clone(),
            index: 0
        }
        .to_xdr(&s.e, &s.factory.address)
    ));

    let camp = vault::Client::new(&s.e, &deployed);
    assert_eq!(camp.guardians().mldsa_key_hash, o.mldsa_key_hash);
    assert_eq!(camp.lms_next_leaf(), 1);
    assert_eq!(camp.config().pool, s.config.pool);
    assert_eq!(camp.config().max_weekly_limit, s.config.max_weekly_limit);
}

#[test]
fn address_commits_to_keys() {
    let s = setup();
    let salt = s.salt(7);
    let a = s.owner(1);
    let b = s.owner(2);
    assert_ne!(
        s.factory
            .predict_address(&a.mldsa_key_hash, &a.lms_pk, &salt),
        s.factory
            .predict_address(&b.mldsa_key_hash, &b.lms_pk, &salt)
    );
    assert_ne!(
        s.factory
            .predict_address(&a.mldsa_key_hash, &a.lms_pk, &salt),
        s.factory
            .predict_address(&a.mldsa_key_hash, &a.lms_pk, &s.salt(8))
    );
}

#[test]
fn registry_counts() {
    let s = setup();
    assert_eq!(s.factory.vault_count(), 0);
    let first = s.deploy(&s.owner(1), &s.salt(1));
    let second = s.deploy(&s.owner(2), &s.salt(1));
    assert_eq!(s.factory.vault_count(), 2);
    assert_eq!(s.factory.vault_at(&0), first);
    assert_eq!(s.factory.vault_at(&1), second);
    assert_eq!(
        s.factory.try_vault_at(&2).err(),
        Some(Ok(FactoryError::IndexOutOfRange.into()))
    );
}

#[test]
fn is_vault_true_only_for_deployed() {
    let s = setup();
    let camp = s.deploy(&s.owner(1), &s.salt(1));
    assert!(s.factory.is_vault(&camp));
    assert!(!s.factory.is_vault(&Address::generate(&s.e)));
    assert!(!s.factory.is_vault(&s.config.pool));
    assert!(!s.factory.is_vault(&s.factory.address));
}

#[test]
fn duplicate_deploy_fails() {
    let s = setup();
    let o = s.owner(1);
    let salt = s.salt(1);
    let camp = s.deploy(&o, &salt);
    let (pm, pl) = s.pops(&camp, &o, 1);
    assert!(s
        .factory
        .try_deploy(&o.mldsa_key_hash, &o.lms_pk, &pm, &pl, &salt)
        .is_err());
    assert_eq!(s.factory.vault_count(), 1);
}

#[test]
#[should_panic(expected = "Error(Contract, #5300)")]
fn deploy_rejects_pop_for_other_keys() {
    let s = setup();
    let o = s.owner(1);
    let other = s.owner(2);
    let salt = s.salt(1);
    // Proofs made for another owner's camp address.
    let elsewhere = s
        .factory
        .predict_address(&other.mldsa_key_hash, &other.lms_pk, &salt);
    let (pm, pl) = s.pops(&elsewhere, &o, 0);
    s.factory
        .deploy(&o.mldsa_key_hash, &o.lms_pk, &pm, &pl, &salt);
}

#[test]
fn views_return_the_pinned_values() {
    let s = setup();
    assert_eq!(s.factory.config(), s.config);
    assert_eq!(
        s.factory.vault_wasm_hash(),
        s.e.deployer().upload_contract_wasm(vault::WASM)
    );
}
