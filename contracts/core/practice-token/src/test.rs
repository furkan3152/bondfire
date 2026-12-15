extern crate std;

use soroban_sdk::{testutils::Address as _, Address, Env, String};

use crate::{PracticeToken, PracticeTokenClient};

const SUPPLY: i128 = 1_000_000 * 10_000_000;

fn setup() -> (Env, PracticeTokenClient<'static>, Address) {
    let e = Env::default();
    let deployer = Address::generate(&e);
    let id = e.register(
        PracticeToken,
        (
            String::from_str(&e, "Practice USTRY (testnet)"),
            String::from_str(&e, "pUSTRY"),
            SUPPLY,
            deployer.clone(),
        ),
    );
    (e.clone(), PracticeTokenClient::new(&e, &id), deployer)
}

#[test]
fn supply_is_minted_once_to_the_deployer() {
    let (_, token, deployer) = setup();
    assert_eq!(token.balance(&deployer), SUPPLY);
    assert_eq!(token.decimals(), 7);
    assert_eq!(token.symbol(), String::from_str(&token.env, "pUSTRY"));
}

#[test]
fn transfer_works_with_auth() {
    let (e, token, deployer) = setup();
    e.mock_all_auths();
    let pool = Address::generate(&e);
    token.transfer(&deployer, &pool, &(10 * 10_000_000));
    assert_eq!(token.balance(&pool), 10 * 10_000_000);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn transfer_needs_the_holder() {
    let (e, token, deployer) = setup();
    let pool = Address::generate(&e);
    token.transfer(&deployer, &pool, &1);
}

#[test]
#[should_panic(expected = "Error(Contract, #5500)")]
fn constructor_rejects_zero_supply() {
    let e = Env::default();
    let deployer = Address::generate(&e);
    e.register(
        PracticeToken,
        (
            String::from_str(&e, "x"),
            String::from_str(&e, "x"),
            0i128,
            deployer,
        ),
    );
}
