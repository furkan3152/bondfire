//! # ML-DSA-65 verifier
//!
//! A stateless verifier contract for ML-DSA-65 (FIPS 204) signatures, in the
//! shape of the OpenZeppelin `stellar-accounts` `Verifier` interface. A smart
//! account names it in a `Signer::External(verifier, key_data)` signer and
//! calls `verify` from its `__check_auth`.
//!
//! The contract is app-neutral: it verifies the payload exactly as given,
//! with an empty ML-DSA context string, and keeps no storage. It has no admin
//! and no upgrade function.
//!
//! ## Encoding
//!
//! An ML-DSA-65 public key is 1,952 bytes, larger than the 256-byte limit
//! OpenZeppelin puts on `key_data`. The signer therefore stores the key's
//! SHA-256 hash, and the signature carries the key:
//!
//! - `key_data` = `sha256(public_key)`, 32 bytes.
//! - `sig_data` = `public_key (1,952 bytes) || signature (3,309 bytes)`,
//!   exactly 5,261 bytes.
//!
//! `verify` checks both lengths, checks that the embedded key hashes to
//! `key_data`, and then calls the Protocol 30 host function
//! `ml_dsa_65_verify` (CAP-87). An invalid signature makes the host function
//! fail, which aborts the invocation; `verify` never returns `false`.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contractmeta, panic_with_error, Bytes, BytesN, Env, Vec,
};

contractmeta!(key = "name", val = "bondfire-verifier-ml-dsa-65");
contractmeta!(key = "binver", val = "0.1.0");

// ################## ERRORS ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum MlDsaVerifierError {
    /// `key_data` is not 32 bytes.
    BadKeyLength = 5100,
    /// `sig_data` is not 5,261 bytes.
    BadSigLength = 5101,
    /// The public key inside `sig_data` does not hash to `key_data`.
    KeyHashMismatch = 5102,
}

// ################## CONSTANTS ##################

/// Length of an encoded ML-DSA-65 public key (FIPS 204).
pub const PUBLIC_KEY_LEN: u32 = 1952;
/// Length of an encoded ML-DSA-65 signature (FIPS 204).
pub const SIGNATURE_LEN: u32 = 3309;
/// Length of `key_data`: the SHA-256 hash of the public key.
pub const KEY_DATA_LEN: u32 = 32;
/// Length of `sig_data`: the public key followed by the signature.
pub const SIG_DATA_LEN: u32 = PUBLIC_KEY_LEN + SIGNATURE_LEN;

#[contract]
pub struct MlDsa65Verifier;

#[contractimpl]
impl MlDsa65Verifier {
    /// Verifies an ML-DSA-65 signature over `hash` with an empty context.
    ///
    /// # Arguments
    ///
    /// * `hash` - The signed payload; for an OpenZeppelin smart account, the
    ///   32-byte auth digest.
    /// * `key_data` - `sha256(public_key)`, 32 bytes.
    /// * `sig_data` - `public_key || signature`, 5,261 bytes.
    ///
    /// # Errors
    ///
    /// * [`MlDsaVerifierError::BadKeyLength`] - `key_data` is not 32 bytes.
    /// * [`MlDsaVerifierError::BadSigLength`] - `sig_data` is not 5,261 bytes.
    /// * [`MlDsaVerifierError::KeyHashMismatch`] - The embedded public key does
    ///   not hash to `key_data`.
    /// * The host function fails, aborting the invocation, when the signature
    ///   is not valid for the key and payload.
    pub fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        check_key_data(&e, &key_data);
        if sig_data.len() != SIG_DATA_LEN {
            panic_with_error!(&e, MlDsaVerifierError::BadSigLength);
        }

        let public_key = sig_data.slice(..PUBLIC_KEY_LEN);
        if Bytes::from(e.crypto().sha256(&public_key)) != key_data {
            panic_with_error!(&e, MlDsaVerifierError::KeyHashMismatch);
        }

        let public_key: BytesN<1952> = public_key
            .try_into()
            .expect("sig_data length checked above");
        let signature: BytesN<3309> = sig_data
            .slice(PUBLIC_KEY_LEN..)
            .try_into()
            .expect("sig_data length checked above");

        e.crypto()
            .ml_dsa_65_verify(&public_key, &hash, &signature, &Bytes::new(&e));
        true
    }

    /// Returns the canonical form of `key_data`.
    ///
    /// `key_data` is already the SHA-256 hash of the public key, and an
    /// ML-DSA-65 public key has exactly one encoding, so the canonical form
    /// is `key_data` itself.
    ///
    /// # Errors
    ///
    /// * [`MlDsaVerifierError::BadKeyLength`] - `key_data` is not 32 bytes.
    pub fn canonicalize_key(e: Env, key_data: Bytes) -> Bytes {
        check_key_data(&e, &key_data);
        key_data
    }

    /// Canonicalizes each key in `keys_data`, keeping their order.
    ///
    /// # Errors
    ///
    /// * [`MlDsaVerifierError::BadKeyLength`] - Any key is not 32 bytes.
    pub fn batch_canonicalize_key(e: Env, keys_data: Vec<Bytes>) -> Vec<Bytes> {
        for key_data in keys_data.iter() {
            check_key_data(&e, &key_data);
        }
        keys_data
    }
}

fn check_key_data(e: &Env, key_data: &Bytes) {
    if key_data.len() != KEY_DATA_LEN {
        panic_with_error!(e, MlDsaVerifierError::BadKeyLength);
    }
}

#[cfg(test)]
mod test;
