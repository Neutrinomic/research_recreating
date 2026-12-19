// Run only the locally compiled reference program with no preopened files.
import {readFileSync} from "node:fs";
import {WASI} from "node:wasi";
const wasi = new WASI({version:"preview1", args:[], env:{}, preopens:{}});
const module = await WebAssembly.compile(readFileSync('Replay.wasm'));
const instance = await WebAssembly.instantiate(module, wasi.getImportObject());
process.exitCode = wasi.start(instance);
