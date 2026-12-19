//! Version-one durable local ICRC exchange image. All quantities are native atoms.
use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;

pub(crate) const ASSETS: usize = 5;
pub(crate) const SEATS: usize = 16;
// Historical profiles are append-only. Every private action records its
// profile so replay does not silently select a later deployment's prices.
pub(crate) const PROFILE: u8 = 1;
pub(crate) const FEE_V1: [u128; ASSETS] = [1000, 10, 2_000_000_000_000, 10_000, 5_000];
pub(crate) const FEE: [u128; ASSETS] = FEE_V1;
pub(crate) const DECIMALS: [u8; ASSETS] = [6, 8, 18, 8, 9];
pub(crate) const SYMBOL: [&str; ASSETS] = ["ckUSDC", "ckBTC", "ckETH", "ICP", "ckSOL"];
pub(crate) const PRICE: u128 = 100_000_000;
pub(crate) const MOVES: usize = 128;
pub(crate) const ORDINARY_MOVES: usize = MOVES - SEATS * ASSETS;
pub(crate) const MAX_PENDING: usize = 8;
pub(crate) const PAYOUT_LANES: usize = 2;
pub(crate) const SECOND: u64 = 1_000_000_000;
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
#[cfg_attr(test, derive(PartialEq))]
pub(crate) struct User {
    pub who: Principal,
    pub free: [u128; ASSETS],
    pub held: [u128; ASSETS],
    pub locked: [u128; ASSETS],
}
impl Default for User {
    fn default() -> Self {
        Self {
            who: Principal::anonymous(),
            free: [0; ASSETS],
            held: [0; ASSETS],
            locked: [0; ASSETS],
        }
    }
}
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
#[cfg_attr(test, derive(PartialEq))]
pub(crate) struct Transfer {
    pub owner: u8,
    pub asset: u8,
    pub kind: u8,
    pub codec: u8,
    pub key: u64,
    pub amount: u128,
    pub fee: u128,
    pub created: u64,
    pub expires: u64,
    pub destination: Principal,
    pub block: u64,
    pub status: u8,
    pub attempts: u8,
    pub last_send: u64,
}
impl Default for Transfer {
    fn default() -> Self {
        Self {
            owner: 0,
            asset: 0,
            kind: 0,
            codec: 0,
            key: 0,
            amount: 0,
            fee: 0,
            created: 0,
            expires: 0,
            destination: Principal::anonymous(),
            block: 0,
            status: 0,
            attempts: 0,
            last_send: 0,
        }
    }
}
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
#[cfg_attr(test, derive(PartialEq))]
pub(crate) struct Data {
    pub ledger: [Principal; ASSETS],
    pub mint: [Principal; ASSETS],
    pub users: [User; SEATS],
    pub count: u8,
    pub books: crate::spot::Books,
    pub transfers: [Transfer; MOVES],
    pub moves: u16,
    pub paused: bool,
    pub vault: [u128; ASSETS],
    pub treasury: [u128; ASSETS],
    pub revision: u64,
}
impl Default for Data {
    fn default() -> Self {
        Self {
            ledger: [Principal::anonymous(); ASSETS],
            mint: [Principal::anonymous(); ASSETS],
            users: [User::default(); SEATS],
            count: 0,
            books: Default::default(),
            transfers: [Transfer::default(); MOVES],
            moves: 0,
            paused: false,
            vault: [0; ASSETS],
            treasury: [0; ASSETS],
            revision: 0,
        }
    }
}
impl Data {
    /// Keep writes within the live rows of these non-recycling tables.
    /// Prepare still evaluates against a private copy of the complete image.
    pub(crate) fn install(&mut self, next: Box<Self>) {
        self.ledger = next.ledger;
        self.mint = next.mint;
        self.count = next.count;
        let users = self.count as usize;
        self.users[..users].copy_from_slice(&next.users[..users]);
        self.books.install(&next.books);
        self.moves = next.moves;
        let moves = self.moves as usize;
        self.transfers[..moves].copy_from_slice(&next.transfers[..moves]);
        self.paused = next.paused;
        self.vault = next.vault;
        self.treasury = next.treasury;
        self.revision = next.revision;
    }

    pub fn seat(&self, who: Principal) -> Option<u8> {
        self.users[..self.count as usize]
            .iter()
            .position(|u| u.who == who)
            .map(|i| i as u8 + 1)
    }
    pub fn user(&self, id: u8) -> &User {
        &self.users[id as usize - 1]
    }
    pub fn user_mut(&mut self, id: u8) -> &mut User {
        &mut self.users[id as usize - 1]
    }
    pub fn transfer(&self, who: Principal, key: u64) -> Option<usize> {
        let id = self.seat(who)?;
        self.transfers[..self.moves as usize]
            .iter()
            .position(|t| t.owner == id && t.key == key)
    }
    pub fn consumed(&self, asset: u8, block: u64) -> bool {
        self.transfers[..self.moves as usize]
            .iter()
            .any(|t| t.asset == asset && t.status == 4 && t.block == block)
    }
    pub fn configured(&self, asset: u8) -> bool {
        (asset as usize) < ASSETS && self.ledger[asset as usize] != Principal::anonymous()
    }
}
