// math.rs is copied, unmodified, from the exchange at run time.
#[allow(dead_code)]
mod math;

use std::io::{self, BufRead};

fn main() {
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let mut fields = line.split_ascii_whitespace();
        match fields.next().unwrap() {
            "P" => {
                let prices: [u128; 8] =
                    std::array::from_fn(|_| fields.next().unwrap().parse().unwrap());
                let x = math::aggregate(&prices);
                let gate = math::gate(&prices);
                assert_eq!(
                    (gate.price, gate.survivors, gate.quality, gate.survivor_mask),
                    (x.price, x.survivors, x.quality, x.survivor_mask)
                );
                println!(
                    "{} {} {} {} {} {} {} {}",
                    x.price,
                    x.survivors,
                    x.dispersion_bps,
                    u8::from(x.quality),
                    x.usd_count,
                    x.usdt_count,
                    x.gap_bps,
                    x.survivor_mask
                );
            }
            "A" => {
                let rate = fields.next().unwrap().parse().unwrap();
                let decimals = fields.next().unwrap().parse().unwrap();
                let rate = math::anchor_e8(rate, decimals);
                assert_ne!(rate, Some(0));
                println!("{}", rate.unwrap_or_default());
            }
            "B" => {
                // Model-only, used to check threshold rounding independently of the actor.
                let quote: u128 = fields.next().unwrap().parse().unwrap();
                let base: u128 = fields.next().unwrap().parse().unwrap();
                let bps: u128 = fields.next().unwrap().parse().unwrap();
                let scaled = quote.abs_diff(base).checked_mul(10_000).unwrap();
                let inside = scaled <= base.checked_mul(bps).unwrap();
                println!("{} {}", u8::from(inside), scaled.div_ceil(base));
            }
            _ => panic!("unknown vector format"),
        }
        assert!(fields.next().is_none());
    }
}
