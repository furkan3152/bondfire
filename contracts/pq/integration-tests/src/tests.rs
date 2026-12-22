//! The release wasm of every contract (from `wasm/`, built by
//! `scripts/build-contracts.sh`) in the soroban-sdk 30 test environment, with
//! real ML-DSA-65 signatures (Protocol 30 host function) and real LMS
//! signatures. Costs are measured with VM metering on.

extern crate std;

use std::sync::OnceLock;

use bondfire_test_keys::LmsTestKey;
use fips204::{
    ml_dsa_65,
    traits::{KeyGen, SerDes, Signer as _},
};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractimpl, contracttype, symbol_short,
    testutils::{Address as _, Ledger as _},
    vec,
    xdr::{
        self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ScAddress, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, ToXdr, VecM,
        WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, Map, Symbol, TryFromVal, Val, Vec,
};

mod factory {
    soroban_sdk::contractimport!(file = "../../../wasm/bondfire_factory.wasm");
}
mod vault {
    soroban_sdk::contractimport!(file = "../../../wasm/bondfire_vault.wasm");
}
mod guard {
    soroban_sdk::contractimport!(file = "../../../wasm/bondfire_swap_guard.wasm");
}
const LMS_VERIFIER: &[u8] = include_bytes!("../../../../wasm/bondfire_verifier_lms.wasm");
const MLDSA_VERIFIER: &[u8] = include_bytes!("../../../../wasm/bondfire_verifier_ml_dsa_65.wasm");
const SPENDING_LIMIT: &[u8] =
    include_bytes!("../../../../wasm/multisig_spending_limit_policy_example.wasm");

/// The message every `External` signer of an OpenZeppelin smart account
/// signs is `sha256(XDR(AuthDigestPreimage))`; same layout as
/// `stellar_accounts::smart_account::AuthDigestPreimage`.
#[contracttype]
struct AuthDigestPreimage {
    account: Address,
    signature_payload: BytesN<32>,
    context_rule_ids: Vec<u32>,
}

/// A pool double: reserves only (they set the spot price for the grant).
#[contract]
pub struct TestPool;

#[contractimpl]
impl TestPool {
    pub fn set_reserves(e: Env, reserves: Vec<u128>) {
        e.storage().instance().set(&symbol_short!("r"), &reserves);
    }

    pub fn get_reserves(e: Env) -> Vec<u128> {
        e.storage()
            .instance()
            .get(&symbol_short!("r"))
            .expect("set by the test")
    }
}

/// Owner cost limit (SPEC 6.1): both owner signatures under 30M CPU.
const OWNER_AUTH_CPU_LIMIT: u64 = 30_000_000;
/// Keeper buy limit (SPEC 6.1): one ML-DSA signature and both policies under
/// 12M CPU.
const AGENT_AUTH_CPU_LIMIT: u64 = 12_000_000;

struct MlDsaKey {
    public_key: [u8; 1952],
    private_key: ml_dsa_65::PrivateKey,
}

impl MlDsaKey {
    fn new(seed: u8) -> Self {
        let (pk, sk) = ml_dsa_65::KG::keygen_from_seed(&[seed; 32]);
        Self {
            public_key: pk.into_bytes(),
            private_key: sk,
        }
    }

    fn key_hash(&self, e: &Env) -> BytesN<32> {
        e.crypto()
            .sha256(&Bytes::from_slice(e, &self.public_key))
            .to_bytes()
    }

    /// `sig_data` for the ML-DSA verifier: `public_key || signature`.
    fn sign(&self, e: &Env, message: &[u8]) -> Bytes {
        let sig = self
            .private_key
            .try_sign_with_seed(&[0x11; 32], message, &[])
            .expect("valid key");
        let mut out = Bytes::from_slice(e, &self.public_key);
        out.append(&Bytes::from_slice(e, &sig));
        out
    }
}

fn owner_lms() -> &'static LmsTestKey {
    static KEY: OnceLock<LmsTestKey> = OnceLock::new();
    KEY.get_or_init(|| LmsTestKey::new([0x3e; 16], [0x4f; 32]))
}

