//! Reconciliation through replicated calls to a configured ledger. A caller
//! supplies an index only. At most one archive hop may come from that ledger.
use crate::ledger::{Payment, request, verify_minter};
use candid::{CandidType, Int, Nat, Reserved, types::reference::Func};
use cdk_rsx::Principal;
use serde::Deserialize;
use sha2::{Digest, Sha224};

pub(crate) mod exclusion;

const NO_PROOF: &str = "ledger history did not prove this payment";
const MISMATCH: &str = "ledger transaction does not match this payment";

pub async fn verify(
    p: &Payment,
    block: u64,
    icp: Principal,
    token: Principal,
) -> Result<(), String> {
    if icp == token || ![0, 32].contains(&p.from.len()) || ![0, 32].contains(&p.sub.len()) {
        return Err(NO_PROOF.into());
    }
    let net = p.net()?;
    if p.is_mint() {
        // A mint block carries no source. Check the installed authority
        // through a replicated ledger call before trusting that receipt.
        if p.ledger != token || !crate::reward_parameters().enabled() {
            return Err(NO_PROOF.into());
        }
        verify_minter(token, Some(p.sender))
            .await
            .map_err(|_| NO_PROOF)?;
    }
    let matched = if p.ledger == icp {
        let receipt = icp_block(icp, block).await.map_err(|_| NO_PROOF)?;
        receipt.matches(p, net)
    } else if p.ledger == token {
        let receipt = token_block(token, block).await.map_err(|_| NO_PROOF)?;
        receipt.matches(p, net)
    } else {
        return Err(NO_PROOF.into());
    };
    matched.then_some(()).ok_or_else(|| MISMATCH.into())
}

fn archive(ledger: Principal, callback: &Func, method: &'static str) -> Result<Principal, String> {
    let target = callback.principal;
    if callback.method != method || target == ledger || !crate::valid_id(target) {
        return Err(NO_PROOF.into());
    }
    Ok(target)
}

#[derive(CandidType, Deserialize, Eq, PartialEq)]
struct Range<N> {
    start: N,
    length: N,
}

// ICP query_blocks. An archive replies with a plain range whose first position
// is the requested start. Neither the archive nor start is a client argument.
#[derive(CandidType, Deserialize)]
struct Tokens {
    e8s: u64,
}

#[derive(CandidType, Deserialize)]
struct Timestamp {
    timestamp_nanos: u64,
}

#[derive(CandidType, Deserialize)]
enum Operation {
    Mint(Reserved),
    Burn(Reserved),
    Approve(Reserved),
    Transfer {
        from: Vec<u8>,
        to: Vec<u8>,
        amount: Tokens,
        fee: Tokens,
        spender: Option<Vec<u8>>,
    },
}

#[derive(CandidType, Deserialize)]
struct Transaction {
    memo: u64,
    icrc1_memo: Option<Vec<u8>>,
    created_at_time: Timestamp,
    operation: Option<Operation>,
}

#[derive(CandidType, Deserialize)]
struct IcpBlock {
    timestamp: Timestamp,
    transaction: Transaction,
}

fn address(owner: Principal, sub: &[u8]) -> [u8; 32] {
    let hash = Sha224::new()
        .chain_update(b"\x0Aaccount-id")
        .chain_update(owner.as_slice())
        .chain_update(if sub.is_empty() { &[0; 32] } else { sub })
        .finalize();
    let mut address = [0; 32];
    address[..4].copy_from_slice(&crc32fast::hash(&hash).to_be_bytes());
    address[4..].copy_from_slice(&hash);
    address
}

impl IcpBlock {
    fn matches(&self, p: &Payment, net: u64) -> bool {
        let tx = &self.transaction;
        let Some(Operation::Transfer {
            from,
            to,
            amount,
            fee,
            spender: None,
        }) = &tx.operation
        else {
            return false;
        };
        tx.memo == 0
            && tx.icrc1_memo.as_ref() == Some(&p.memo)
            && tx.created_at_time.timestamp_nanos == p.created_at_time
            && amount.e8s == net
            && fee.e8s == p.fee
            && from.as_slice() == address(p.sender, &p.from)
            && to.as_slice() == address(p.to, &p.sub)
    }
}

