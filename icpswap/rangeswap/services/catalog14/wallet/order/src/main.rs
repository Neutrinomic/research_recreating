// Independent byte fixtures sorted by the actual Principal type used by RSX.
use ic_principal::Principal;
use std::io::{self, BufRead};

fn main() {
    let mut keys = Vec::new();
    for line in io::stdin().lock().lines() {
        let line = line.expect("key");
        let bytes = line
            .split(',')
            .map(|pair| pair.parse::<u8>().expect("byte"))
            .collect::<Vec<_>>();
        let key = Principal::from_slice(&bytes);
        assert!(key != Principal::management_canister() && key != Principal::anonymous());
        keys.push(key);
    }
    keys.sort();
    for key in keys {
        for byte in key.as_slice() {
            print!("{byte:02x}");
        }
        println!();
    }
}
