extern crate std;

use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    vec, Address, Bytes, Env, String, Vec,
};
use stellar_accounts::smart_account::{ContextRule, ContextRuleType, Signer};

use crate::{GuardParams, Role, SwapGuard, SwapGuardClient, MIN_BUY};

pub(crate) struct Setup {
    pub e: Env,
    pub guard: SwapGuardClient<'static>,
    pub account: Address,
    pub pool: Address,
    pub usdc: Address,
    pub verifier: Address,
}

/// USDC is index 1 and USTRY index 0, as in the mainnet pool.
pub(crate) const USDC_IDX: u32 = 1;
pub(crate) const USTRY_IDX: u32 = 0;
/// 20 USDC per buy at most.
pub(crate) const PER_BUY_MAX: i128 = 20 * MIN_BUY;
/// 1.1 USDC per USTRY.
pub(crate) const MAX_PRICE: i128 = 11_000_000;
pub(crate) const PERIOD: u32 = 120_960;

pub(crate) fn setup() -> Setup {
    setup_in(Env::default())
}

/// A setup that writes no test snapshot, for property tests.
pub(crate) fn setup_quiet() -> Setup {
    setup_in(Env::new_with_config(
        soroban_sdk::testutils::EnvTestConfig {
            capture_snapshot_at_drop: false,
        },
    ))
}

fn setup_in(e: Env) -> Setup {
    e.mock_all_auths();
    e.ledger().set_sequence_number(1_000);
    let id = e.register(SwapGuard, ());
    let guard = SwapGuardClient::new(&e, &id);
    Setup {
        account: Address::generate(&e),
        pool: Address::generate(&e),
        usdc: Address::generate(&e),
        verifier: Address::generate(&e),
        guard,
        e,
    }
}

impl Setup {
    pub fn params(&self) -> GuardParams {
        GuardParams {
            pool: self.pool.clone(),
            usdc: self.usdc.clone(),
            usdc_idx: USDC_IDX,
            ustry_idx: USTRY_IDX,
            per_buy_max: PER_BUY_MAX,
            max_price: MAX_PRICE,
            period: PERIOD,
        }
    }

    pub fn agent(&self) -> Signer {
        Signer::External(
            self.verifier.clone(),
            Bytes::from_array(&self.e, &[9u8; 32]),
        )
    }

    pub fn rule(&self, id: u32, context_type: ContextRuleType) -> ContextRule {
        self.rule_with_signers(id, context_type, vec![&self.e, self.agent()])
    }

    pub fn rule_with_signers(
        &self,
        id: u32,
        context_type: ContextRuleType,
        signers: Vec<Signer>,
    ) -> ContextRule {
        ContextRule {
            id,
            context_type,
            name: String::from_str(&self.e, "keeper"),
            signer_ids: Vec::from_iter(&self.e, (0..signers.len()).map(|i| i + 1)),
            signers,
            policies: vec![&self.e, self.guard.address.clone()],
            policy_ids: vec![&self.e, 1],
            valid_until: None,
        }
    }

    pub fn buy_rule(&self) -> ContextRule {
        self.rule(1, ContextRuleType::CallContract(self.pool.clone()))
    }

    pub fn pay_rule(&self) -> ContextRule {
        self.rule(2, ContextRuleType::CallContract(self.usdc.clone()))
    }

    pub fn install_both(&self) {
        self.guard
            .install(&self.params(), &self.buy_rule(), &self.account);
        self.guard
            .install(&self.params(), &self.pay_rule(), &self.account);
    }
}

// ------------------ install / uninstall / set_terms ------------------

#[test]
fn install_twice_per_grant_two_rules_ok() {
    let s = setup();
    s.install_both();
    let buy = s.guard.rule(&s.account, &1).expect("buy rule installed");
    let pay = s.guard.rule(&s.account, &2).expect("pay rule installed");
    assert_eq!(buy.role, Role::Swap);
    assert_eq!(pay.role, Role::Pay);
    assert_eq!((buy.not_before, pay.not_before), (0, 0));
    assert_eq!(buy.per_buy_max, PER_BUY_MAX);
    assert_eq!(buy.max_price, MAX_PRICE);
}

#[test]
#[should_panic(expected = "Error(Contract, #5211)")]
fn install_same_rule_twice_fails() {
    let s = setup();
    s.guard.install(&s.params(), &s.buy_rule(), &s.account);
    s.guard.install(&s.params(), &s.buy_rule(), &s.account);
}