#[derive(CandidType, Deserialize)]
struct IcpRange {
    blocks: Vec<IcpBlock>,
}

type IcpResult = Result<IcpRange, Reserved>;
candid::define_function!(IcpCallback : (Range<u64>) -> (IcpResult) query);

#[derive(CandidType, Deserialize)]
struct IcpArchive {
    start: u64,
    length: u64,
    callback: IcpCallback,
}

#[derive(CandidType, Deserialize)]
struct IcpPage {
    chain_length: u64,
    first_block_index: u64,
    blocks: Vec<IcpBlock>,
    archived_blocks: Vec<IcpArchive>,
}

async fn icp_block(ledger: Principal, index: u64) -> Result<IcpBlock, String> {
    let args = candid::encode_one(Range {
        start: index,
        length: 1u64,
    })
    .map_err(|_| NO_PROOF)?;
    let page: IcpPage = request(ledger, "query_blocks", args.clone()).await?;
    if index >= page.chain_length {
        return Err(NO_PROOF.into());
    }
    let blocks = match page.archived_blocks.as_slice() {
        [] if page.first_block_index == index => page.blocks,
        [route] if page.blocks.is_empty() && route.start == index && route.length == 1 => {
            let target = archive(ledger, &route.callback.0, "get_blocks")?;
            let reply: IcpResult = request(target, "get_blocks", args).await?;
            reply.map_err(|_| NO_PROOF)?.blocks
        }
        _ => return Err(NO_PROOF.into()),
    };
    let [block] = blocks.try_into().map_err(|_| NO_PROOF)?;
    Ok(block)
}

// CIV icrc3_get_blocks. Keep maps as pairs through decoding so duplicate keys
// cannot silently overwrite one another during receipt verification.
#[derive(CandidType, Deserialize, Eq, PartialEq)]
enum Value {
    Blob(Vec<u8>),
    Text(String),
    Nat(Nat),
    Int(Int),
    Array(Vec<Value>),
    Map(Vec<(String, Value)>),
}

impl Value {
    fn account(owner: Principal, sub: &[u8]) -> Self {
        let mut parts = vec![Self::Blob(owner.as_slice().to_vec())];
        if !sub.is_empty() {
            parts.push(Self::Blob(sub.to_vec()));
        }
        Self::Array(parts)
    }

    fn matches(&self, p: &Payment, net: u64) -> bool {
        let Self::Map(block) = self else { return false };
        // A top-level fee denotes an implicit transfer fee. A block type
        // can denote a different operation, including an ICRC-122 mint.
        if block
            .iter()
            .any(|(key, _)| matches!(key.as_str(), "fee" | "btype"))
        {
            return false;
        }
        let mut transactions = block.iter().filter(|(k, _)| k == "tx");
        let Some((_, Self::Map(tx))) = transactions.next() else {
            return false;
        };
        if transactions.next().is_some() {
            return false;
        }
        // The ledger emits five fields for a mint and seven for an
        // explicit-fee transfer. Reject duplicates, spenders and extras.
        let op = if p.is_mint() { "mint" } else { "xfer" };
        let mut expected = vec![
            ("op", Self::Text(op.into())),
            ("to", Self::account(p.to, &p.sub)),
            ("amt", Self::Nat(net.into())),
            ("memo", Self::Blob(p.memo.clone())),
            ("ts", Self::Nat(p.created_at_time.into())),
        ];
        if !p.is_mint() {
            expected.push(("from", Self::account(p.sender, &p.from)));
            expected.push(("fee", Self::Nat(p.fee.into())));
        }
        tx.len() == expected.len()
            && expected
                .iter()
                .all(|(key, value)| tx.iter().any(|(k, v)| k == key && v == value))
    }
}

#[derive(CandidType, Deserialize)]
struct Indexed {
    id: Nat,
    block: Value,
}

candid::define_function!(TokenCallback : (Vec<Range<Nat>>) -> (TokenPage) query);

#[derive(CandidType, Deserialize)]
struct TokenArchive {
    args: Vec<Range<Nat>>,
    callback: TokenCallback,
}

#[derive(CandidType, Deserialize)]
struct TokenPage {
    log_length: Nat,
    blocks: Vec<Indexed>,
    archived_blocks: Vec<TokenArchive>,
}

