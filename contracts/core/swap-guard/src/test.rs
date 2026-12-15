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
    let e = Env::default();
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
