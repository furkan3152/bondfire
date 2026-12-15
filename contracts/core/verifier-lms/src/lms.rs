//! Parameters, type codes, parsing and verification steps for
//! `LMS_SHA256_M32_H10` with `LMOTS_SHA256_N32_W4` (RFC 8554, sections 4
//! and 5). Every hash is the host's SHA-256.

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

/// Domain separator for the message hash `Q` (RFC 8554, section 4.3).
pub const D_MESG: [u8; 2] = [0x81, 0x81];
/// Domain separator for the LM-OTS public key hash (RFC 8554, section 4.3).
pub const D_PBLC: [u8; 2] = [0x80, 0x80];
/// Domain separator for leaf nodes of the Merkle tree (RFC 8554, section 5.3).
pub const D_LEAF: [u8; 2] = [0x82, 0x82];
/// Domain separator for interior nodes of the Merkle tree (RFC 8554, section 5.3).
pub const D_INTR: [u8; 2] = [0x83, 0x83];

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

// ################## VERIFICATION ##################

/// Verifies an LMS signature over `message` (RFC 8554, Algorithm 6). Returns
/// `false` when the signature does not match the key; panics with a typed
/// error when the key or signature is malformed (see [`parse_public_key`] and
/// [`parse_signature`]).
pub fn verify(e: &Env, key_data: &Bytes, sig_data: &Bytes, message: &Bytes) -> bool {
    let key = parse_public_key(e, key_data);
    let sig = parse_signature(e, sig_data);
    let kc = ots_public_key_candidate(e, &key.id, sig.q, message, &sig.c, &sig.y);
    root_from_path(e, &key.id, sig.q, &kc, &sig.path) == key.root
}

/// Computes the Merkle root implied by the one-time key candidate of leaf `q`
/// and its authentication path (RFC 8554, Algorithm 6a, steps 4 to 7).
///
/// `path` must be `H * N` bytes; [`parse_signature`] guarantees it.
pub fn root_from_path(
    e: &Env,
    id: &BytesN<16>,
    q: u32,
    kc: &BytesN<32>,
    path: &Bytes,
) -> BytesN<32> {
    let id = id.to_array();
    let mut node = LEAVES + q;

    // tmp = H(I || u32str(node_num) || u16str(D_LEAF) || Kc)
    let mut leaf = [0u8; 16 + 4 + 2 + 32];
    leaf[..16].copy_from_slice(&id);
    leaf[16..20].copy_from_slice(&node.to_be_bytes());
    leaf[20..22].copy_from_slice(&D_LEAF);
    leaf[22..].copy_from_slice(&kc.to_array());
    let mut tmp = e.crypto().sha256(&Bytes::from_array(e, &leaf)).to_array();

    // Interior: H(I || u32str(node_num / 2) || u16str(D_INTR) || left || right)
    let mut interior = [0u8; 16 + 4 + 2 + 32 + 32];
    interior[..16].copy_from_slice(&id);
    interior[20..22].copy_from_slice(&D_INTR);
    let mut sibling = [0u8; 32];
    for i in 0..H {
        path.slice(i * N..(i + 1) * N).copy_into_slice(&mut sibling);
        interior[16..20].copy_from_slice(&(node / 2).to_be_bytes());
        if node % 2 == 1 {
            interior[22..54].copy_from_slice(&sibling);
            interior[54..].copy_from_slice(&tmp);
        } else {
            interior[22..54].copy_from_slice(&tmp);
            interior[54..].copy_from_slice(&sibling);
        }
        tmp = e
            .crypto()
            .sha256(&Bytes::from_array(e, &interior))
            .to_array();
        node /= 2;
    }
    BytesN::from_array(e, &tmp)
}

// ################## LM-OTS ##################

/// Computes the LM-OTS public key candidate `Kc` from a signature, following
/// RFC 8554 Algorithm 4b. The signature is valid for leaf `q` only if `Kc` is
/// the leaf's one-time public key, which the caller checks through the
/// Merkle path.
///
/// `y` must be `P * N` bytes; [`parse_signature`] guarantees it.
pub fn ots_public_key_candidate(
    e: &Env,
    id: &BytesN<16>,
    q: u32,
    message: &Bytes,
    c: &BytesN<32>,
    y: &Bytes,
) -> BytesN<32> {
    let id = id.to_array();
    let q_be = q.to_be_bytes();

    // Q = H(I || u32str(q) || u16str(D_MESG) || C || message)
    let mut q_input = Bytes::from_array(e, &id);
    q_input.extend_from_array(&q_be);
    q_input.extend_from_array(&D_MESG);
    q_input.extend_from_array(&c.to_array());
    q_input.append(message);
    let q_hash = e.crypto().sha256(&q_input).to_array();

    // Q || Cksm(Q): 64 message digits and 3 checksum digits of w = 4 bits.
    let mut digits = [0u8; 34];
    digits[..32].copy_from_slice(&q_hash);
    digits[32..].copy_from_slice(&checksum(&q_hash).to_be_bytes());

    candidate_from_digits(e, &id, &q_be, &digits, y)
}

/// Runs the `p` hash chains from the signature values `y` up to `2^w - 1`
/// and hashes their ends into `Kc` (RFC 8554, Algorithm 4b, steps 3 and 4).
/// The work is `sum(15 - digit)` chain hashes: at most 1,005 when every digit
/// is 0.
pub(crate) fn candidate_from_digits(
    e: &Env,
    id: &[u8; 16],
    q_be: &[u8; 4],
    digits: &[u8; 34],
    y: &Bytes,
) -> BytesN<32> {
    // Chain input: I || u32str(q) || u16str(i) || u8str(j) || tmp.
    let mut chain = [0u8; 16 + 4 + 2 + 1 + 32];
    chain[..16].copy_from_slice(id);
    chain[16..20].copy_from_slice(q_be);

    // Kc = H(I || u32str(q) || u16str(D_PBLC) || z[0] || ... || z[p-1])
    let mut k_input = Bytes::from_array(e, id);
    k_input.extend_from_array(q_be);
    k_input.extend_from_array(&D_PBLC);

    for i in 0..P {
        let a = coef(digits, i);
        chain[20..22].copy_from_slice(&(i as u16).to_be_bytes());
        y.slice(i * N..(i + 1) * N)
            .copy_into_slice(&mut chain[23..]);
        for j in a..15 {
            chain[22] = j;
            let next = e.crypto().sha256(&Bytes::from_array(e, &chain)).to_array();
            chain[23..].copy_from_slice(&next);
        }
        k_input.extend_from_slice(&chain[23..]);
    }
    e.crypto().sha256(&k_input).to_bytes()
}

/// The `i`-th 4-bit digit of `bytes`, most significant nibble first
/// (`coef(S, i, 4)` in RFC 8554, section 3.1.3).
fn coef(bytes: &[u8; 34], i: u32) -> u8 {
    let byte = bytes[(i / 2) as usize];
    if i.is_multiple_of(2) {
        byte >> 4
    } else {
        byte & 0x0f
    }
}

/// The LM-OTS checksum of a 32-byte message hash for w = 4 (RFC 8554,
/// Algorithm 2): the sum of `15 - digit` over its 64 digits, shifted left by
/// `LS`.
fn checksum(q_hash: &[u8; 32]) -> u16 {
    let sum: u16 = q_hash
        .iter()
        .map(|b| u16::from(15 - (b >> 4)) + u16::from(15 - (b & 0x0f)))
        .sum();
    sum << LS
}
