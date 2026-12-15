extern crate std;

use std::vec::Vec as StdVec;

use soroban_sdk::{Bytes, Env};

use crate::lms::{
    parse_public_key, parse_signature, LEAVES, LMOTS_SHA256_N32_W4, LMS_SHA256_M32_H10,
    PUBLIC_KEY_LEN, SIGNATURE_LEN,
};

/// A key with the supported type codes, `I = [0x11; 16]` and
/// `T[1] = [0x22; 32]`.
fn key_bytes() -> StdVec<u8> {
    let mut k = StdVec::new();
    k.extend_from_slice(&LMS_SHA256_M32_H10.to_be_bytes());
    k.extend_from_slice(&LMOTS_SHA256_N32_W4.to_be_bytes());
    k.extend_from_slice(&[0x11; 16]);
    k.extend_from_slice(&[0x22; 32]);
    k
}

/// A signature with the supported type codes and leaf `q`; `C = [0x33; 32]`,
/// every `y[i] = [0x44; 32]`, every path node `[0x55; 32]`.
fn sig_bytes(q: u32) -> StdVec<u8> {
    let mut s = StdVec::new();
    s.extend_from_slice(&q.to_be_bytes());
    s.extend_from_slice(&LMOTS_SHA256_N32_W4.to_be_bytes());
    s.extend_from_slice(&[0x33; 32]);
    s.extend_from_slice(&[0x44; 67 * 32]);
    s.extend_from_slice(&LMS_SHA256_M32_H10.to_be_bytes());
    s.extend_from_slice(&[0x55; 10 * 32]);
    s
}

const SIG_OTS_TYPE: usize = 4;
const SIG_LMS_TYPE: usize = 4 + 4 + 32 + 67 * 32;

#[test]
fn lms_sizes_match_rfc8554_parameter_set() {
    assert_eq!(PUBLIC_KEY_LEN, 56);
    assert_eq!(SIGNATURE_LEN, 2508);
    assert_eq!(LEAVES, 1024);
    assert_eq!(key_bytes().len(), 56);
    assert_eq!(sig_bytes(0).len(), 2508);
}

#[test]
fn lms_parses_well_formed_key_and_signature() {
    let e = Env::default();
    let key = parse_public_key(&e, &Bytes::from_slice(&e, &key_bytes()));
    assert_eq!(key.id.to_array(), [0x11; 16]);
    assert_eq!(key.root.to_array(), [0x22; 32]);

    let sig = parse_signature(&e, &Bytes::from_slice(&e, &sig_bytes(1023)));
    assert_eq!(sig.q, 1023);
    assert_eq!(sig.c.to_array(), [0x33; 32]);
    assert_eq!(sig.y, Bytes::from_slice(&e, &[0x44; 67 * 32]));
    assert_eq!(sig.path, Bytes::from_slice(&e, &[0x55; 10 * 32]));
}

// ------------------ wrong type codes ------------------

#[test]
#[should_panic(expected = "Error(Contract, #5112)")]
fn lms_rejects_wrong_typecode_key_lms() {
    let e = Env::default();
    let mut k = key_bytes();
    k[3] = 0x05; // LMS_SHA256_M32_H5
    parse_public_key(&e, &Bytes::from_slice(&e, &k));
}

#[test]
#[should_panic(expected = "Error(Contract, #5113)")]
fn lms_rejects_wrong_typecode_key_ots() {
    let e = Env::default();
    let mut k = key_bytes();
    k[7] = 0x04; // LMOTS_SHA256_N32_W8
    parse_public_key(&e, &Bytes::from_slice(&e, &k));
}

#[test]
#[should_panic(expected = "Error(Contract, #5113)")]
fn lms_rejects_wrong_typecode_sig_ots() {
    let e = Env::default();
    let mut s = sig_bytes(0);
    s[SIG_OTS_TYPE + 3] = 0x04;
    parse_signature(&e, &Bytes::from_slice(&e, &s));
}

#[test]
#[should_panic(expected = "Error(Contract, #5112)")]
fn lms_rejects_wrong_typecode_sig_lms() {
    let e = Env::default();
    let mut s = sig_bytes(0);
    s[SIG_LMS_TYPE + 3] = 0x07; // LMS_SHA256_M32_H15
    parse_signature(&e, &Bytes::from_slice(&e, &s));
}

// ------------------ wrong lengths ------------------

#[test]
#[should_panic(expected = "Error(Contract, #5110)")]
fn lms_rejects_truncated_key() {
    let e = Env::default();
    let k = key_bytes();
    parse_public_key(&e, &Bytes::from_slice(&e, &k[..55]));
}

#[test]
#[should_panic(expected = "Error(Contract, #5110)")]
fn lms_rejects_long_key() {
    let e = Env::default();
    let mut k = key_bytes();
    k.push(0);
    parse_public_key(&e, &Bytes::from_slice(&e, &k));
}

#[test]
#[should_panic(expected = "Error(Contract, #5111)")]
fn lms_rejects_truncated_signature() {
    let e = Env::default();
    let s = sig_bytes(0);
    parse_signature(&e, &Bytes::from_slice(&e, &s[..2507]));
}

#[test]
#[should_panic(expected = "Error(Contract, #5111)")]
fn lms_rejects_long_signature() {
    let e = Env::default();
    let mut s = sig_bytes(0);
    s.push(0);
    parse_signature(&e, &Bytes::from_slice(&e, &s));
}

// ------------------ leaf index ------------------

#[test]
#[should_panic(expected = "Error(Contract, #5114)")]
fn lms_rejects_q_out_of_range() {
    let e = Env::default();
    parse_signature(&e, &Bytes::from_slice(&e, &sig_bytes(LEAVES)));
}

#[test]
#[should_panic(expected = "Error(Contract, #5114)")]
fn lms_rejects_q_max_u32() {
    let e = Env::default();
    parse_signature(&e, &Bytes::from_slice(&e, &sig_bytes(u32::MAX)));
}
