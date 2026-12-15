//! # ML-DSA verifier test double
//!
//! The vault, factory and guard suites run in the soroban-sdk 28 test
//! environment, which has no ML-DSA host function. They register this
//! contract in place of `verifier-ml-dsa-65`. It has the same interface and
//! the same `key_data` encoding (32 bytes), and it accepts exactly one
//! signature per key and payload:
//!
//! `sig_data = sha256("bondfire/test-double" || key_data || hash)`
//!
//! so a test that signs the wrong digest, or with the wrong key, still fails.
//! Real ML-DSA runs in the cross-workspace suite (`contracts/pq`).
//!
//! This crate is a test double: it is not a default workspace member, it
//! is never built into `wasm/` (CI checks), and it is never deployed.
#![no_std]

use soroban_sdk::{contract, contractimpl, Bytes, Env, Vec};

const TAG: &[u8] = b"bondfire/test-double";

/// The only `sig_data` the double accepts for `key_data` and `hash`.
pub fn double_signature(e: &Env, key_data: &Bytes, hash: &Bytes) -> Bytes {
    let mut input = Bytes::from_slice(e, TAG);
    input.append(key_data);
    input.append(hash);
    e.crypto().sha256(&input).into()
}

#[contract]
pub struct MlDsaVerifierDouble;

#[contractimpl]
impl MlDsaVerifierDouble {
    pub fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        assert!(key_data.len() == 32, "key_data must be 32 bytes");
        sig_data == double_signature(&e, &key_data, &hash)
    }

    pub fn canonicalize_key(_e: Env, key_data: Bytes) -> Bytes {
        assert!(key_data.len() == 32, "key_data must be 32 bytes");
        key_data
    }

    pub fn batch_canonicalize_key(_e: Env, keys_data: Vec<Bytes>) -> Vec<Bytes> {
        for k in keys_data.iter() {
            assert!(k.len() == 32, "key_data must be 32 bytes");
        }
        keys_data
    }
}

#[cfg(test)]
mod test {
    use soroban_sdk::{Bytes, Env};

    use super::{double_signature, MlDsaVerifierDouble, MlDsaVerifierDoubleClient};

    #[test]
    fn double_accepts_only_its_signature() {
        let e = Env::default();
        let c = MlDsaVerifierDoubleClient::new(&e, &e.register(MlDsaVerifierDouble, ()));
        let key = Bytes::from_array(&e, &[1; 32]);
        let other_key = Bytes::from_array(&e, &[2; 32]);
        let hash = Bytes::from_array(&e, &[3; 32]);
        let sig = double_signature(&e, &key, &hash);
        assert!(c.verify(&hash, &key, &sig));
        assert!(!c.verify(&hash, &other_key, &sig));
        assert!(!c.verify(&Bytes::from_array(&e, &[4; 32]), &key, &sig));
        assert_eq!(c.canonicalize_key(&key), key);
    }
}