fn bytes_vec(b: &Bytes) -> std::vec::Vec<u8> {
    let mut out = std::vec![0u8; b.len() as usize];
    b.copy_into_slice(&mut out);
    out
}

struct World {
    e: Env,
    config: factory::VaultConfig,
    camp: Address,
    owner: MlDsaKey,
    pool: Address,
}

fn world() -> World {
    let e = Env::default();
    e.cost_estimate().budget().reset_unlimited();
    e.ledger().set_sequence_number(50_000);
    let pool = e.register(TestPool, ());
    TestPoolClient::new(&e, &pool).set_reserves(&vec![
        &e,
        10_159_215_771_321u128,
        10_987_297_531_219u128,
    ]);
    let config = factory::VaultConfig {
        mldsa_verifier: e.register(MLDSA_VERIFIER, ()),
        lms_verifier: e.register(LMS_VERIFIER, ()),
        spending_limit: e.register(SPENDING_LIMIT, ()),
        swap_guard: e.register(guard::WASM, ()),
        pool: pool.clone(),
        usdc: Address::generate(&e),
        ustry: Address::generate(&e),
        usdc_idx: 1,
        ustry_idx: 0,
        max_weekly_limit: 1_000_000_000,
    };
    let vault_hash = e.deployer().upload_contract_wasm(vault::WASM);
    let factory_id = e.register(factory::WASM, (vault_hash, config.clone()));
    let f = factory::Client::new(&e, &factory_id);

    // Deploy a camp with real proofs of possession.
    let owner = MlDsaKey::new(1);
    let key_hash = owner.key_hash(&e);
    let lms_pk = BytesN::from_array(&e, &owner_lms().public_key());
    let salt = BytesN::from_array(&e, &[9; 32]);
    let camp = f.predict_address(&key_hash, &lms_pk, &salt);
    let mut input = Bytes::from_slice(&e, b"bondfire/v1/pop");
    input.append(&e.ledger().network_id().into());
    input.append(&camp.clone().to_xdr(&e));
    input.append(&key_hash.clone().into());
    input.append(&lms_pk.clone().into());
    let pop = bytes_vec(&e.crypto().sha256(&input).into());
    let deployed = f.deploy(
        &key_hash,
        &lms_pk,
        &owner.sign(&e, &pop),
        &Bytes::from_slice(&e, &owner_lms().sign(0, &pop)),
        &salt,
    );
    assert_eq!(deployed, camp);
    World {
        e,
        config,
        camp,
        owner,
        pool,
    }
}

impl World {
    fn vault(&self) -> vault::Client<'_> {
        vault::Client::new(&self.e, &self.camp)
    }

    fn digest(&self, payload: &BytesN<32>, rule_ids: &Vec<u32>) -> std::vec::Vec<u8> {
        let preimage = AuthDigestPreimage {
            account: self.camp.clone(),
            signature_payload: payload.clone(),
            context_rule_ids: rule_ids.clone(),
        };
        bytes_vec(&self.e.crypto().sha256(&preimage.to_xdr(&self.e)).into())
    }

    fn take_out(&self) -> Context {
        let e = &self.e;
        Context::Contract(ContractContext {
            contract: self.config.ustry.clone(),
            fn_name: Symbol::new(e, "transfer"),
            args: vec![
                e,
                self.camp.into_val(e),
                Address::generate(e).into_val(e),
                10i128.into_val(e),
            ],
        })
    }

    /// Runs `__check_auth` of the camp wasm and returns the CPU it used.
    fn check_auth(
        &self,
        payload: &BytesN<32>,
        auth: vault::AuthPayload,
        contexts: &Vec<Context>,
    ) -> Result<u64, ()> {
        self.e.cost_estimate().budget().reset_unlimited();
        let auth: Val = auth.into_val(&self.e);
        let r = self.e.try_invoke_contract_check_auth::<soroban_sdk::Error>(
            &self.camp, payload, auth, contexts,
        );
        let cpu = self.e.cost_estimate().budget().cpu_instruction_cost();
        r.map(|_| cpu).map_err(|_| ())
    }

    fn owner_auth(&self, payload: &BytesN<32>, q: u32, mldsa: &MlDsaKey) -> vault::AuthPayload {
        let e = &self.e;
        let rule_ids = vec![e, 0u32];
        let digest = self.digest(payload, &rule_ids);
        let mut signers = Map::new(e);
        signers.set(
            vault::Signer::External(self.config.mldsa_verifier.clone(), mldsa.key_hash(e).into()),
            mldsa.sign(e, &digest),
        );
        signers.set(
            vault::Signer::External(
                self.config.lms_verifier.clone(),
                Bytes::from_array(e, &owner_lms().public_key()),
            ),
            Bytes::from_slice(e, &owner_lms().sign(q, &digest)),
        );
        vault::AuthPayload {
            signers,
            context_rule_ids: rule_ids,
        }
    }
}

