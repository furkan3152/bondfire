extern crate std;

use fips204::{
    ml_dsa_65,
    traits::{KeyGen, SerDes, Signer},
};
use soroban_sdk::{vec, Bytes, Env};

use crate::{MlDsa65Verifier, MlDsa65VerifierClient, PUBLIC_KEY_LEN, SIGNATURE_LEN, SIG_DATA_LEN};

const NOBLE_VECTOR: &str = include_str!("../test-vectors/noble-ml-dsa-65.json");

/// CPU instructions of one ML-DSA-65 host verification, measured in the
/// pre-window probe (docs/pre-window/PRE_WINDOW.md).
const PROBE_VERIFY_CPU: u64 = 2_549_928;

struct Keypair {
    public_key: [u8; 1952],
    private_key: ml_dsa_65::PrivateKey,
}

fn keypair(seed: u8) -> Keypair {
    let (public_key, private_key) = ml_dsa_65::KG::keygen_from_seed(&[seed; 32]);
    Keypair {
        public_key: public_key.into_bytes(),
        private_key,
    }
}

fn sign(kp: &Keypair, message: &[u8], ctx: &[u8]) -> [u8; 3309] {
    kp.private_key
        .try_sign_with_seed(&[0x5a; 32], message, ctx)
        .expect("signing with a valid key")
}

fn key_data(e: &Env, public_key: &[u8]) -> Bytes {
    e.crypto().sha256(&Bytes::from_slice(e, public_key)).into()
}

fn sig_data(e: &Env, public_key: &[u8], signature: &[u8]) -> Bytes {
    let mut out = Bytes::from_slice(e, public_key);
    out.append(&Bytes::from_slice(e, signature));
    out
}

fn setup() -> (Env, MlDsa65VerifierClient<'static>) {
    let e = Env::default();
    let id = e.register(MlDsa65Verifier, ());
    let client = MlDsa65VerifierClient::new(&e, &id);
    (e, client)
}

fn hex(s: &str) -> std::vec::Vec<u8> {
    assert!(s.len().is_multiple_of(2), "hex string of odd length");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex digit"))
        .collect()
}

/// Reads a hex string field from the flat JSON test vector.
fn json_field<'a>(json: &'a str, name: &str) -> &'a str {
    let key = std::format!("\"{name}\":");
    let after_key = json.find(&key).expect("field present") + key.len();
    let start = after_key + json[after_key..].find('"').expect("opening quote") + 1;
    let len = json[start..].find('"').expect("closing quote");
    &json[start..start + len]
}

const MESSAGE: [u8; 32] = [7u8; 32];

#[test]
fn mldsa_accepts_valid() {
    let (e, client) = setup();
    let kp = keypair(1);
    let signature = sign(&kp, &MESSAGE, &[]);
    assert!(client.verify(
        &Bytes::from_array(&e, &MESSAGE),
        &key_data(&e, &kp.public_key),
        &sig_data(&e, &kp.public_key, &signature),
    ));
}

#[test]
fn mldsa_accepts_noble_signature() {
    let (e, client) = setup();
    let public_key = hex(json_field(NOBLE_VECTOR, "public_key"));
    let signature = hex(json_field(NOBLE_VECTOR, "signature"));
    let message = hex(json_field(NOBLE_VECTOR, "message"));
    assert_eq!(public_key.len() as u32, PUBLIC_KEY_LEN);
    assert_eq!(signature.len() as u32, SIGNATURE_LEN);
    assert_eq!(message.len(), 32);
    assert!(client.verify(
        &Bytes::from_slice(&e, &message),
        &key_data(&e, &public_key),
        &sig_data(&e, &public_key, &signature),
    ));
}

#[test]
#[should_panic(expected = "Error(Crypto, InvalidInput)")]
fn mldsa_rejects_bitflip_sig() {
    let (e, client) = setup();
    let kp = keypair(1);
    let mut signature = sign(&kp, &MESSAGE, &[]);
    signature[100] ^= 0x01;
    client.verify(
        &Bytes::from_array(&e, &MESSAGE),
        &key_data(&e, &kp.public_key),
        &sig_data(&e, &kp.public_key, &signature),
    );
}

#[test]
#[should_panic(expected = "Error(Crypto, InvalidInput)")]
fn mldsa_rejects_wrong_msg() {
    let (e, client) = setup();
    let kp = keypair(1);
    let signature = sign(&kp, &MESSAGE, &[]);
    let mut other = MESSAGE;
    other[0] ^= 0x80;
    client.verify(
        &Bytes::from_array(&e, &other),
        &key_data(&e, &kp.public_key),
        &sig_data(&e, &kp.public_key, &signature),
    );
}