async fn token_block(ledger: Principal, index: u64) -> Result<Value, String> {
    const METHOD: &str = "icrc3_get_blocks";
    let range = vec![Range {
        start: Nat::from(index),
        length: Nat::from(1u64),
    }];
    let args = candid::encode_one(&range).map_err(|_| NO_PROOF)?;
    let page: TokenPage = request(ledger, METHOD, args.clone()).await?;
    if page.log_length <= index {
        return Err(NO_PROOF.into());
    }
    let blocks = match page.archived_blocks.as_slice() {
        [] => page.blocks,
        [route] if page.blocks.is_empty() && route.args == range => {
            let target = archive(ledger, &route.callback.0, METHOD)?;
            let receipt: TokenPage = request(target, METHOD, args).await?;
            // The archive reports its own local length. Its ID is global.
            if !receipt.archived_blocks.is_empty() {
                return Err(NO_PROOF.into());
            }
            receipt.blocks
        }
        _ => return Err(NO_PROOF.into()),
    };
    let [item]: [Indexed; 1] = blocks.try_into().map_err(|_| NO_PROOF)?;
    if item.id != index {
        return Err(NO_PROOF.into());
    }
    Ok(item.block)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ledger::sample;

    fn icp_transfer(p: &Payment) -> IcpBlock {
        IcpBlock {
            timestamp: Timestamp {
                timestamp_nanos: p.created_at_time,
            },
            transaction: Transaction {
                memo: 0,
                icrc1_memo: Some(p.memo.clone()),
                created_at_time: Timestamp {
                    timestamp_nanos: p.created_at_time,
                },
                operation: Some(Operation::Transfer {
                    from: address(p.sender, &p.from).to_vec(),
                    to: address(p.to, &p.sub).to_vec(),
                    amount: Tokens {
                        e8s: p.net().unwrap(),
                    },
                    fee: Tokens { e8s: p.fee },
                    spender: None,
                }),
            },
        }
    }

    fn civ_transfer(p: &Payment) -> Value {
        use Value::*;
        Map(vec![(
            "tx".into(),
            Map(vec![
                ("op".into(), Text("xfer".into())),
                ("amt".into(), Nat(p.net().unwrap().into())),
                (
                    "from".into(),
                    Array(vec![
                        Blob(p.sender.as_slice().to_vec()),
                        Blob(p.from.clone()),
                    ]),
                ),
                ("to".into(), Array(vec![Blob(p.to.as_slice().to_vec())])),
                ("memo".into(), Blob(p.memo.clone())),
                ("ts".into(), Nat(p.created_at_time.into())),
                ("fee".into(), Nat(p.fee.into())),
            ]),
        )])
    }

    #[test]
    fn both_ledgers_bind_every_transfer_term() {
        let p = sample();
        let icp = icp_transfer(&p);
        let token = civ_transfer(&p);
        assert!(icp.matches(&p, p.net().unwrap()));
        assert!(token.matches(&p, p.net().unwrap()));
        let changes: [fn(&mut Payment); 8] = [
            |r| r.sender = r.to,
            |r| r.from[0] ^= 1,
            |r| r.to = r.sender,
            |r| r.sub = vec![3; 32],
            |r| r.gross += 1,
            |r| {
                r.fee += 1;
                r.gross += 1;
            },
            |r| r.memo[0] ^= 1,
            |r| r.created_at_time += 1,
        ];
        for change in changes {
            let mut other = p.clone();
            change(&mut other);
            let net = other.net().unwrap();
            assert!(!icp.matches(&other, net));
            assert!(!token.matches(&other, net));
        }
    }

    #[test]
    fn icp_rejects_spender_or_legacy_memo() {
        let p = sample();
        let net = p.net().unwrap();
        let mut block = icp_transfer(&p);
        block.transaction.memo = 1;
        assert!(!block.matches(&p, net));
        block.transaction.memo = 0;
        let Some(Operation::Transfer { spender, .. }) = &mut block.transaction.operation else {
            unreachable!()
        };
        *spender = Some(address(p.sender, &p.from).to_vec());
        assert!(!block.matches(&p, net));
        // Independent legacy address vector from the ICP JS principal SDK.
        assert_eq!(
            address(p.to, &[]),
            [
                0x7f, 0xcc, 0x8c, 0x0b, 0x94, 0x50, 0xff, 0x56, 0x13, 0xcd, 0x58, 0x9a, 0xcc, 0x4e,
                0x9c, 0x61, 0x02, 0xe5, 0x7d, 0x20, 0x63, 0x82, 0xd7, 0xd3, 0x4a, 0x7e, 0x20, 0x88,
                0x07, 0x16, 0x7f, 0x91,
            ]
        );
    }

    #[test]
    fn civ_rejects_ambiguous_evidence_or_an_allowance_spender() {
        let p = sample();
        let net = p.net().unwrap();
        for field in ["spender", "amt", "memo"] {
            let mut block = civ_transfer(&p);
            let Value::Map(map) = &mut block else {
                unreachable!()
            };
            let Value::Map(tx) = &mut map[0].1 else {
                unreachable!()
            };
            tx.push((field.into(), Value::account(p.sender, &p.from)));
            assert!(!block.matches(&p, net));
        }
        let mut block = civ_transfer(&p);
        let Value::Map(map) = &mut block else {
            unreachable!()
        };
        map.push(("tx".into(), Value::Map(vec![])));
        assert!(!block.matches(&p, net));
    }

    #[test]
    fn maturity_requires_a_mint_with_the_exact_recipient_and_request() {
        use Value::*;
        let mut p = sample();
        p.from = crate::ledger::mint();
        p.fee = 0;
        p.sub = vec![3; 32];
        let receipt = || {
            Map(vec![(
                "tx".into(),
                Map(vec![
                    ("op".into(), Text("mint".into())),
                    ("amt".into(), Nat(p.gross.into())),
                    (
                        "to".into(),
                        Array(vec![Blob(p.to.as_slice().to_vec()), Blob(p.sub.clone())]),
                    ),
                    ("memo".into(), Blob(p.memo.clone())),
                    ("ts".into(), Nat(p.created_at_time.into())),
                ]),
            )])
        };
        let block = receipt();
        assert_eq!(p.net(), Ok(p.gross));
        assert!(block.matches(&p, p.gross));
        let changes: [fn(&mut Payment); 5] = [
            |r| r.to = r.sender,
            |r| r.sub[0] ^= 1,
            |r| r.gross += 1,
            |r| r.memo[0] ^= 1,
            |r| r.created_at_time += 1,
        ];
        for change in changes {
            let mut other = p.clone();
            change(&mut other);
            assert!(!block.matches(&other, other.net().unwrap()));
        }
        let mut regular = sample();
        regular.sub = p.sub.clone();
        regular.gross = p.gross + regular.fee;
        assert!(!block.matches(&regular, regular.net().unwrap()));
        for name in ["fee", "spender", "from", "amt", "memo", "op"] {
            let mut malformed = receipt();
            let Map(fields) = &mut malformed else {
                unreachable!()
            };
            let Map(tx) = &mut fields[0].1 else {
                unreachable!()
            };
            tx.push((name.into(), Nat(0u64.into())));
            assert!(!malformed.matches(&p, p.gross));
        }
        for name in ["fee", "btype", "tx"] {
            let mut malformed = receipt();
            let Map(fields) = &mut malformed else {
                unreachable!()
            };
            fields.push((name.into(), Text("122mint".into())));
            assert!(!malformed.matches(&p, p.gross));
        }
        let mut transfer = receipt();
        let Map(fields) = &mut transfer else {
            unreachable!()
        };
        let Map(tx) = &mut fields[0].1 else {
            unreachable!()
        };
        tx[0].1 = Text("xfer".into());
        assert!(!transfer.matches(&p, p.gross));
    }

    #[test]
    fn archive_route_is_a_distinct_target_with_the_pinned_method() {
        let p = sample();
        let route = |principal, method: &str| {
            archive(
                p.ledger,
                &Func {
                    principal,
                    method: method.into(),
                },
                "get_blocks",
            )
        };
        assert_eq!(route(p.to, "get_blocks"), Ok(p.to));
        assert!(route(p.to, "query_blocks").is_err());
        assert!(route(p.ledger, "get_blocks").is_err());
        assert!(route(Principal::anonymous(), "get_blocks").is_err());
        assert!(route(Principal::management_canister(), "get_blocks").is_err());
    }
}
