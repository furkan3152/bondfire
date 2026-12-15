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

use soroban_sdk::{contracterror, contractmeta};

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
    /// The signature does not verify against the key and message.
    InvalidSignature = 5115,
}

#[cfg(test)]
mod test;