#[test]
fn owner_auth_with_real_mldsa_and_lms() {
    let w = world();
    assert_eq!(w.vault().lms_next_leaf(), 1);
    let payload = BytesN::from_array(&w.e, &[1; 32]);
    let cpu = w
        .check_auth(
            &payload,
            w.owner_auth(&payload, 1, &w.owner),
            &vec![&w.e, w.take_out()],
        )
        .expect("owner authorized");
    std::println!("owner authorization (ML-DSA-65 + LMS, wasm, metered): cpu={cpu}");
    assert!(
        cpu < OWNER_AUTH_CPU_LIMIT,
        "owner authorization {cpu} >= {OWNER_AUTH_CPU_LIMIT}"
    );
    assert_eq!(w.vault().lms_next_leaf(), 2);
}

/// A valid ML-DSA-65 signature from any key but the owner's cannot act as
/// the owner, even next to the owner's valid LMS signature.
#[test]
fn owner_auth_rejects_another_mldsa_key() {
    let w = world();
    let payload = BytesN::from_array(&w.e, &[2; 32]);
    let stranger = MlDsaKey::new(2);
    assert!(w
        .check_auth(
            &payload,
            w.owner_auth(&payload, 1, &stranger),
            &vec![&w.e, w.take_out()]
        )
        .is_err());
    assert_eq!(w.vault().lms_next_leaf(), 1);
}

#[test]
fn owner_auth_rejects_tampered_mldsa_signature() {
    let w = world();
    let payload = BytesN::from_array(&w.e, &[3; 32]);
    let mut auth = w.owner_auth(&payload, 1, &w.owner);
    let signer = vault::Signer::External(
        w.config.mldsa_verifier.clone(),
        w.owner.key_hash(&w.e).into(),
    );
    let mut sig = auth.signers.get(signer.clone()).expect("signed");
    let last = sig.len() - 1;
    sig.set(last, sig.get(last).expect("non-empty") ^ 1);
    auth.signers.set(signer, sig);
    assert!(w
        .check_auth(&payload, auth, &vec![&w.e, w.take_out()])
        .is_err());
}