#[test]
#[should_panic(expected = "Error(Contract, #5212)")]
fn install_on_default_rule_fails() {
    let s = setup();
    s.guard.install(
        &s.params(),
        &s.rule(0, ContextRuleType::Default),
        &s.account,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5212)")]
fn install_on_other_contract_rule_fails() {
    let s = setup();
    let other = Address::generate(&s.e);
    s.guard.install(
        &s.params(),
        &s.rule(3, ContextRuleType::CallContract(other)),
        &s.account,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5213)")]
fn install_rejects_per_buy_max_below_min_buy() {
    let s = setup();
    let mut p = s.params();
    p.per_buy_max = MIN_BUY - 1;
    s.guard.install(&p, &s.buy_rule(), &s.account);
}

#[test]
#[should_panic(expected = "Error(Contract, #5213)")]
fn install_rejects_zero_price() {
    let s = setup();
    let mut p = s.params();
    p.max_price = 0;
    s.guard.install(&p, &s.buy_rule(), &s.account);
}

#[test]
#[should_panic(expected = "Error(Contract, #5213)")]
fn install_rejects_zero_period() {
    let s = setup();
    let mut p = s.params();
    p.period = 0;
    s.guard.install(&p, &s.buy_rule(), &s.account);
}

#[test]
fn uninstall_one_rule_keeps_the_other() {
    let s = setup();
    s.install_both();
    s.guard.uninstall(&s.buy_rule(), &s.account);
    assert!(s.guard.rule(&s.account, &1).is_none());
    assert!(s.guard.rule(&s.account, &2).is_some());
}

#[test]
#[should_panic(expected = "Error(Contract, #5210)")]
fn uninstall_not_installed_fails() {
    let s = setup();
    s.guard.uninstall(&s.buy_rule(), &s.account);
}

#[test]
fn set_terms_changes_limits_only() {
    let s = setup();
    s.install_both();
    s.guard
        .set_terms(&s.account, &1, &(5 * MIN_BUY), &12_000_000);
    let buy = s.guard.rule(&s.account, &1).expect("installed");
    assert_eq!(
        (buy.per_buy_max, buy.max_price, buy.not_before),
        (5 * MIN_BUY, 12_000_000, 0)
    );
    assert_eq!(buy.role, Role::Swap);
}

#[test]
#[should_panic(expected = "Error(Contract, #5213)")]
fn set_terms_rejects_invalid_terms() {
    let s = setup();
    s.install_both();
    s.guard.set_terms(&s.account, &1, &PER_BUY_MAX, &-1);
}

#[test]
#[should_panic(expected = "Error(Contract, #5210)")]
fn set_terms_on_missing_rule_fails() {
    let s = setup();
    s.guard.set_terms(&s.account, &7, &PER_BUY_MAX, &MAX_PRICE);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn set_terms_requires_account_auth() {
    let s = setup();
    s.install_both();
    s.e.set_auths(&[]);
    s.guard.set_terms(&s.account, &1, &PER_BUY_MAX, &MAX_PRICE);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn install_requires_account_auth() {
    let s = setup();
    s.e.set_auths(&[]);
    s.guard.install(&s.params(), &s.buy_rule(), &s.account);
}

#[test]
fn stats_start_at_zero() {
    let s = setup();
    let stats = s.guard.stats(&s.account);
    assert_eq!(
        (stats.buys, stats.usdc_in, stats.last_buy_ledger),
        (0, 0, 0)
    );
}

// ------------------ enforce ------------------

use proptest::prelude::*;
use soroban_sdk::{
    auth::{Context, ContractContext, ContractExecutable, CreateContractHostFnContext},
    testutils::Events as _,
    BytesN, Event as _, IntoVal, Symbol, Val,
};

use crate::{min_out_floor, Buy, GuardError};

/// 10 USDC.
const TEN: i128 = 10 * MIN_BUY;

impl Setup {
    fn call(&self, contract: &Address, fn_name: &str, args: Vec<Val>) -> Context {
        Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(&self.e, fn_name),
            args,
        })
    }

    fn swap_ctx(
        &self,
        user: &Address,
        in_idx: u32,
        out_idx: u32,
        in_amount: u128,
        out_min: u128,
    ) -> Context {
        let e = &self.e;
        self.call(
            &self.pool,
            "swap",
            vec![
                e,
                user.into_val(e),
                in_idx.into_val(e),
                out_idx.into_val(e),
                in_amount.into_val(e),
                out_min.into_val(e),
            ],
        )
    }

    /// A swap of `amount` USDC with `out_min` exactly at the floor.
    fn good_swap(&self, amount: i128) -> Context {
        let floor = min_out_floor(&self.e, amount, MAX_PRICE);
        self.swap_ctx(
            &self.account,
            USDC_IDX,
            USTRY_IDX,
            amount as u128,
            floor as u128,
        )
    }

    fn pay_ctx(&self, from: &Address, to: &Address, amount: i128) -> Context {
        let e = &self.e;
        self.call(
            &self.usdc,
            "transfer",
            vec![e, from.into_val(e), to.into_val(e), amount.into_val(e)],
        )
    }

    fn good_pay(&self, amount: i128) -> Context {
        self.pay_ctx(&self.account, &self.pool, amount)
    }

    fn signers(&self) -> Vec<Signer> {
        vec![&self.e, self.agent()]
    }

    fn enforce_buy(&self, ctx: &Context) {
        self.guard
            .enforce(ctx, &self.signers(), &self.buy_rule(), &self.account);
    }

    fn enforce_pay(&self, ctx: &Context) {
        self.guard
            .enforce(ctx, &self.signers(), &self.pay_rule(), &self.account);
    }

    fn buy(&self, amount: i128) {
        self.enforce_buy(&self.good_swap(amount));
        self.enforce_pay(&self.good_pay(amount));
    }

    fn advance(&self, ledgers: u32) {
        let now = self.e.ledger().sequence();
        self.e.ledger().set_sequence_number(now + ledgers);
    }
}

#[test]
fn agent_swap_then_pay_records_buy() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.good_swap(TEN));
    s.enforce_pay(&s.good_pay(TEN));

    let floor = min_out_floor(&s.e, TEN, MAX_PRICE);
    let events = s.e.events().all();
    assert_eq!(events.events().len(), 1);
    assert_eq!(
        events.events().first().expect("one event"),
        &Buy {
            account: s.account.clone(),
            usdc_in: TEN,
            out_min: floor
        }
        .to_xdr(&s.e, &s.guard.address),
    );
    let stats = s.guard.stats(&s.account);
    assert_eq!(
        (stats.buys, stats.usdc_in, stats.last_buy_ledger),
        (1, TEN, 1_000)
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5203)")]
fn agent_swap_wrong_direction_fails() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.swap_ctx(&s.account, USTRY_IDX, USDC_IDX, TEN as u128, 1));
}

