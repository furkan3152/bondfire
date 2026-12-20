extern crate std;

use std::vec::Vec as StdVec;

use core::convert::Infallible;

use std::{
    panic::{catch_unwind, AssertUnwindSafe},
    sync::OnceLock,
};

use lms_signature::{
    lms::{LmsSha256M32H10, Signature as LmsSignature, SigningKey as LmsSigningKey},
    ots::{LmsOtsSha256N32W4, SigningKey as OtsSigningKey},
};
use proptest::prelude::*;
use rand_core::{TryCryptoRng, TryRng};
use signature::{RandomizedSignerMut, Verifier};
use soroban_sdk::{Bytes, BytesN, Env};

use crate::lms::{
    candidate_from_digits, ots_public_key_candidate, parse_public_key, parse_signature,
    root_from_path, verify, LEAVES, LMOTS_SHA256_N32_W4, LMS_SHA256_M32_H10, PUBLIC_KEY_LEN,
    SIGNATURE_LEN,
};
use crate::{LmsVerifier, LmsVerifierClient};

/// A deterministic RNG for the reference signer: SplitMix64. It only draws
/// the randomizer `C`, so it needs to be reproducible, not secret.
struct TestRng(u64);

impl TryRng for TestRng {
    type Error = Infallible;

    fn try_next_u32(&mut self) -> Result<u32, Infallible> {
        Ok(self.try_next_u64()? as u32)
    }

    fn try_next_u64(&mut self) -> Result<u64, Infallible> {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        Ok(z ^ (z >> 31))
    }

    fn try_fill_bytes(&mut self, dst: &mut [u8]) -> Result<(), Infallible> {
        for chunk in dst.chunks_mut(8) {
            let v = self.try_next_u64()?.to_le_bytes();
            chunk.copy_from_slice(&v[..chunk.len()]);
        }
        Ok(())
    }
}

impl TryCryptoRng for TestRng {}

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

// ------------------ LM-OTS ------------------

#[test]
fn lms_ots_candidate_matches_reference_public_key() {
    let e = Env::default();
    let id = [0xa5u8; 16];
    let q = 517;
    let message = b"bondfire lm-ots vector";

    let mut sk = OtsSigningKey::<LmsOtsSha256N32W4>::new_from_seed(q, id, [0x3cu8; 32]);
    // Reference public key encoding: u32 type || I || u32 q || K.
    let pk: hybrid_array::Array<u8, hybrid_array::sizes::U56> = sk.public().into();
    let k = &pk[4 + 16 + 4..];
    // Reference signature encoding: u32 type || C || y[0..67].
    let sig: lms_signature::ots::signature::Output<LmsOtsSha256N32W4> = sk
        .try_sign_with_rng(&mut TestRng(1), message)
        .expect("one-time key not used yet")
        .into();
    assert_eq!(sig.len(), 4 + 32 + 67 * 32);

    let candidate = ots_public_key_candidate(
        &e,
        &BytesN::from_array(&e, &id),
        q,
        &Bytes::from_slice(&e, message),
        &BytesN::from_array(&e, &sig[4..36].try_into().expect("32 bytes")),
        &Bytes::from_slice(&e, &sig[36..]),
    );
    assert_eq!(candidate.to_array().as_slice(), k);

    // The same signature over another message gives another candidate.
    let other = ots_public_key_candidate(
        &e,
        &BytesN::from_array(&e, &id),
        q,
        &Bytes::from_slice(&e, b"another message"),
        &BytesN::from_array(&e, &sig[4..36].try_into().expect("32 bytes")),
        &Bytes::from_slice(&e, &sig[36..]),
    );
    assert_ne!(other.to_array().as_slice(), k);
}

// ------------------ RFC 8554 vectors ------------------

const RFC_TC2_TOP: &str = include_str!("../test-vectors/rfc8554-tc2-top.json");

fn hex(s: &str) -> StdVec<u8> {
    assert!(s.len().is_multiple_of(2), "hex string of odd length");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex digit"))
        .collect()
}

/// Reads a hex string field from a flat JSON test vector.
fn json_field<'a>(json: &'a str, name: &str) -> &'a str {
    let key = std::format!("\"{name}\":");
    let after_key = json.find(&key).expect("field present") + key.len();
    let start = after_key + json[after_key..].find('"').expect("opening quote") + 1;
    let len = json[start..].find('"').expect("closing quote");
    &json[start..start + len]
}