#[test]
fn keeper_buy_with_real_mldsa_agent_key() {
    let w = world();
    let e = &w.e;
    let agent = MlDsaKey::new(7);
    let weekly = 20 * 10_000_000i128;
    let spot = 10_987_297_531_219i128 * 10_000_000 / 10_159_215_771_321;
    let ceiling = spot * 103 / 100;

    e.mock_all_auths();
    w.vault().grant_keeper(
        &agent.key_hash(e),
        &weekly,
        &1,
        &PERIOD_WEEK,
        &ceiling,
        &(e.ledger().sequence() + 100_000),
    );
    e.set_auths(&[]);
    let keeper = w.vault().keeper().expect("granted");

    let amount = 10 * 10_000_000i128;
    let out_min = (amount * 10_000_000 + ceiling - 1) / ceiling;
    let contexts = vec![
        e,
        Context::Contract(ContractContext {
            contract: w.pool.clone(),
            fn_name: Symbol::new(e, "swap"),
            args: vec![
                e,
                w.camp.into_val(e),
                1u32.into_val(e),
                0u32.into_val(e),
                (amount as u128).into_val(e),
                (out_min as u128).into_val(e),
            ],
        }),
        Context::Contract(ContractContext {
            contract: w.config.usdc.clone(),
            fn_name: Symbol::new(e, "transfer"),
            args: vec![
                e,
                w.camp.into_val(e),
                w.pool.into_val(e),
                amount.into_val(e),
            ],
        }),
    ];
    let payload = BytesN::from_array(e, &[4; 32]);
    let rule_ids = vec![e, keeper.buy_rule, keeper.pay_rule];
    let digest = w.digest(&payload, &rule_ids);
    let mut signers = Map::new(e);
    signers.set(
        vault::Signer::External(w.config.mldsa_verifier.clone(), agent.key_hash(e).into()),
        agent.sign(e, &digest),
    );
    let auth = vault::AuthPayload {
        signers,
        context_rule_ids: rule_ids,
    };

    let cpu = w
        .check_auth(&payload, auth, &contexts)
        .expect("keeper buy authorized");
    std::println!("keeper buy authorization (ML-DSA-65 + spending limit + swap guard, wasm, metered): cpu={cpu}");
    assert!(
        cpu < AGENT_AUTH_CPU_LIMIT,
        "keeper buy authorization {cpu} >= {AGENT_AUTH_CPU_LIMIT}"
    );

    let g = guard::Client::new(e, &w.config.swap_guard);
    assert_eq!(g.stats(&w.camp).usdc_in, amount);
}

// ------------------ keeper limits and owner calls ------------------

/// USDC base units (7 decimals).
const USDC: i128 = 10_000_000;
const WEEKLY: i128 = 20 * USDC;
/// Ledgers of a daily and a weekly plan.
const PERIOD_DAY: u32 = 17_280;
const PERIOD_WEEK: u32 = 120_960;

impl World {
    /// The price ceiling the tests grant: pool spot x 1.03.
    fn ceiling(&self) -> i128 {
        let spot = 10_987_297_531_219i128 * 10_000_000 / 10_159_215_771_321;
        spot * 103 / 100
    }

    fn grant_args(&self, agent: &MlDsaKey, weekly: i128) -> (BytesN<32>, i128, i128, u32) {
        (
            agent.key_hash(&self.e),
            weekly,
            self.ceiling(),
            self.e.ledger().sequence() + 100_000,
        )
    }