#[test]
#[should_panic(expected = "Error(Contract, #5203)")]
fn agent_swap_same_index_fails() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.swap_ctx(&s.account, USDC_IDX, USDC_IDX, TEN as u128, u128::MAX >> 1));
}

#[test]
#[should_panic(expected = "Error(Contract, #5202)")]
fn agent_swap_other_user_fails() {
    let s = setup();
    s.install_both();
    let other = Address::generate(&s.e);
    s.enforce_buy(&s.swap_ctx(
        &other,
        USDC_IDX,
        USTRY_IDX,
        TEN as u128,
        10 * MIN_BUY as u128,
    ));
}

#[test]
#[should_panic(expected = "Error(Contract, #5205)")]
fn agent_min_out_below_floor_fails() {
    let s = setup();
    s.install_both();
    let floor = min_out_floor(&s.e, TEN, MAX_PRICE);
    s.enforce_buy(&s.swap_ctx(
        &s.account,
        USDC_IDX,
        USTRY_IDX,
        TEN as u128,
        (floor - 1) as u128,
    ));
}

#[test]
#[should_panic(expected = "Error(Contract, #5204)")]
fn agent_dust_buy_fails() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.good_swap(MIN_BUY - 1));
}

#[test]
#[should_panic(expected = "Error(Contract, #5204)")]
fn agent_buy_above_per_buy_max_fails() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.good_swap(PER_BUY_MAX + 1));
}

#[test]
fn agent_buy_at_bounds_ok() {
    let s = setup();
    s.install_both();
    s.buy(MIN_BUY);
    s.advance(1);
    s.buy(PER_BUY_MAX);
    assert_eq!(s.guard.stats(&s.account).usdc_in, MIN_BUY + PER_BUY_MAX);
}

#[test]
#[should_panic(expected = "Error(Contract, #5209)")]
fn agent_u128_overflow_args_fail() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.swap_ctx(&s.account, USDC_IDX, USTRY_IDX, u128::MAX, u128::MAX));
}

#[test]
#[should_panic(expected = "Error(Contract, #5200)")]
fn agent_other_pool_function_fails() {
    let s = setup();
    s.install_both();
    let e = &s.e;
    s.enforce_buy(&s.call(&s.pool, "withdraw", vec![e, s.account.into_val(e)]));
}

#[test]
#[should_panic(expected = "Error(Contract, #5200)")]
fn agent_swap_on_other_contract_fails() {
    let s = setup();
    s.install_both();
    let e = &s.e;
    let other = Address::generate(e);
    let args = vec![
        e,
        s.account.into_val(e),
        USDC_IDX.into_val(e),
        USTRY_IDX.into_val(e),
        (TEN as u128).into_val(e),
        1u128.into_val(e),
    ];
    s.enforce_buy(&s.call(&other, "swap", args));
}