#[test]
#[should_panic(expected = "Error(Crypto, InvalidInput)")]
fn mldsa_rejects_nonempty_ctx_signature() {
    let (e, client) = setup();
    let kp = keypair(1);
    let signature = sign(&kp, &MESSAGE, b"bondfire");
    client.verify(
        &Bytes::from_array(&e, &MESSAGE),
        &key_data(&e, &kp.public_key),
        &sig_data(&e, &kp.public_key, &signature),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5102)")]
fn mldsa_rejects_pk_hash_mismatch() {
    let (e, client) = setup();
    let signer = keypair(1);
    let registered = keypair(2);
    let signature = sign(&signer, &MESSAGE, &[]);
    // A valid signature by another key does not pass for the registered key.
    client.verify(
        &Bytes::from_array(&e, &MESSAGE),
        &key_data(&e, &registered.public_key),
        &sig_data(&e, &signer.public_key, &signature),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5100)")]
fn mldsa_rejects_bad_lengths_key_data() {
    let (e, client) = setup();
    let kp = keypair(1);
    let signature = sign(&kp, &MESSAGE, &[]);
    let mut short_key = key_data(&e, &kp.public_key);
    short_key.pop_back();
    client.verify(
        &Bytes::from_array(&e, &MESSAGE),
        &short_key,
        &sig_data(&e, &kp.public_key, &signature),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5101)")]
fn mldsa_rejects_bad_lengths_short_sig_data() {
    let (e, client) = setup();
    let kp = keypair(1);
    let signature = sign(&kp, &MESSAGE, &[]);
    let mut data = sig_data(&e, &kp.public_key, &signature);
    data.pop_back();
    client.verify(
        &Bytes::from_array(&e, &MESSAGE),
        &key_data(&e, &kp.public_key),
        &data,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5101)")]
fn mldsa_rejects_bad_lengths_long_sig_data() {
    let (e, client) = setup();
    let kp = keypair(1);
    let signature = sign(&kp, &MESSAGE, &[]);
    let mut data = sig_data(&e, &kp.public_key, &signature);
    data.push_back(0);
    assert_eq!(data.len(), SIG_DATA_LEN + 1);
    client.verify(
        &Bytes::from_array(&e, &MESSAGE),
        &key_data(&e, &kp.public_key),
        &data,
    );
}

#[test]
fn mldsa_canonicalize_is_identity() {
    let (e, client) = setup();
    let kp = keypair(3);
    let key = key_data(&e, &kp.public_key);
    assert_eq!(client.canonicalize_key(&key), key);
}

#[test]
fn mldsa_batch_canonicalize_keeps_order() {
    let (e, client) = setup();
    let a = key_data(&e, &keypair(4).public_key);
    let b = key_data(&e, &keypair(5).public_key);
    let keys = vec![&e, a.clone(), b.clone(), a.clone()];
    assert_eq!(client.batch_canonicalize_key(&keys), keys);
}

#[test]
#[should_panic(expected = "Error(Contract, #5100)")]
fn mldsa_canonicalize_rejects_bad_length() {
    let (e, client) = setup();
    client.canonicalize_key(&Bytes::from_array(&e, &[1u8; 33]));
}

#[test]
#[should_panic(expected = "Error(Contract, #5100)")]
fn mldsa_batch_canonicalize_rejects_bad_length() {
    let (e, client) = setup();
    let good = key_data(&e, &keypair(4).public_key);
    client.batch_canonicalize_key(&vec![&e, good, Bytes::new(&e)]);
}

/// Host-side cost of `verify` with the contract registered natively: the
/// ML-DSA host function, the key hash and object conversions. Wasm
/// instantiation and guest metering are not included; the full on-chain cost
/// is measured by the cross-workspace suite with the release wasm.
#[test]
fn mldsa_verify_host_cost_near_probe() {
    let (e, client) = setup();
    let kp = keypair(6);
    let signature = sign(&kp, &MESSAGE, &[]);
    let hash = Bytes::from_array(&e, &MESSAGE);
    let key = key_data(&e, &kp.public_key);
    let data = sig_data(&e, &kp.public_key, &signature);

    e.cost_estimate().budget().reset_unlimited();
    client.verify(&hash, &key, &data);
    let cpu = e.cost_estimate().budget().cpu_instruction_cost();
    let mem = e.cost_estimate().budget().memory_bytes_cost();
    std::println!("verifier-ml-dsa-65 verify (host side): cpu={cpu} mem={mem}");

    let low = PROBE_VERIFY_CPU * 9 / 10;
    let high = PROBE_VERIFY_CPU * 11 / 10;
    assert!(
        (low..=high).contains(&cpu),
        "cpu {cpu} outside {low}..={high}"
    );
}