struct Vector {
    key: Bytes,
    sig: Bytes,
    message: Bytes,
}

fn rfc_vector(e: &Env) -> Vector {
    let key = hex(json_field(RFC_TC2_TOP, "public_key"));
    let sig = hex(json_field(RFC_TC2_TOP, "signature"));
    let message = hex(json_field(RFC_TC2_TOP, "message"));
    assert_eq!((key.len(), sig.len(), message.len()), (56, 2508, 56));
    Vector {
        key: Bytes::from_slice(e, &key),
        sig: Bytes::from_slice(e, &sig),
        message: Bytes::from_slice(e, &message),
    }
}

/// RFC 8554 Appendix F, Test Case 2: the top-level tree is
/// `LMS_SHA256_M32_H10` / `LMOTS_SHA256_N32_W4`, and its signature (q = 3)
/// signs the second-level public key.
#[test]
fn lms_rfc8554_vectors() {
    let e = Env::default();
    let v = rfc_vector(&e);
    assert!(verify(&e, &v.key, &v.sig, &v.message));
}

#[test]
fn lms_rfc8554_vector_rejects_other_message() {
    let e = Env::default();
    let v = rfc_vector(&e);
    let mut message = v.message.clone();
    message.set(0, message.get(0).expect("non-empty") ^ 0x01);
    assert!(!verify(&e, &v.key, &v.sig, &message));
}

// ------------------ TypeScript signer vectors ------------------

/// Signatures made by the TypeScript signer of `packages/core` (the browser
/// and the keeper), generated by `test-vectors/generate-ts-signer-vectors.ts`.
const TS_SIGNER: &str = include_str!("../test-vectors/ts-signer.json");

fn json_number(json: &str, name: &str) -> u32 {
    let key = std::format!("\"{name}\":");
    let after_key = json.find(&key).expect("field present") + key.len();
    let digits: std::string::String = json[after_key..]
        .trim_start()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().expect("a number")
}

#[test]
fn lms_accepts_ts_signer_vectors() {
    let e = Env::default();
    let key = Bytes::from_slice(&e, &hex(json_field(TS_SIGNER, "public_key")));
    let contract = LmsVerifierClient::new(&e, &e.register(LmsVerifier, ()));
    let count = json_number(TS_SIGNER, "count");
    assert_eq!(count, 8);
    for i in 0..count {
        let q = json_number(TS_SIGNER, &std::format!("q_{i}"));
        let message = Bytes::from_slice(
            &e,
            &hex(json_field(TS_SIGNER, &std::format!("message_{i}"))),
        );
        let sig = hex(json_field(TS_SIGNER, &std::format!("signature_{i}")));
        assert_eq!(sig.len(), SIGNATURE_LEN as usize);
        assert_eq!(u32::from_be_bytes(sig[..4].try_into().expect("4 bytes")), q);
        let sig = Bytes::from_slice(&e, &sig);
        assert!(verify(&e, &key, &sig, &message), "vector {i} (leaf {q})");
        assert!(
            contract.verify(&message, &key, &sig),
            "contract, vector {i}"
        );
        // The same signature over another message is refused.
        let mut other = message.clone();
        other.push_back(0);
        assert!(!verify(&e, &key, &sig, &other), "vector {i}, other message");
    }
}

// ------------------ reference signer ------------------

type RefMode = LmsSha256M32H10<LmsOtsSha256N32W4>;

/// One reference key and 1,000 signatures made with it, in leaf order
/// q = 0..1000, over messages of varied length. Built once per test run:
/// generating an H10 key computes all 1,024 one-time public keys.
struct Reference {
    key: StdVec<u8>,
    signed: StdVec<(StdVec<u8>, StdVec<u8>)>,
}

const REFERENCE_SIGNATURES: u32 = 1000;