#[test]
#[should_panic(expected = "Error(Contract, #5201)")]
fn agent_swap_wrong_arg_count_fails() {
    let s = setup();
    s.install_both();
    let e = &s.e;
    s.enforce_buy(&s.call(
        &s.pool,
        "swap",
        vec![e, s.account.into_val(e), USDC_IDX.into_val(e)],
    ));
}

#[test]
#[should_panic(expected = "Error(Contract, #5201)")]
fn agent_swap_wrong_arg_type_fails() {
    let s = setup();
    s.install_both();
    let e = &s.e;
    let args = vec![
        e,
        s.account.into_val(e),
        USDC_IDX.into_val(e),
        USTRY_IDX.into_val(e),
        TEN.into_val(e),
        1u128.into_val(e),
    ];
    s.enforce_buy(&s.call(&s.pool, "swap", args));
}

#[test]
#[should_panic(expected = "Error(Contract, #5200)")]
fn agent_cannot_approve() {
    let s = setup();
    s.install_both();
    let e = &s.e;
    let args = vec![
        e,
        s.account.into_val(e),
        s.pool.into_val(e),
        TEN.into_val(e),
        2_000u32.into_val(e),
    ];
    s.enforce_pay(&s.call(&s.usdc, "approve", args));
}

#[test]
#[should_panic(expected = "Error(Contract, #5200)")]
fn agent_create_contract_context_fails() {
    let s = setup();
    s.install_both();
    let ctx = Context::CreateContractHostFn(CreateContractHostFnContext {
        executable: ContractExecutable::Wasm(BytesN::from_array(&s.e, &[1; 32])),
        salt: BytesN::from_array(&s.e, &[2; 32]),
    });
    s.enforce_buy(&ctx);
}

#[test]
#[should_panic(expected = "Error(Contract, #5207)")]
fn agent_transfer_without_swap_fails() {
    let s = setup();
    s.install_both();
    s.enforce_pay(&s.good_pay(TEN));
}

#[test]
#[should_panic(expected = "Error(Contract, #5207)")]
fn agent_transfer_with_stale_pending_fails() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.good_swap(TEN));
    s.advance(1);
    s.enforce_pay(&s.good_pay(TEN));
}

#[test]
#[should_panic(expected = "Error(Contract, #5207)")]
fn agent_phantom_second_transfer_fails() {
    let s = setup();
    s.install_both();
    s.buy(TEN);
    s.enforce_pay(&s.good_pay(TEN));
}

#[test]
#[should_panic(expected = "Error(Contract, #5207)")]
fn agent_transfer_amount_mismatch_fails() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.good_swap(TEN));
    s.enforce_pay(&s.good_pay(TEN + 1));
}

#[test]
fn agent_second_swap_before_the_payment_fails() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.good_swap(5 * MIN_BUY));
    let second = s.guard.try_enforce(
        &s.good_swap(7 * MIN_BUY),
        &s.signers(),
        &s.buy_rule(),
        &s.account,
    );
    assert_eq!(second.err(), Some(Ok(GuardError::SwapInLedger.into())));
    // The first swap stays pending: only its amount pays.
    let wrong = s.guard.try_enforce(
        &s.good_pay(7 * MIN_BUY),
        &s.signers(),
        &s.pay_rule(),
        &s.account,
    );
    assert_eq!(wrong.err(), Some(Ok(GuardError::UnpairedTransfer.into())));
    s.enforce_pay(&s.good_pay(5 * MIN_BUY));
    assert_eq!(s.guard.stats(&s.account).usdc_in, 5 * MIN_BUY);
}

#[test]
#[should_panic(expected = "Error(Contract, #5214)")]
fn agent_second_swap_after_the_payment_fails() {
    let s = setup();
    s.install_both();
    s.buy(5 * MIN_BUY);
    s.enforce_buy(&s.good_swap(5 * MIN_BUY));
}

#[test]
fn agent_swap_in_a_later_ledger_ok() {
    let s = setup();
    s.install_both();
    s.buy(5 * MIN_BUY);
    s.advance(1);
    s.buy(5 * MIN_BUY);
    // A swap left unpaid in an earlier ledger does not stand in the way.
    s.advance(1);
    s.enforce_buy(&s.good_swap(5 * MIN_BUY));
    s.advance(1);
    s.buy(5 * MIN_BUY);
    assert_eq!(s.guard.stats(&s.account).buys, 3);
}