    /// The authorization entry for calling `fn_name(args)` on the camp as
    /// its owner: the host derives the signature payload from it and runs
    /// the camp's `__check_auth` on real ML-DSA-65 and LMS (leaf `q`)
    /// signatures over the OpenZeppelin digest.
    fn owner_entry(&self, fn_name: &str, args: Vec<Val>, q: u32) -> SorobanAuthorizationEntry {
        let e = &self.e;
        let address = ScAddress::from(&self.camp);
        let args: std::vec::Vec<ScVal> = args
            .iter()
            .map(|v| ScVal::try_from_val(e, &v).expect("argument converts"))
            .collect();
        let invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: address.clone(),
                function_name: fn_name.try_into().expect("symbol"),
                args: args.try_into().expect("few arguments"),
            }),
            sub_invocations: VecM::default(),
        };
        let nonce = i64::from(q);
        let expiry = e.ledger().sequence() + 100;
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: xdr::Hash(e.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: expiry,
            invocation: invocation.clone(),
        })
        .to_xdr(Limits::none())
        .expect("encodes");
        let payload = e
            .crypto()
            .sha256(&Bytes::from_slice(e, &preimage))
            .to_bytes();
        let auth: Val = self.owner_auth(&payload, q, &self.owner).into_val(e);
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address,
                nonce,
                signature_expiration_ledger: expiry,
                signature: ScVal::try_from_val(e, &auth).expect("payload converts"),
            }),
            root_invocation: invocation,
        }
    }

    /// Grants a keeper's pass under real owner signatures with leaf `q`.
    fn grant_signed(&self, agent: &MlDsaKey, weekly: i128, q: u32) -> vault::KeeperInfo {
        let e = &self.e;
        let (hash, weekly, ceiling, until) = self.grant_args(agent, weekly);
        let args = vec![
            e,
            hash.into_val(e),
            weekly.into_val(e),
            1u32.into_val(e),
            PERIOD_WEEK.into_val(e),
            ceiling.into_val(e),
            until.into_val(e),
        ];
        e.set_auths(&[self.owner_entry("grant_keeper", args, q)]);
        self.vault()
            .grant_keeper(&hash, &weekly, &1, &PERIOD_WEEK, &ceiling, &until);
        self.vault().keeper().expect("granted")
    }

    /// A keeper buy of `amount` USDC signed by `agent` (real ML-DSA-65).
    fn agent_buy(
        &self,
        agent: &MlDsaKey,
        keeper: &vault::KeeperInfo,
        amount: i128,
    ) -> Result<u64, ()> {
        let e = &self.e;
        let out_min = (amount * 10_000_000 + keeper.max_price - 1) / keeper.max_price;
        let contexts = vec![
            e,
            Context::Contract(ContractContext {
                contract: self.pool.clone(),
                fn_name: Symbol::new(e, "swap"),
                args: vec![
                    e,
                    self.camp.into_val(e),
                    1u32.into_val(e),
                    0u32.into_val(e),
                    (amount as u128).into_val(e),
                    (out_min as u128).into_val(e),
                ],
            }),
            Context::Contract(ContractContext {
                contract: self.config.usdc.clone(),
                fn_name: Symbol::new(e, "transfer"),
                args: vec![
                    e,
                    self.camp.into_val(e),
                    self.pool.into_val(e),
                    amount.into_val(e),
                ],
            }),
        ];
        let payload = BytesN::from_array(e, &[amount as u8; 32]);
        let rule_ids = vec![e, keeper.buy_rule, keeper.pay_rule];
        let digest = self.digest(&payload, &rule_ids);
        let mut signers = Map::new(e);
        signers.set(
            vault::Signer::External(self.config.mldsa_verifier.clone(), agent.key_hash(e).into()),
            agent.sign(e, &digest),
        );
        let auth = vault::AuthPayload {
            signers,
            context_rule_ids: rule_ids,
        };
        self.check_auth(&payload, auth, &contexts)
    }

    fn advance(&self, ledgers: u32) {
        let now = self.e.ledger().sequence();
        self.e.ledger().set_sequence_number(now + ledgers);
    }
}

#[test]
fn grant_with_real_two_family_owner_auth() {
    let w = world();
    let agent = MlDsaKey::new(7);
    let keeper = w.grant_signed(&agent, WEEKLY, 1);
    assert_eq!((keeper.buy_rule, keeper.pay_rule), (1, 2));
    assert_eq!((keeper.amount, keeper.buys), (WEEKLY, 1));
    assert_eq!(keeper.period, PERIOD_WEEK);
    assert_eq!(keeper.agent_key_hash, agent.key_hash(&w.e));
    assert_eq!(w.vault().lms_next_leaf(), 2, "the grant used LMS leaf 1");
    assert!(w.agent_buy(&agent, &keeper, 10 * USDC).is_ok());
}

#[test]
fn grant_rejected_without_the_owner_signatures() {
    let w = world();
    let agent = MlDsaKey::new(7);
    let e = &w.e;
    let (hash, weekly, ceiling, until) = w.grant_args(&agent, WEEKLY);
    // Signed for another call (a smaller limit): the payload differs.
    let args = vec![
        e,
        hash.into_val(e),
        (weekly / 2).into_val(e),
        1u32.into_val(e),
        PERIOD_WEEK.into_val(e),
        ceiling.into_val(e),
        until.into_val(e),
    ];
    e.set_auths(&[w.owner_entry("grant_keeper", args, 1)]);
    assert!(w
        .vault()
        .try_grant_keeper(&hash, &weekly, &1, &PERIOD_WEEK, &ceiling, &until)
        .is_err());
    e.set_auths(&[]);
    assert!(w
        .vault()
        .try_grant_keeper(&hash, &weekly, &1, &PERIOD_WEEK, &ceiling, &until)
        .is_err());
    assert!(w.vault().keeper().is_none());
    assert_eq!(w.vault().lms_next_leaf(), 1);
}

