//! Parameters, type codes and parsing for `LMS_SHA256_M32_H10` with
//! `LMOTS_SHA256_N32_W4` (RFC 8554, sections 4 and 5).

use soroban_sdk::{panic_with_error, Bytes, BytesN, Env};

use crate::LmsVerifierError;

// ################## CONSTANTS ##################

/// `LMS_SHA256_M32_H10` (RFC 8554, section 5.1).
pub const LMS_SHA256_M32_H10: u32 = 0x0000_0006;
/// `LMOTS_SHA256_N32_W4` (RFC 8554, section 4.1).
pub const LMOTS_SHA256_N32_W4: u32 = 0x0000_0003;

/// Hash output length in bytes (`n` for LM-OTS, `m` for LMS).
pub const N: u32 = 32;
/// Winternitz parameter `w` in bits.
pub const W: u32 = 4;
/// Number of `n`-byte chains in an LM-OTS signature (`p`, RFC 8554 Appendix
/// B, for n = 32 and w = 4).
pub const P: u32 = 67;
/// Left shift applied to the checksum (`ls`, RFC 8554 Appendix B).
pub const LS: u32 = 4;
/// Height of the Merkle tree (`h`).
pub const H: u32 = 10;
/// Number of leaves, and so of one-time keys: `2^h`.
pub const LEAVES: u32 = 1 << H;

/// Length of the identifier `I`.
pub const ID_LEN: u32 = 16;
/// Length of the public key: `lms_type || lmots_type || I || T[1]`.
pub const PUBLIC_KEY_LEN: u32 = 4 + 4 + ID_LEN + N;
/// Length of the LM-OTS signature: `lmots_type || C || y[0..p]`.
pub const OTS_SIGNATURE_LEN: u32 = 4 + N + P * N;
/// Length of the LMS signature: `q || ots_signature || lms_type || path`.
pub const SIGNATURE_LEN: u32 = 4 + OTS_SIGNATURE_LEN + 4 + H * N;

// Offsets inside the signature.
const SIG_OTS_TYPE: u32 = 4;
const SIG_C: u32 = SIG_OTS_TYPE + 4;
const SIG_Y: u32 = SIG_C + N;
const SIG_LMS_TYPE: u32 = SIG_Y + P * N;
const SIG_PATH: u32 = SIG_LMS_TYPE + 4;

// ################## TYPES ##################

/// A parsed LMS public key.
pub struct PublicKey {
    /// The identifier `I` of the key pair.
    pub id: BytesN<16>,
    /// The root of the Merkle tree, `T[1]`.
    pub root: BytesN<32>,
}

/// A parsed LMS signature. `y` and `path` stay slices of the input.
pub struct Signature {
    /// The leaf index `q`, below [`LEAVES`].
    pub q: u32,
    /// The randomizer `C` of the LM-OTS signature.
    pub c: BytesN<32>,
    /// The `p` chain values `y[0..p]`, `p * n` bytes.
    pub y: Bytes,
    /// The authentication path `path[0..h]`, `h * m` bytes.
    pub path: Bytes,
}

// ################## PARSING ##################

/// Parses a public key and checks its length and both type codes.
///
/// # Errors
///
/// * [`LmsVerifierError::BadKeyLength`] - `key_data` is not 56 bytes.
/// * [`LmsVerifierError::UnsupportedLmsType`] - The LMS type is not
///   `LMS_SHA256_M32_H10`.
/// * [`LmsVerifierError::UnsupportedOtsType`] - The LM-OTS type is not
///   `LMOTS_SHA256_N32_W4`.
pub fn parse_public_key(e: &Env, key_data: &Bytes) -> PublicKey {
    if key_data.len() != PUBLIC_KEY_LEN {
        panic_with_error!(e, LmsVerifierError::BadKeyLength);
    }
    if read_u32(key_data, 0) != LMS_SHA256_M32_H10 {
        panic_with_error!(e, LmsVerifierError::UnsupportedLmsType);
    }
    if read_u32(key_data, 4) != LMOTS_SHA256_N32_W4 {
        panic_with_error!(e, LmsVerifierError::UnsupportedOtsType);
    }
    PublicKey {
        id: key_data
            .slice(8..8 + ID_LEN)
            .try_into()
            .expect("key_data length checked above"),
        root: key_data
            .slice(8 + ID_LEN..PUBLIC_KEY_LEN)
            .try_into()
            .expect("key_data length checked above"),
    }
}

/// Parses a signature and checks its length, both type codes and the leaf
/// index.
///
/// # Errors
///
/// * [`LmsVerifierError::BadSigLength`] - `sig_data` is not 2,508 bytes.
/// * [`LmsVerifierError::LeafOutOfRange`] - `q` is 1,024 or more.
/// * [`LmsVerifierError::UnsupportedOtsType`] - The LM-OTS type is not
///   `LMOTS_SHA256_N32_W4`.
/// * [`LmsVerifierError::UnsupportedLmsType`] - The LMS type is not
///   `LMS_SHA256_M32_H10`.
pub fn parse_signature(e: &Env, sig_data: &Bytes) -> Signature {
    if sig_data.len() != SIGNATURE_LEN {
        panic_with_error!(e, LmsVerifierError::BadSigLength);
    }
    let q = read_u32(sig_data, 0);
    if q >= LEAVES {
        panic_with_error!(e, LmsVerifierError::LeafOutOfRange);
    }
    if read_u32(sig_data, SIG_OTS_TYPE) != LMOTS_SHA256_N32_W4 {
        panic_with_error!(e, LmsVerifierError::UnsupportedOtsType);
    }
    if read_u32(sig_data, SIG_LMS_TYPE) != LMS_SHA256_M32_H10 {
        panic_with_error!(e, LmsVerifierError::UnsupportedLmsType);
    }
    Signature {
        q,
        c: sig_data
            .slice(SIG_C..SIG_Y)
            .try_into()
            .expect("sig_data length checked above"),
        y: sig_data.slice(SIG_Y..SIG_LMS_TYPE),
        path: sig_data.slice(SIG_PATH..SIGNATURE_LEN),
    }
}

/// Reads a big-endian `u32` at `offset`. The caller has checked that
/// `offset + 4 <= bytes.len()`.
fn read_u32(bytes: &Bytes, offset: u32) -> u32 {
    let mut buf = [0u8; 4];
    bytes.slice(offset..offset + 4).copy_into_slice(&mut buf);
    u32::from_be_bytes(buf)
}