/// The limit is per account, not per rule: a second buy rule does not add a
/// swap, and one account's buy does not hold back another's.
#[test]
fn one_swap_per_ledger_is_per_account() {
    let s = setup();
    s.install_both();
    let second_rule = s.rule(3, ContextRuleType::CallContract(s.pool.clone()));
    s.guard.install(&s.params(), &second_rule, &s.account);
    let other = Address::generate(&s.e);
    s.guard.install(&s.params(), &s.buy_rule(), &other);

    s.buy(TEN);
    let again = s
        .guard
        .try_enforce(&s.good_swap(TEN), &s.signers(), &second_rule, &s.account);
    assert_eq!(again.err(), Some(Ok(GuardError::SwapInLedger.into())));
    let floor = min_out_floor(&s.e, TEN, MAX_PRICE) as u128;
    let theirs = s.swap_ctx(&other, USDC_IDX, USTRY_IDX, TEN as u128, floor);
    s.guard
        .enforce(&theirs, &s.signers(), &s.buy_rule(), &other);
}

#[test]
#[should_panic(expected = "Error(Contract, #5202)")]
fn agent_transfer_to_stranger_fails() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.good_swap(TEN));
    let stranger = Address::generate(&s.e);
    s.enforce_pay(&s.pay_ctx(&s.account, &stranger, TEN));
}

#[test]
#[should_panic(expected = "Error(Contract, #5202)")]
fn agent_transfer_from_other_account_fails() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.good_swap(TEN));
    let other = Address::generate(&s.e);
    s.enforce_pay(&s.pay_ctx(&other, &s.pool, TEN));
}

