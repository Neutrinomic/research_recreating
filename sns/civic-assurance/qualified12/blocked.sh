#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../../civic"
if [[ -f target/links-env.sh ]];then source target/links-env.sh;fi
out=$2
mkdir "$out"
work=$(mktemp -d "$here/../blocked-exit.XXXXXXXX")
trap 'rm -f "$work/"{blocked.mjs,node_modules}; rmdir "$work"' EXIT
ln -s "$PWD/test/node_modules" "$work/node_modules"
cp "$here/blocked.mjs" "$work/blocked.mjs"
manifest="$1/civic.manifest.json"
cdk-rsx verify "$manifest" >"$out/verify.log"
for tag in v5 v6 v7 v8 v9 v10 v11 v12;do
    base="$manifest"
    if [[ $tag == v5 ]];then base=target/civic-merge/build/civic.manifest.json;fi
    if [[ $tag == v6 ]];then base=target/civic-exit/build/civic.manifest.json;fi
    if [[ $tag == v7 ]];then base=target/civic-reserved/build/civic.manifest.json;fi
    if [[ $tag == v8 ]];then base=target/civic-v8-checks/build/civic.manifest.json;fi
    if [[ $tag == v9 ]];then base=target/civic-v9-checks/build/civic.manifest.json;fi
    if [[ $tag == v10 ]];then base=target/civic-v10-checks/build/civic.manifest.json;fi
    if [[ $tag == v11 ]];then base=target/civic-v11-checks/build/civic.manifest.json;fi
    cdk-rsx upgrade rehearse --baseline "$base" --candidate "$manifest" --scenario "$work/blocked.mjs" \
      --expect-rejection 'unfinished workflows or calls' --output "$out/$tag.json" >"$out/$tag.log" 2>&1 || {
      tail -n 16 "$out/$tag.log"|cut -c1-179;exit 1; }
    tail -n 2 "$out/$tag.log"|cut -c1-156
done