#[test]
fn over_limit_buy_rejected_with_real_agent_key() {
    let w = world();
    let agent = MlDsaKey::new(7);
    let keeper = w.grant_signed(&agent, WEEKLY, 1);
    assert!(w.agent_buy(&agent, &keeper, 15 * USDC).is_ok());
    w.advance(1);
    // 15 + 10 > 20 in the same week: the OpenZeppelin spending limit refuses.
    assert!(w.agent_buy(&agent, &keeper, 10 * USDC).is_err());
    // Above the limit in one buy: the swap guard refuses.
    assert!(w.agent_buy(&agent, &keeper, WEEKLY + 1).is_err());
    assert!(w.agent_buy(&agent, &keeper, 5 * USDC).is_ok());
    let g = guard::Client::new(&w.e, &w.config.swap_guard);
    assert_eq!(g.stats(&w.camp).usdc_in, 20 * USDC);
}

#[test]
fn revoke_with_real_owner_auth_stops_the_keeper() {
    let w = world();
    let agent = MlDsaKey::new(7);
    let keeper = w.grant_signed(&agent, WEEKLY, 1);
    assert!(w.agent_buy(&agent, &keeper, USDC).is_ok());

    w.e.set_auths(&[w.owner_entry("revoke_keeper", Vec::new(&w.e), 2)]);
    w.vault().revoke_keeper();
    assert!(w.vault().keeper().is_none());
    assert_eq!(w.vault().lms_next_leaf(), 3);
    w.advance(1);
    assert!(w.agent_buy(&agent, &keeper, USDC).is_err());
}

/// One owner signature turns a weekly plan into a daily one with dip buying:
/// both rules are replaced, and the first buy waits a week after the last.
#[test]
fn change_of_period_with_real_owner_auth() {
    let w = world();
    let e = &w.e;
    let agent = MlDsaKey::new(7);
    let weekly = w.grant_signed(&agent, WEEKLY, 1);
    assert!(w.agent_buy(&agent, &weekly, WEEKLY).is_ok());
    let bought_at = e.ledger().sequence();
    w.advance(1);

    let (amount, buys) = (2 * USDC, 2u32);
    let until = e.ledger().sequence() + 500_000;
    let args = vec![
        e,
        amount.into_val(e),
        buys.into_val(e),
        PERIOD_DAY.into_val(e),
        w.ceiling().into_val(e),
        until.into_val(e),
    ];
    e.set_auths(&[w.owner_entry("update_keeper", args, 2)]);
    w.vault()
        .update_keeper(&amount, &buys, &PERIOD_DAY, &w.ceiling(), &until);
    let usage = e.cost_estimate().resources();
    std::println!("change of period (wasm, metered): {usage:?}");
    assert_eq!(w.vault().lms_next_leaf(), 3, "one owner signature");

    let daily = w.vault().keeper().expect("granted");
    assert_eq!((daily.buy_rule, daily.pay_rule), (3, 4));
    assert_eq!(
        (daily.amount, daily.buys, daily.period),
        (amount, buys, PERIOD_DAY)
    );
    assert!(w.agent_buy(&agent, &weekly, USDC).is_err(), "old rules");
    w.advance(bought_at + PERIOD_WEEK - 1 - e.ledger().sequence());
    assert!(w.agent_buy(&agent, &daily, amount).is_err());
    w.advance(1);
    assert!(w.agent_buy(&agent, &daily, amount).is_ok());
    w.advance(1);
    assert!(w.agent_buy(&agent, &daily, amount).is_ok(), "the second");
    w.advance(1);
    assert!(w.agent_buy(&agent, &daily, USDC).is_err());
}
