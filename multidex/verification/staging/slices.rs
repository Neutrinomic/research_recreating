fn main() {
    for line in std::io::stdin().lines() {
        let v: Vec<u128> = line.unwrap().split_whitespace().map(|x| x.parse().unwrap()).collect();
        let [asset, qty, limit, slice, price, old, keep, gross, maker, taker, vault, treasury] =
            <[u128; 12]>::try_from(v).unwrap();
        let asset = u8::try_from(asset).unwrap();
        assert_eq!(units::admit(asset, BUY, qty, limit), Ok(old));
        assert_eq!(units::hold(asset, BUY, qty - slice, limit), Ok(keep));
        assert_eq!(units::admit(asset, SELL, qty, limit), Ok(qty));
        assert_eq!(units::hold(asset, SELL, qty - slice, limit), Ok(qty - slice));
        assert_eq!(units::cost(asset, slice, price).unwrap().0, gross);
        assert_eq!(units::fees(gross), (maker, taker, vault, treasury));
        assert!(old >= keep + gross + taker);
        assert_eq!(gross + taker, gross - maker + vault + treasury);
        assert_eq!(gross + maker, gross - taker + vault + treasury);
    }
}
