#!/usr/bin/env bash
# Independent J-10 exercise. Always use a new bus and a private runtime directory.
set -euo pipefail
cd "$(dirname "$0")/../../exchange"
export POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}"
export CHROMIUM_PATH="${CHROMIUM_PATH:-$(command -v chromium)}"
export ESPEAK="${ESPEAK:-$(command -v espeak-ng)}"
export CARGO_NET_OFFLINE=true
test -x "$ATSPI_HOME/libexec/at-spi-bus-launcher"
test -x "$CHROMIUM_PATH"
test -x "$ESPEAK"
mkdir -p target
dir=$(mktemp -d "$PWD/target/speech.XXXXXXXX")
export MDX_READER_DIR="$dir"
echo "Local AT-SPI evidence in $dir"
mkdir -m 700 "$dir/home" "$dir/runtime" "$dir/verification" "$dir/exchange"
ln -s "$PWD/test" "$dir/exchange/test"
ln -s "$PWD/test/node_modules" "$dir/node_modules"
cp ../verification/accessibility/{listen.py,events.mjs} "$dir/verification/"
export XDG_RUNTIME_DIR="$dir/runtime" NO_AT_BRIDGE=0 ACCESSIBILITY_ENABLED=1
unset AT_SPI_BUS_ADDRESS DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS
dbus-run-session -- bash -c '
 set -euo pipefail
 dir=$MDX_READER_DIR
 env -u LD_LIBRARY_PATH HOME="$dir/home" "$ATSPI_HOME/libexec/at-spi-bus-launcher" \
   --launch-immediately --a11y=1 --screen-reader=1 >"$dir/bus.log" 2>&1 &
 launcher=$!
 trap "kill $launcher 2>/dev/null || true" EXIT
 for loop in {1..100}; do
   if gdbus call --session -d org.a11y.Bus -o /org/a11y/bus -m org.a11y.Bus.GetAddress >"$dir/address" 2>/dev/null; then break; fi
   sleep .05
 done
 test -s "$dir/address"
 HOME="$dir/home" python3 -B "$dir/verification/listen.py" >"$dir/reader.log" 2>&1 &
 listener=$!
 trap "kill $listener $launcher 2>/dev/null || true" EXIT
 for loop in {1..100}; do test ! -f "$dir/ready" || break; sleep .05; done
 test -f "$dir/ready" || { cat "$dir/reader.log"; exit 1; }
 cdk-rsx test --artifact artifacts/guard/exchange.manifest.json \
   --scenario "$dir/verification/events.mjs" --output "$dir/events.json" | tee "$dir/check.log"
 kill -0 "$launcher" "$listener"
'
