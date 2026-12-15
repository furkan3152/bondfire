//! # LMS test keys
//!
//! An LMS (`LMS_SHA256_M32_H10`, `LMOTS_SHA256_N32_W4`) signer for tests that
//! can sign at any leaf `q`, which the vault's leaf-mark tests need. The
//! one-time keys come from the RustCrypto `lms-signature` crate
//! (`ots::SigningKey::new_from_seed`, RFC 8554 Appendix A); this crate only
//! builds the Merkle tree over them and assembles signatures. A test in this
//! crate checks its signatures against the reference verifier.
//!
//! Test-only: never a dependency of a contract.

use std::convert::Infallible;

use lms_signature::ots::{LmsOtsSha256N32W4, SigningKey as OtsSigningKey};
use rand_core::{TryCryptoRng, TryRng};
use sha2::{Digest, Sha256};
use signature::RandomizedSignerMut;

const LEAVES: u32 = 1024;
const LMS_TYPE: u32 = 6;
const OTS_TYPE: u32 = 3;

/// An LMS key pair whose whole Merkle tree is kept in memory.
pub struct LmsTestKey {
    id: [u8; 16],
    seed: [u8; 32],
    /// `tree[node]` for node numbers 1..2048 (index 0 unused), RFC 8554
    /// numbering: the root is node 1 and leaf `q` is node `1024 + q`.
    tree: Vec<[u8; 32]>,
}

impl LmsTestKey {
    /// Builds the key and its tree: 1,024 one-time public keys.
    pub fn new(id: [u8; 16], seed: [u8; 32]) -> Self {
        let mut tree = vec![[0u8; 32]; 2 * LEAVES as usize];
        for q in 0..LEAVES {
            let k = Self::ots_public(&id, &seed, q);
            let node = LEAVES + q;
            tree[node as usize] = hash(&[&id, &node.to_be_bytes(), &[0x82, 0x82], &k]);
        }
        for node in (1..LEAVES).rev() {
            let (l, r) = (tree[2 * node as usize], tree[2 * node as usize + 1]);
            tree[node as usize] = hash(&[&id, &node.to_be_bytes(), &[0x83, 0x83], &l, &r]);
        }
        Self { id, seed, tree }
    }

    fn ots_public(id: &[u8; 16], seed: &[u8; 32], q: u32) -> [u8; 32] {
        let pk: hybrid_array::Array<u8, hybrid_array::sizes::U56> =
            OtsSigningKey::<LmsOtsSha256N32W4>::new_from_seed(q, *id, seed)
                .public()
                .into();
        pk[24..].try_into().expect("K is 32 bytes")
    }

    /// The 56-byte public key: `lms_type || lmots_type || I || T[1]`.
    pub fn public_key(&self) -> [u8; 56] {
        let mut out = [0u8; 56];
        out[..4].copy_from_slice(&LMS_TYPE.to_be_bytes());
        out[4..8].copy_from_slice(&OTS_TYPE.to_be_bytes());
        out[8..24].copy_from_slice(&self.id);
        out[24..].copy_from_slice(&self.tree[1]);
        out
    }

    /// Signs `message` with leaf `q` (2,508 bytes). The caller is
    /// responsible for not reusing a leaf, as with any LMS key.
    pub fn sign(&self, q: u32, message: &[u8]) -> Vec<u8> {
        assert!(q < LEAVES, "leaf out of range");
        let mut ots = OtsSigningKey::<LmsOtsSha256N32W4>::new_from_seed(q, self.id, self.seed);
        let ots_sig: lms_signature::ots::signature::Output<LmsOtsSha256N32W4> = ots
            .try_sign_with_rng(&mut SplitMix(u64::from(q) + 1), message)
            .expect("fresh one-time key")
            .into();
        let mut out = Vec::with_capacity(2508);
        out.extend_from_slice(&q.to_be_bytes());
        out.extend_from_slice(&ots_sig);
        out.extend_from_slice(&LMS_TYPE.to_be_bytes());
        let mut node = LEAVES + q;
        for _ in 0..10 {
            out.extend_from_slice(&self.tree[(node ^ 1) as usize]);
            node /= 2;
        }
        assert_eq!(out.len(), 2508);
        out
    }
}

fn hash(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

/// Deterministic randomness for the LM-OTS randomizer `C`.
struct SplitMix(u64);

impl TryRng for SplitMix {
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

impl TryCryptoRng for SplitMix {}

#[cfg(test)]
mod test {
    use lms_signature::lms::{LmsSha256M32H10, Signature, SigningKey, VerifyingKey};
    use lms_signature::ots::LmsOtsSha256N32W4;
    use signature::Verifier;

    use super::LmsTestKey;

    type Mode = LmsSha256M32H10<LmsOtsSha256N32W4>;

    #[test]
    fn test_key_matches_reference_key_and_verifier() {
        let (id, seed) = ([7u8; 16], [9u8; 32]);
        let key = LmsTestKey::new(id, seed);
        let reference = SigningKey::<Mode>::new_from_seed(id, seed).expect("32-byte seed");
        let reference_pk: hybrid_array::Array<u8, hybrid_array::sizes::U56> =
            reference.public().into();
        assert_eq!(key.public_key().as_slice(), reference_pk.as_slice());

        let vk = VerifyingKey::<Mode>::try_from(&key.public_key()[..]).expect("valid key");
        for q in [0, 1, 511, 992, 1023] {
            let sig = key.sign(q, b"message");
            let sig = Signature::<Mode>::try_from(&sig[..]).expect("valid encoding");
            assert!(vk.verify(b"message", &sig).is_ok(), "leaf {q}");
            assert!(vk.verify(b"other", &sig).is_err());
        }
    }
}
