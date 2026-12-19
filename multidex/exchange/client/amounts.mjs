// Treat RPC quantities as decimal strings. The full 18-decimal precision is
// kept when formatting text, reviewing a command, and recovering an intent.
export function atoms(input, decimals) {
  const match = /^(0|[1-9]\d{0,37})(?:\.(\d+))?$/.exec(input.trim());
  if (!match || (match[2]?.length || 0) > decimals) {
    throw Error('Enter a positive decimal with at most ' + decimals + ' fractional digits.');
  }
  const value = BigInt(match[1] + (match[2] || '').padEnd(decimals,'0'));
  if (!value || value >= (1n << 128n)) throw Error('Amount outside the supported range.');
  return value;
}
export function display(amount, decimals) {
  if(BigInt(amount)<0n)return '-'+display(-BigInt(amount),decimals);
  const text = BigInt(amount).toString().padStart(decimals+1,'0');
  if (decimals === 0) return text;
  return (text.slice(0,-decimals)+'.'+text.slice(-decimals)).replace(/0+$/,'').replace(/\.$/,'');
}
const ceil = (amount, divisor) => (amount + divisor - 1n) / divisor;
// The book releases the last hold even when the remaining quantity is
// too small to admit as a new bid. Keep that calculation separate.
export function bidHold(amount,price,decimals) {
  const upper=ceil(amount*price,10n**(BigInt(decimals)+2n));
  return upper+ceil(upper,1000n);
}
export function pricing(amount, price, decimals) {
  if (amount>10n**28n) throw Error('Quantity exceeds the exchange limit.');
  const gross = amount*price/(10n**(BigInt(decimals)+2n));
  if (!gross) throw Error('This order is worth less than one ckUSDC atom.');
  if (gross>10n**28n) throw Error('Gross exceeds the exchange limit.');
  return {gross, hold:bidHold(amount,price,decimals), maker:gross/2000n, taker:gross/1000n};
}

// Free balance already excludes both resting holds and pending payouts.
// The ledger charges the saved transfer fee in addition to the recipient amount.
export function withdrawable(asset) {
  const net=BigInt(asset.free)-BigInt(asset.fee);
  return net>0n?net:0n;
}