fn reference() -> &'static Reference {
    static REFERENCE: OnceLock<Reference> = OnceLock::new();
    REFERENCE.get_or_init(|| {
        let mut sk = LmsSigningKey::<RefMode>::new_from_seed([0x5eu8; 16], [0x7bu8; 32])
            .expect("32-byte seed");
        let key: StdVec<u8> =
            hybrid_array::Array::<u8, hybrid_array::sizes::U56>::from(sk.public()).to_vec();
        let mut rng = TestRng(2);
        let signed = (0..REFERENCE_SIGNATURES)
            .map(|i| {
                let len = (i as usize * 37) % 97;
                let message: StdVec<u8> =
                    (0..len).map(|j| (i as usize * 31 + j * 7) as u8).collect();
                let sig: LmsSignature<RefMode> = sk
                    .try_sign_with_rng(&mut rng, &message)
                    .expect("unused leaf");
                (message, StdVec::<u8>::from(sig))
            })
            .collect();
        Reference { key, signed }
    })
}

/// Runs `verify` and reports a typed rejection as `None`.
fn try_verify(e: &Env, key: &[u8], sig: &[u8], message: &[u8]) -> Option<bool> {
    catch_unwind(AssertUnwindSafe(|| {
        verify(
            e,
            &Bytes::from_slice(e, key),
            &Bytes::from_slice(e, sig),
            &Bytes::from_slice(e, message),
        )
    }))
    .ok()
}

fn reference_accepts(key: &[u8], sig: &[u8], message: &[u8]) -> bool {
    let Ok(vk) = lms_signature::lms::VerifyingKey::<RefMode>::try_from(key) else {
        return false;
    };
    let Ok(sig) = LmsSignature::<RefMode>::try_from(sig) else {
        return false;
    };
    vk.verify(message, &sig).is_ok()
}

#[test]
fn lms_differential_vs_reference_1000_random() {
    let e = Env::default();
    e.cost_estimate().budget().reset_unlimited();
    let r = reference();
    assert_eq!(r.signed.len(), REFERENCE_SIGNATURES as usize);
    for (q, (message, sig)) in r.signed.iter().enumerate() {
        assert_eq!(
            u32::from_be_bytes(sig[..4].try_into().expect("4 bytes")),
            q as u32
        );
        assert!(
            reference_accepts(&r.key, sig, message),
            "reference rejects its own leaf {q}"
        );
        assert_eq!(
            try_verify(&e, &r.key, sig, message),
            Some(true),
            "leaf {q} rejected"
        );

        // The same signature over a different message: both reject.
        let mut other = message.clone();
        other.push(q as u8);
        assert!(!reference_accepts(&r.key, sig, &other));
        assert_eq!(
            try_verify(&e, &r.key, sig, &other),
            Some(false),
            "leaf {q} accepted a wrong message"
        );
    }
}

#[test]
fn lms_rejects_signature_of_another_leaf_moved_to_this_q() {
    let e = Env::default();
    let r = reference();
    let (message, sig) = &r.signed[10];
    let mut moved = sig.clone();
    moved[..4].copy_from_slice(&11u32.to_be_bytes());
    assert_eq!(try_verify(&e, &r.key, &moved, message), Some(false));
}

/// Flips one bit in every byte of each value field of the signature and the
/// key (C, each y[i], each path node, q, I and T[1]); each flip must make the
/// signature invalid. Type-code fields are covered by the typecode tests.
#[test]
fn lms_rejects_bitflip_each_field() {
    let e = Env::default();
    e.cost_estimate().budget().reset_unlimited();
    let r = reference();
    let (message, sig) = &r.signed[5];

    // q: bytes 0..4 (a flip in the top bytes is out of range: typed error).
    // C: 8..40, y: 40..2184, path: 2188..2508.
    let ranges = [(0usize, 4usize), (8, 40), (40, 2184), (2188, 2508)];
    for (start, end) in ranges {
        for i in start..end {
            let mut bad = sig.clone();
            bad[i] ^= 1 << (i % 8);
            let result = try_verify(&e, &r.key, &bad, message);
            assert_ne!(
                result,
                Some(true),
                "signature byte {i} flipped and still accepted"
            );
        }
    }
    // I: key bytes 8..24, T[1]: 24..56.
    for i in 8..56 {
        let mut bad = r.key.clone();
        bad[i] ^= 1 << (i % 8);
        assert_eq!(
            try_verify(&e, &bad, sig, message),
            Some(false),
            "key byte {i} flipped"
        );
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// Any single-byte change anywhere in the signature, key or message is
    /// either rejected with a typed error or verifies as false; it never
    /// verifies as true.
    #[test]
    fn prop_lms_random_mutation_rejected(
        leaf in 0usize..REFERENCE_SIGNATURES as usize,
        target in 0u8..3,
        position in any::<prop::sample::Index>(),
        delta in 1u8..=255,
    ) {
        let e = Env::default();
        e.cost_estimate().budget().reset_unlimited();
        let r = reference();
        let (message, sig) = &r.signed[leaf];
        let (mut key, mut sig, mut message) = (r.key.clone(), sig.clone(), message.clone());
        let buf = match target {
            0 => &mut sig,
            1 => &mut key,
            _ => {
                if message.is_empty() {
                    message.push(0);
                }
                &mut message
            }
        };
        let i = position.index(buf.len());
        buf[i] = buf[i].wrapping_add(delta);
        prop_assert_ne!(try_verify(&e, &key, &sig, &message), Some(true));
    }
}

// ------------------ contract interface ------------------

fn client(e: &Env) -> LmsVerifierClient<'_> {
    LmsVerifierClient::new(e, &e.register(LmsVerifier, ()))
}

