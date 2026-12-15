//! # Practice token (testnet only)
//!
//! A SEP-41 token that stands in for Etherfuse USTRY on testnet, where no
//! verifiable USTRY issuer or Aquarius USTRY pool exists. It is always
//! labelled `pUSTRY` and never deployed to mainnet.
//!
//! The whole supply is minted once, in the constructor, to the deployer, who
//! seeds the testnet pool with part of it and keeps the rest as the
//! rebalancing reserve. There is no mint function and no faucet, so the
//! pool's real testnet USDC cannot be drained with free tokens.
//!
//! Built on OpenZeppelin `stellar-tokens` 0.8.0 (`FungibleToken` with the
//! `Base` contract type).
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contractmeta, panic_with_error, Address, Env,
    MuxedAddress, String,
};
use stellar_tokens::fungible::{Base, FungibleToken};

contractmeta!(key = "name", val = "bondfire-practice-token");
contractmeta!(key = "binver", val = "0.1.0");

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PracticeTokenError {
    /// The initial supply is not positive.
    InvalidSupply = 5500,
}

/// Decimals, as Stellar assets (and USTRY) use.
pub const DECIMALS: u32 = 7;

#[contract]
pub struct PracticeToken;

#[contractimpl]
impl PracticeToken {
    /// Sets the metadata and mints `initial_supply` to `to`, once.
    ///
    /// # Errors
    ///
    /// * [`PracticeTokenError::InvalidSupply`] - `initial_supply` is not
    ///   positive.
    pub fn __constructor(e: Env, name: String, symbol: String, initial_supply: i128, to: Address) {
        if initial_supply <= 0 {
            panic_with_error!(&e, PracticeTokenError::InvalidSupply);
        }
        Base::set_metadata(&e, DECIMALS, name, symbol);
        Base::mint(&e, &to, initial_supply);
    }
}

#[contractimpl(contracttrait)]
impl FungibleToken for PracticeToken {
    type ContractType = Base;
}

#[cfg(test)]
mod test;
