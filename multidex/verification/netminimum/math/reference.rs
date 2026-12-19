//! Standalone design fixture. No exchange or ledger bindings.
use std::io::{self, BufRead, Write};

const CAP: u128 = 10u128.pow(28);
type Wide = (u64, u64, u64);

fn product(a: u128, b: u128) -> Option<Wide> {
    if a > CAP || b > CAP {
        return None;
    }
    let mask = u128::from(u64::MAX);
    let (a0, a1) = (a & mask, a >> 64);
    let (b0, b1) = (b & mask, b >> 64);
    let lo = a0 * b0;
    let mid = a0 * b1 + a1 * b0 + (lo >> 64);
    let hi = a1 * b1 + (mid >> 64);
    Some((u64::try_from(hi).ok()?, mid as u64, lo as u64))
}

// Inputs are native atoms. The caller has already checked the leg prices,
// partial-fill permission, deadline and quote funding of the entire plan.
fn floors([requested, sold, received, absolute, full]: [u128; 5]) -> Option<(Wide, Wide, bool)> {
    if absolute > CAP {
        return None;
    }
    let left = product(received, requested)?;
    let right = product(full, sold)?;
    let accepted = sold > 0
        && sold <= requested
        && received > 0
        && absolute > 0
        && full > 0
        && received >= absolute
        && left >= right;
    Some((left, right, accepted))
}

fn main() -> io::Result<()> {
    let mut out = io::BufWriter::new(io::stdout().lock());
    for row in io::stdin().lock().lines() {
        let line = row?;
        let mut fields = line.split_ascii_whitespace();
        let args = std::array::from_fn(|_| fields.next().unwrap().parse::<u128>().unwrap());
        assert!(fields.next().is_none());
        match floors(args) {
            Some(((a, b, c), (d, e, f), ok)) => writeln!(
                out,
                "{a:016x}{b:016x}{c:016x} {d:016x}{e:016x}{f:016x} {}",
                u8::from(ok)
            )?,
            None => writeln!(out, "range")?,
        }
    }
    out.flush()
}