#[test]
fn lms_contract_verifies_rfc_vector_and_rejects_wrong_payload() {
    let e = Env::default();
    let c = client(&e);
    let v = rfc_vector(&e);
    assert!(c.verify(&v.message, &v.key, &v.sig));
    let mut other = v.message.clone();
    other.push_back(0);
    assert!(!c.verify(&other, &v.key, &v.sig));
}

#[test]
#[should_panic(expected = "Error(Contract, #5110)")]
fn lms_contract_rejects_bad_key_length() {
    let e = Env::default();
    let v = rfc_vector(&e);
    let mut key = v.key.clone();
    key.pop_back();
    client(&e).verify(&v.message, &key, &v.sig);
}

#[test]
fn lms_canonicalize_is_identity() {
    let e = Env::default();
    let v = rfc_vector(&e);
    let c = client(&e);
    assert_eq!(c.canonicalize_key(&v.key), v.key);
    let keys = soroban_sdk::vec![
        &e,
        v.key.clone(),
        Bytes::from_slice(&e, &key_bytes()),
        v.key.clone()
    ];
    assert_eq!(c.batch_canonicalize_key(&keys), keys);
}

#[test]
#[should_panic(expected = "Error(Contract, #5112)")]
fn lms_canonicalize_rejects_wrong_type() {
    let e = Env::default();
    let mut k = key_bytes();
    k[3] = 0x05;
    client(&e).canonicalize_key(&Bytes::from_slice(&e, &k));
}

#[test]
#[should_panic(expected = "Error(Contract, #5110)")]
fn lms_batch_canonicalize_rejects_bad_length() {
    let e = Env::default();
    let v = rfc_vector(&e);
    client(&e).batch_canonicalize_key(&soroban_sdk::vec![&e, v.key, Bytes::new(&e)]);
}

/// The host-side cost of the most expensive verification: every chain digit
/// 0, so all 67 chains run 15 hashes (1,005 chain hashes), plus parsing, the
/// message hash, `Kc` and the 11 Merkle hashes. Measured outside the VM;
/// the wasm cost with metering is measured by the cross-workspace suite.
#[test]
fn lms_worst_case_host_cost_under_20m() {
    let e = Env::default();
    let v = rfc_vector(&e);
    e.cost_estimate().budget().reset_unlimited();

    // Everything `verify` does, with the digits forced to the worst case.
    let key = parse_public_key(&e, &v.key);
    let sig = parse_signature(&e, &v.sig);
    let _ = ots_public_key_candidate(&e, &key.id, sig.q, &v.message, &sig.c, &sig.y);
    let kc = candidate_from_digits(
        &e,
        &key.id.to_array(),
        &sig.q.to_be_bytes(),
        &[0u8; 34],
        &sig.y,
    );
    let _ = root_from_path(&e, &key.id, sig.q, &kc, &sig.path);
    let worst = e.cost_estimate().budget().cpu_instruction_cost();

    e.cost_estimate().budget().reset_unlimited();
    assert!(client(&e).verify(&v.message, &v.key, &v.sig));
    let rfc = e.cost_estimate().budget().cpu_instruction_cost();

    std::println!(
        "verifier-lms host-side cost: worst case cpu={worst}, RFC vector verify cpu={rfc}"
    );
    assert!(worst < 20_000_000, "worst case {worst} >= 20M");
}
