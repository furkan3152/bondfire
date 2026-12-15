//! # LMS verifier
//!
//! A stateless verifier contract for Leighton-Micali Signatures (LMS,
//! [RFC 8554](https://www.rfc-editor.org/rfc/rfc8554)), in the shape of the
//! OpenZeppelin `stellar-accounts` `Verifier` interface. A smart account names
//! it in a `Signer::External(verifier, key_data)` signer.
//!
//! Only one parameter set is accepted: `LMS_SHA256_M32_H10` with
//! `LMOTS_SHA256_N32_W4`. A key signs at most 1,024 messages (leaves `q` from
//! 0 to 1,023). LMS is stateful: a leaf must never sign two different
//! messages. This contract only verifies; keeping track of used leaves is the
//! job of the account that uses it.
//!
//! ## Encoding
//!
//! - `key_data`: the 56-byte LMS public key,
//!   `u32 lms_type || u32 lmots_type || I (16) || T[1] (32)`.
//! - `sig_data`: the 2,508-byte LMS signature,
//!   `u32 q || u32 lmots_type || C (32) || y[0..67] (67 x 32) || u32 lms_type
//!   || path[0..10] (10 x 32)`.
//!
//! All integers are big-endian, as in RFC 8554.
#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, contractmeta, Bytes, Env, Vec};

pub mod lms;

contractmeta!(key = "name", val = "bondfire-verifier-lms");
contractmeta!(key = "binver", val = "0.1.0");

// ################## ERRORS ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum LmsVerifierError {
    /// `key_data` is not 56 bytes.
    BadKeyLength = 5110,
    /// `sig_data` is not 2,508 bytes.
    BadSigLength = 5111,
    /// The LMS type in the key or the signature is not `LMS_SHA256_M32_H10`.
    UnsupportedLmsType = 5112,
    /// The LM-OTS type in the key or the signature is not
    /// `LMOTS_SHA256_N32_W4`.
    UnsupportedOtsType = 5113,
    /// The leaf index `q` is 1,024 or more.
    LeafOutOfRange = 5114,
}

#[contract]
pub struct LmsVerifier;

#[contractimpl]
impl LmsVerifier {
    /// Verifies an LMS signature over `hash`.
    ///
    /// Returns `false` when the signature is well formed but does not match
    /// the key and payload; an OpenZeppelin smart account then fails with
    /// `ExternalVerificationFailed`.
    ///
    /// # Arguments
    ///
    /// * `hash` - The signed payload; for an OpenZeppelin smart account, the
    ///   32-byte auth digest.
    /// * `key_data` - The 56-byte LMS public key.
    /// * `sig_data` - The 2,508-byte LMS signature.
    ///
    /// # Errors
    ///
    /// * [`LmsVerifierError::BadKeyLength`] - `key_data` is not 56 bytes.
    /// * [`LmsVerifierError::BadSigLength`] - `sig_data` is not 2,508 bytes.
    /// * [`LmsVerifierError::UnsupportedLmsType`] - An LMS type is not
    ///   `LMS_SHA256_M32_H10`.
    /// * [`LmsVerifierError::UnsupportedOtsType`] - An LM-OTS type is not
    ///   `LMOTS_SHA256_N32_W4`.
    /// * [`LmsVerifierError::LeafOutOfRange`] - `q` is 1,024 or more.
    pub fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        lms::verify(&e, &key_data, &sig_data, &hash)
    }

    /// Returns the canonical form of `key_data`: the key itself, after
    /// checking its length and type codes. An LMS public key has exactly one
    /// encoding.
    ///
    /// # Errors
    ///
    /// The errors of [`lms::parse_public_key`].
    pub fn canonicalize_key(e: Env, key_data: Bytes) -> Bytes {
        lms::parse_public_key(&e, &key_data);
        key_data
    }

    /// Canonicalizes each key in `keys_data`, keeping their order.
    ///
    /// # Errors
    ///
    /// The errors of [`lms::parse_public_key`], for any key.
    pub fn batch_canonicalize_key(e: Env, keys_data: Vec<Bytes>) -> Vec<Bytes> {
        for key_data in keys_data.iter() {
            lms::parse_public_key(&e, &key_data);
        }
        keys_data
    }
}

#[cfg(test)]
mod test;
