//! # Bondfire factory
//!
//! Deploys camps (Bondfire vaults) and keeps the list of camps it deployed.
//!
//! The deploy and address-prediction scheme comes from the OpenZeppelin
//! Stellar Contracts example `examples/multisig-smart-account/factory`
//! (v0.8.0, MIT, Copyright (c) OpenZeppelin): the camp is deployed in this
//! factory's namespace (`with_current_contract`) with a salt that hashes the
//! owner's keys, so a camp's address commits to its keys and nobody can
//! deploy a camp with other keys at that address. Bondfire adds the vault
//! constructor's proofs of possession, the network configuration every camp
//! shares, and the registry views.
//!
//! Deployment is open to anyone, so `vault_count` is raw data, not a usage
//! figure.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype,
    panic_with_error, xdr::ToXdr, Address, Bytes, BytesN, ContractExecutable, Env, IntoVal, Val,
    Vec,
};

contractmeta!(key = "name", val = "bondfire-factory");
contractmeta!(key = "binver", val = "0.1.0");

// ################## ERRORS ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FactoryError {
    /// No camp has this index.
    IndexOutOfRange = 5400,
}

// ################## CONSTANTS ##################

const DAY_IN_LEDGERS: u32 = 17280;
pub const INSTANCE_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
pub const INSTANCE_TTL_THRESHOLD: u32 = INSTANCE_EXTEND_AMOUNT - DAY_IN_LEDGERS;
pub const REGISTRY_EXTEND_AMOUNT: u32 = 90 * DAY_IN_LEDGERS;
pub const REGISTRY_TTL_THRESHOLD: u32 = REGISTRY_EXTEND_AMOUNT - DAY_IN_LEDGERS;

// ################## TYPES ##################

/// The configuration passed to every camp. Field names and types match the
/// vault's `VaultConfig`, which decodes it.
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
    pub usdc_idx: u32,
    pub ustry_idx: u32,
    pub max_weekly_limit: i128,
}

#[contracttype]
#[derive(Clone)]
pub enum FactoryStorageKey {
    Config,
    WasmHash,
    Count,
    VaultAt(u32),
    IsVault(Address),
}

// ################## EVENTS ##################

/// A camp was deployed.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultCreated {
    #[topic]
    pub vault: Address,
    pub index: u32,
}

pub fn emit_vault_created(e: &Env, vault: &Address, index: u32) {
    VaultCreated {
        vault: vault.clone(),
        index,
    }
    .publish(e);
}

#[contract]
pub struct Factory;

#[contractimpl]
impl Factory {
    /// Pins the vault wasm and the configuration every camp gets.
    pub fn __constructor(e: Env, vault_wasm_hash: BytesN<32>, config: VaultConfig) {
        e.storage()
            .instance()
            .set(&FactoryStorageKey::WasmHash, &vault_wasm_hash);
        e.storage()
            .instance()
            .set(&FactoryStorageKey::Config, &config);
        e.storage().instance().set(&FactoryStorageKey::Count, &0u32);
    }

    /// Deploys a camp for the owner's two keys and registers it.
    ///
    /// Needs no authorization: the address commits to the keys, and the
    /// vault's constructor checks that the holder of each key signed the
    /// proof of possession. If someone deploys the same keys and salt first,
    /// this call fails with "contract already exists" and the camp at
    /// [`Factory::predict_address`] is the owner's anyway.
    ///
    /// # Errors
    ///
    /// The vault constructor's errors (`InvalidPop`, the verifiers' errors).
    pub fn deploy(
        e: Env,
        mldsa_key_hash: BytesN<32>,
        lms_pk: BytesN<56>,
        pop_mldsa: Bytes,
        pop_lms: Bytes,
        salt: BytesN<32>,
    ) -> Address {
        e.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
        let wasm_hash: BytesN<32> = instance(&e, &FactoryStorageKey::WasmHash);
        let config: VaultConfig = instance(&e, &FactoryStorageKey::Config);
        let args: Vec<Val> = (
            config,
            mldsa_key_hash.clone(),
            lms_pk.clone(),
            pop_mldsa,
            pop_lms,
        )
            .into_val(&e);
        let vault = e
            .deployer()
            .with_current_contract(chain_salt(&e, &mldsa_key_hash, &lms_pk, &salt))
            .deploy_contract(ContractExecutable::Wasm(wasm_hash), args);

        let index: u32 = instance(&e, &FactoryStorageKey::Count);
        e.storage()
            .persistent()
            .set(&FactoryStorageKey::VaultAt(index), &vault);
        e.storage()
            .persistent()
            .set(&FactoryStorageKey::IsVault(vault.clone()), &true);
        e.storage()
            .instance()
            .set(&FactoryStorageKey::Count, &(index + 1));
        emit_vault_created(&e, &vault, index);
        vault
    }

    /// The address [`Factory::deploy`] gives these keys and salt.
    pub fn predict_address(
        e: Env,
        mldsa_key_hash: BytesN<32>,
        lms_pk: BytesN<56>,
        salt: BytesN<32>,
    ) -> Address {
        e.deployer()
            .with_current_contract(chain_salt(&e, &mldsa_key_hash, &lms_pk, &salt))
            .deployed_address()
    }

    /// Number of camps deployed through this factory (raw data: deployment
    /// is open to anyone).
    pub fn vault_count(e: Env) -> u32 {
        instance(&e, &FactoryStorageKey::Count)
    }

    /// The camp with index `index`, in deployment order.
    ///
    /// # Errors
    ///
    /// * [`FactoryError::IndexOutOfRange`] - No camp has this index.
    pub fn vault_at(e: Env, index: u32) -> Address {
        let key = FactoryStorageKey::VaultAt(index);
        if let Some(vault) = e.storage().persistent().get::<_, Address>(&key) {
            e.storage().persistent().extend_ttl(
                &key,
                REGISTRY_TTL_THRESHOLD,
                REGISTRY_EXTEND_AMOUNT,
            );
            vault
        } else {
            panic_with_error!(&e, FactoryError::IndexOutOfRange)
        }
    }

    /// Whether `vault` was deployed by this factory.
    pub fn is_vault(e: Env, vault: Address) -> bool {
        let key = FactoryStorageKey::IsVault(vault);
        if e.storage().persistent().has(&key) {
            e.storage().persistent().extend_ttl(
                &key,
                REGISTRY_TTL_THRESHOLD,
                REGISTRY_EXTEND_AMOUNT,
            );
            true
        } else {
            false
        }
    }

    /// The configuration every camp of this factory gets.
    pub fn config(e: Env) -> VaultConfig {
        instance(&e, &FactoryStorageKey::Config)
    }

    /// The pinned vault wasm hash.
    pub fn vault_wasm_hash(e: Env) -> BytesN<32> {
        instance(&e, &FactoryStorageKey::WasmHash)
    }
}

/// The deploy salt: `sha256(XDR((mldsa_key_hash, lms_pk, salt)))`.
pub fn chain_salt(
    e: &Env,
    mldsa_key_hash: &BytesN<32>,
    lms_pk: &BytesN<56>,
    salt: &BytesN<32>,
) -> BytesN<32> {
    let data: Vec<Val> = (mldsa_key_hash.clone(), lms_pk.clone(), salt.clone()).into_val(e);
    e.crypto().sha256(&data.to_xdr(e)).to_bytes()
}

fn instance<T: soroban_sdk::TryFromVal<Env, Val>>(e: &Env, key: &FactoryStorageKey) -> T {
    e.storage()
        .instance()
        .get(key)
        .expect("set by the constructor")
}

#[cfg(test)]
mod test;