#[test]
#[should_panic(expected = "Error(Contract, #5208)")]
fn guard_rejects_empty_signers() {
    let s = setup();
    s.install_both();
    s.guard.enforce(
        &s.good_swap(TEN),
        &Vec::new(&s.e),
        &s.buy_rule(),
        &s.account,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #5208)")]
fn guard_rejects_rule_without_signers() {
    let s = setup();
    s.install_both();
    let rule = s.rule_with_signers(
        1,
        ContextRuleType::CallContract(s.pool.clone()),
        Vec::new(&s.e),
    );
    s.guard
        .enforce(&s.good_swap(TEN), &s.signers(), &rule, &s.account);
}

#[test]
#[should_panic(expected = "Error(Contract, #5208)")]
fn guard_rejects_missing_one_of_two_signers() {
    let s = setup();
    s.install_both();
    let second = Signer::External(s.verifier.clone(), Bytes::from_array(&s.e, &[8u8; 32]));
    let rule = s.rule_with_signers(
        1,
        ContextRuleType::CallContract(s.pool.clone()),
        vec![&s.e, s.agent(), second],
    );
    s.guard
        .enforce(&s.good_swap(TEN), &s.signers(), &rule, &s.account);
}

#[test]
#[should_panic(expected = "Error(Contract, #5210)")]
fn enforce_on_uninstalled_rule_fails() {
    let s = setup();
    s.enforce_buy(&s.good_swap(TEN));
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn enforce_requires_account_auth() {
    let s = setup();
    s.install_both();
    s.e.set_auths(&[]);
    s.enforce_buy(&s.good_swap(TEN));
}

#[test]
fn regrant_sets_not_before() {
    let s = setup();
    s.install_both();
    s.buy(TEN);
    // Revoke: the vault removes both rules, which uninstalls the guard.
    s.guard.uninstall(&s.buy_rule(), &s.account);
    s.guard.uninstall(&s.pay_rule(), &s.account);
    // A new grant gets new rule ids.
    let buy = s.rule(3, ContextRuleType::CallContract(s.pool.clone()));
    let pay = s.rule(4, ContextRuleType::CallContract(s.usdc.clone()));
    s.guard.install(&s.params(), &buy, &s.account);
    s.guard.install(&s.params(), &pay, &s.account);
    assert_eq!(
        s.guard.rule(&s.account, &3).expect("installed").not_before,
        1_000 + PERIOD
    );

    s.advance(PERIOD - 1);
    let early = s
        .guard
        .try_enforce(&s.good_swap(TEN), &s.signers(), &buy, &s.account);
    assert_eq!(early.err(), Some(Ok(crate::GuardError::TooEarly.into())));
    s.advance(1);
    s.guard
        .enforce(&s.good_swap(TEN), &s.signers(), &buy, &s.account);
    s.guard
        .enforce(&s.good_pay(TEN), &s.signers(), &pay, &s.account);
}

#[test]
fn stats_survive_revoke_and_regrant() {
    let s = setup();
    s.install_both();
    s.buy(TEN);
    s.guard.uninstall(&s.buy_rule(), &s.account);
    s.guard.uninstall(&s.pay_rule(), &s.account);
    let stats = s.guard.stats(&s.account);
    assert_eq!((stats.buys, stats.usdc_in), (1, TEN));
}

#[test]
fn uninstall_drops_unpaired_swap() {
    let s = setup();
    s.install_both();
    s.enforce_buy(&s.good_swap(TEN));
    s.guard.uninstall(&s.buy_rule(), &s.account);
    let res = s
        .guard
        .try_enforce(&s.good_pay(TEN), &s.signers(), &s.pay_rule(), &s.account);
    assert_eq!(
        res.err(),
        Some(Ok(crate::GuardError::UnpairedTransfer.into()))
    );
}

#[test]
fn set_terms_keeps_not_before_and_stats() {
    let s = setup();
    s.install_both();
    s.buy(TEN);
    s.guard.uninstall(&s.buy_rule(), &s.account);
    let buy = s.rule(3, ContextRuleType::CallContract(s.pool.clone()));
    s.guard.install(&s.params(), &buy, &s.account);
    s.guard
        .set_terms(&s.account, &3, &(2 * MIN_BUY), &MAX_PRICE);
    assert_eq!(
        s.guard.rule(&s.account, &3).expect("installed").not_before,
        1_000 + PERIOD
    );
    assert_eq!(s.guard.stats(&s.account).buys, 1);
}

#[test]
fn guard_multi_tenant_isolation() {
    let s = setup();
    s.install_both();
    let other = Address::generate(&s.e);
    s.guard.install(&s.params(), &s.buy_rule(), &other);
    s.guard.install(&s.params(), &s.pay_rule(), &other);

    // A pending swap of one account does not pay for another.
    s.enforce_buy(&s.good_swap(TEN));
    let res = s.guard.try_enforce(
        &s.pay_ctx(&other, &s.pool, TEN),
        &s.signers(),
        &s.pay_rule(),
        &other,
    );
    assert_eq!(
        res.err(),
        Some(Ok(crate::GuardError::UnpairedTransfer.into()))
    );
    s.enforce_pay(&s.good_pay(TEN));

    // Same rule ids, separate terms and statistics.
    s.guard.set_terms(&other, &1, &(3 * MIN_BUY), &MAX_PRICE);
    assert_eq!(
        s.guard.rule(&s.account, &1).expect("installed").per_buy_max,
        PER_BUY_MAX
    );
    assert_eq!(s.guard.stats(&other).buys, 0);
    assert_eq!(s.guard.stats(&s.account).buys, 1);
}

#[test]
fn min_out_floor_examples() {
    let e = Env::default();
    // 10 USDC at 1.1 USDC/USTRY: 9.0909090909... USTRY, rounded up.
    assert_eq!(min_out_floor(&e, TEN, MAX_PRICE), 90_909_091);
    // Exact division is not rounded.
    assert_eq!(min_out_floor(&e, TEN, 10_000_000), TEN);
}

proptest! {
    /// The floor is the smallest `out_min` whose implied price does not
    /// exceed the ceiling.
    #[test]
    fn prop_min_out_floor_rounds_up(in_amount in MIN_BUY..=1_000_000 * MIN_BUY, max_price in 1i128..=100_000_000_000) {
        let e = Env::default();
        let floor = min_out_floor(&e, in_amount, max_price);
        let scaled = in_amount * crate::PRICE_SCALE;
        prop_assert!(floor * max_price >= scaled);
        prop_assert!((floor - 1) * max_price < scaled);
    }
}

// ------------------ the pool's interface ------------------

/// The spec of the pinned mainnet Aquarius USTRY/USDC pool, fetched
/// read-only from mainnet (shared with the TypeScript tests).
const POOL_SPEC: &str =
    include_str!("../../../../packages/core/test/fixtures/aquarius-ustry-usdc-pool.spec.json");

/// The fixture's `function_v0` entry for `name`, with all whitespace
/// removed (no name or doc in the spec contains a space).
fn pool_function(name: &str) -> std::string::String {
    let compact: std::string::String = POOL_SPEC.chars().filter(|c| !c.is_whitespace()).collect();
    let key = std::format!("{{\"function_v0\":{{\"doc\":\"\",\"name\":\"{name}\",");
    let start = compact.find(&key).expect("function in the pool spec");
    let len = compact[start..].find("]}}").expect("end of entry") + 3;
    compact[start..start + len].into()
}

/// The guard decodes `swap(user: Address, in_idx: u32, out_idx: u32,
/// in_amount: u128, out_min: u128)` and the vault reads `get_reserves() ->
/// Vec<u128>`; both must be exactly what the mainnet pool exports.
#[test]
fn pool_spec_matches_mainnet_fixture() {
    assert_eq!(
        pool_function("swap"),
        concat!(
            r#"{"function_v0":{"doc":"","name":"swap","inputs":["#,
            r#"{"doc":"","name":"user","type":"address"},"#,
            r#"{"doc":"","name":"in_idx","type":"u32"},"#,
            r#"{"doc":"","name":"out_idx","type":"u32"},"#,
            r#"{"doc":"","name":"in_amount","type":"u128"},"#,
            r#"{"doc":"","name":"out_min","type":"u128"}],"#,
            r#""outputs":["u128"]}}"#
        )
    );
    assert_eq!(
        pool_function("get_reserves"),
        r#"{"function_v0":{"doc":"","name":"get_reserves","inputs":[],"outputs":[{"vec":{"element_type":"u128"}}]}}"#
    );
    // A swap context typed from that spec passes the guard.
    let s = setup();
    s.install_both();
    s.buy(TEN);
    assert_eq!(s.guard.stats(&s.account).buys, 1);
}

// ------------------ property test: the swap shape ------------------

/// One argument of a random call, from a mix of right and wrong values.
#[derive(Clone, Debug)]
enum ArgPick {
    Account,
    OtherAddress,
    PoolAddress,
    U32(u32),
    U128(u128),
    I128(i128),
    Floor(i128),
}

fn arg_strategy() -> impl Strategy<Value = ArgPick> {
    prop_oneof![
        Just(ArgPick::Account),
        Just(ArgPick::OtherAddress),
        Just(ArgPick::PoolAddress),
        prop_oneof![Just(USDC_IDX), Just(USTRY_IDX), 0u32..4, Just(u32::MAX)]
            .prop_map(ArgPick::U32),
        prop_oneof![
            Just(0u128),
            Just(MIN_BUY as u128 - 1),
            Just(MIN_BUY as u128),
            Just(PER_BUY_MAX as u128),
            Just(PER_BUY_MAX as u128 + 1),
            Just(i128::MAX as u128),
            Just(i128::MAX as u128 + 1),
            Just(u128::MAX),
            0u128..=2 * PER_BUY_MAX as u128,
        ]
        .prop_map(ArgPick::U128),
        prop_oneof![Just(-1i128), Just(TEN), 0i128..=PER_BUY_MAX].prop_map(ArgPick::I128),
        // `out_min` near the floor of a buy of the given amount.
        (MIN_BUY..=PER_BUY_MAX).prop_map(ArgPick::Floor),
    ]
}

#[derive(Clone, Debug)]
struct Call {
    on_pool: bool,
    fn_name: &'static str,
    args: std::vec::Vec<ArgPick>,
    /// Added to `out_min` when the last argument is a floor.
    floor_delta: i8,
}

fn call_strategy() -> impl Strategy<Value = Call> {
    let exact = (
        MIN_BUY..=PER_BUY_MAX,
        prop_oneof![Just(USDC_IDX), Just(USTRY_IDX)],
        prop_oneof![Just(USTRY_IDX), Just(USDC_IDX)],
    )
        .prop_map(|(amount, i, o)| {
            std::vec![
                ArgPick::Account,
                ArgPick::U32(i),
                ArgPick::U32(o),
                ArgPick::U128(amount as u128),
                ArgPick::Floor(amount),
            ]
        });
    // The exact buy shape with one field replaced, so a guard that skips a
    // single check (account, an index, the amount bounds, a type) is seen.
    let one_wrong = (
        MIN_BUY..=PER_BUY_MAX,
        0usize..3,
        prop_oneof![
            Just(ArgPick::OtherAddress),
            Just(ArgPick::PoolAddress),
            Just(ArgPick::U32(USTRY_IDX)),
        ],
        prop_oneof![
            Just(MIN_BUY as u128 - 1),
            Just(PER_BUY_MAX as u128 + 1),
            Just(0u128),
            Just(i128::MAX as u128 + 1),
            Just(u128::MAX),
        ],
        prop_oneof![
            (0u32..4).prop_map(ArgPick::U32),
            Just(ArgPick::U32(u32::MAX)),
            Just(ArgPick::U128(0)),
            Just(ArgPick::I128(0)),
        ],
        prop::bool::ANY,
    )
        .prop_map(|(amount, which, account, bad_amount, bad_index, second)| {
            let mut args = std::vec![
                ArgPick::Account,
                ArgPick::U32(USDC_IDX),
                ArgPick::U32(USTRY_IDX),
                ArgPick::U128(amount as u128),
                ArgPick::Floor(amount),
            ];
            match which {
                0 => args[0] = account,
                1 => {
                    args[3] = ArgPick::U128(bad_amount);
                    // `out_min` at the floor of the wrong amount, so only the
                    // amount bounds can refuse it.
                    if let Ok(bad) = i128::try_from(bad_amount) {
                        args[4] = ArgPick::Floor(bad);
                    }
                }
                _ => {
                    let slot = if second { 2 } else { 1 };
                    // A `U128`/`I128` stands for the index the slot held.
                    let original = if second { USTRY_IDX } else { USDC_IDX };
                    args[slot] = match bad_index {
                        ArgPick::U128(_) => ArgPick::U128(original.into()),
                        ArgPick::I128(_) => ArgPick::I128(original.into()),
                        other => other,
                    };
                }
            }
            (args, true)
        });
    (
        prop::bool::weighted(0.9),
        prop_oneof![
            6 => Just("swap"),
            1 => Just("swap_strict_receive"),
            1 => Just("transfer"),
            1 => Just("withdraw"),
        ],
        prop_oneof![
            3 => exact.prop_map(|args| (args, false)),
            3 => one_wrong,
            1 => prop::collection::vec(arg_strategy(), 0..7).prop_map(|args| (args, false)),
            2 => prop::collection::vec(arg_strategy(), 5).prop_map(|args| (args, false)),
        ],
        -2i8..=2,
    )
        .prop_map(|(on_pool, fn_name, (args, floor_ok), floor_delta)| Call {
            on_pool,
            fn_name,
            args,
            // A one-field-wrong call keeps `out_min` at or above the floor,
            // so the replaced field is the only thing wrong with it.
            floor_delta: if floor_ok {
                floor_delta.abs()
            } else {
                floor_delta
            },
        })
}

impl Call {
    /// The `out_min` a `Floor` pick stands for: the floor of a buy of
    /// `amount`, moved by `floor_delta`.
    fn floor(&self, e: &Env, amount: i128) -> u128 {
        let floor = min_out_floor(e, amount, MAX_PRICE) + i128::from(self.floor_delta);
        floor.max(0) as u128
    }

    fn to_context(&self, s: &Setup) -> Context {
        let e = &s.e;
        let other = Address::generate(e);
        let args = Vec::from_iter(
            e,
            self.args.iter().map(|a| -> Val {
                match a {
                    ArgPick::Account => s.account.into_val(e),
                    ArgPick::OtherAddress => other.into_val(e),
                    ArgPick::PoolAddress => s.pool.into_val(e),
                    ArgPick::U32(v) => v.into_val(e),
                    ArgPick::U128(v) => v.into_val(e),
                    ArgPick::I128(v) => v.into_val(e),
                    ArgPick::Floor(amount) => self.floor(e, *amount).into_val(e),
                }
            }),
        );
        let contract = if self.on_pool { s.pool.clone() } else { other };
        s.call(&contract, self.fn_name, args)
    }

    /// Written independently of the guard: the one shape the buy rule
    /// allows, and the amount it then records as pending.
    fn allowed(&self, e: &Env) -> Option<i128> {
        if !self.on_pool || self.fn_name != "swap" || self.args.len() != 5 {
            return None;
        }
        let ArgPick::Account = self.args[0] else {
            return None;
        };
        let (ArgPick::U32(i), ArgPick::U32(o)) = (&self.args[1], &self.args[2]) else {
            return None;
        };
        if (*i, *o) != (USDC_IDX, USTRY_IDX) {
            return None;
        }
        let ArgPick::U128(amount) = self.args[3] else {
            return None;
        };
        if !(MIN_BUY as u128..=PER_BUY_MAX as u128).contains(&amount) {
            return None;
        }
        let amount = amount as i128;
        let out_min = match self.args[4] {
            ArgPick::U128(v) => v,
            ArgPick::Floor(a) => self.floor(e, a),
            _ => return None,
        };
        let floor = min_out_floor(e, amount, MAX_PRICE) as u128;
        (out_min >= floor && out_min <= i128::MAX as u128).then_some(amount)
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// I2/I3 for the buy rule: a context passes the guard exactly when it is
    /// `pool.swap(account, usdc_idx, ustry_idx, MIN_BUY <= in_amount <=
    /// per_buy_max, out_min >= floor)`, and then the pending amount is that
    /// `in_amount`.
    #[test]
    fn prop_only_exact_swap_shape_passes_guard(call in call_strategy()) {
        let s = setup_quiet();
        s.install_both();
        let ctx = call.to_context(&s);
        let passed = s
            .guard
            .try_enforce(&ctx, &s.signers(), &s.buy_rule(), &s.account)
            .is_ok();
        let allowed = call.allowed(&s.e);
        prop_assert_eq!(passed, allowed.is_some(), "{:?}", call);
        if let Some(amount) = allowed {
            // The swap is pending: exactly its amount pays, nothing else.
            let wrong = s.guard.try_enforce(
                &s.good_pay(amount + 1),
                &s.signers(),
                &s.pay_rule(),
                &s.account,
            );
            prop_assert!(wrong.is_err());
            s.enforce_pay(&s.good_pay(amount));
            prop_assert_eq!(s.guard.stats(&s.account).usdc_in, amount);
        }
    }
}
