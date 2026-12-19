export const schemaFormat = 'ic-wire-sparse-v1';
export class WireError extends Error {
    code;
    reason;
    name = 'WireError';
    constructor(code, reason, message = `wire ${code}`){
        super(message), this.code = code, this.reason = reason;
    }
}
const headerBytes = 11;
const fail = (code)=>{
    throw new WireError(code);
};
const utf8 = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
});
const utf16 = new TextEncoder();
const littleEndian = new Uint8Array(new Uint16Array([
    1
]).buffer)[0] === 1;
const packedArrays = {
    i8: Int8Array,
    i16: Int16Array,
    u16: Uint16Array,
    i32: Int32Array,
    u32: Uint32Array,
    i64: BigInt64Array,
    u64: BigUint64Array,
    hash16: Uint8Array,
    hash32: Uint8Array,
    'finite-f32': Float32Array,
    'finite-f64': Float64Array
};
const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
function isTypedArray(value, ctor) {
    return typedArrayTag.call(value) === ctor.name;
}
function finiteWords(bytes, width, little) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for(let offset = 0; offset < bytes.length; offset += width){
        if (!Number.isFinite(width === 4 ? view.getFloat32(offset, little) : view.getFloat64(offset, little))) return false;
    }
    return true;
}
function swapWords(bytes, width) {
    for(let start = 0; start < bytes.length; start += width){
        for(let i = 0; i < width / 2; i++){
            const other = start + width - 1 - i, low = bytes[start + i];
            bytes[start + i] = bytes[other];
            bytes[other] = low;
        }
    }
}
function object(value, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('value');
    if (Reflect.ownKeys(value).length !== keys.length || keys.some((key)=>!Object.hasOwn(value, typeof key === 'string' ? key : key.name))) return fail('value');
    return value;
}
class Budget {
    remaining;
    depth;
    incompatible = 0;
    constructor(remaining, depth){
        this.remaining = remaining;
        this.depth = depth;
    }
    visit(depth) {
        if (--this.remaining < 0 || depth > this.depth) fail('limit');
    }
    length(length) {
        if (length > this.remaining) fail('limit');
    }
}
function resolve(schema, types, visit) {
    let checkpoint, distance = 0, span = 1;
    while(schema.k === 'ref'){
        if (schema.name === checkpoint || !Object.hasOwn(types, schema.name)) return fail('value');
        if (distance++ === span) {
            checkpoint = schema.name;
            span *= 2;
            distance = 1;
        }
        visit?.(schema);
        const next = types[schema.name];
        if (next === undefined) return fail('value');
        schema = next;
    }
    visit?.(schema);
    return schema;
}
function minimumRootBytes(schema, types) {
    const visited = new Set();
    for(;;){
        if (!schema || typeof schema !== 'object' || visited.has(schema)) return fail('value');
        if (schema.k === 'extension-record' || schema.k === 'extension-tuple') return 1;
        visited.add(schema);
        if (schema.k === 'newtype' && !schema.fixed) {
            schema = schema.item;
        } else if (schema.k === 'ref') {
            if (!Object.hasOwn(types, schema.name)) return fail('value');
            const next = types[schema.name];
            if (next === undefined) return fail('value');
            schema = next;
        } else {
            return fail('value');
        }
    }
}
function validate(schema, value, checks) {
    if (schema.check !== undefined) {
        if (!Object.hasOwn(checks, schema.check)) return fail('value');
        const check = checks[schema.check];
        if (check === undefined) return fail('value');
        check(value);
    }
}
class Writer {
    limit;
    offset;
    bytes;
    constructor(limit, offset = 0){
        this.limit = limit;
        this.offset = offset;
        this.bytes = new Uint8Array(Math.min(limit, 64));
    }
    grow(required) {
        if (required > this.limit) fail('limit');
        const next = new Uint8Array(Math.min(this.limit, Math.max(required, this.bytes.length * 2)));
        next.set(this.bytes);
        this.bytes = next;
    }
    header(id, direction) {
        this.bytes.set([
            73,
            87
        ]);
        new DataView(this.bytes.buffer).setBigUint64(2, id, true);
        this.bytes[10] = direction;
    }
    byte(value) {
        if (this.offset === this.bytes.length) this.grow(this.offset + 1);
        this.bytes[this.offset++] = value;
    }
    varint(value) {
        do {
            const byte = Number(value & 127n);
            value >>= 7n;
            this.byte(value ? byte | 128 : byte);
        }while (value)
    }
    raw(bytes) {
        if (bytes.length > this.bytes.length - this.offset) this.grow(this.offset + bytes.length);
        this.bytes.set(bytes, this.offset);
        this.offset += bytes.length;
    }
    prefix(start, first, second) {
        const width = (value)=>{
            if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) return fail('limit');
            return Math.max(1, Math.ceil((32 - Math.clz32(value)) / 7));
        };
        const length = width(first) + (second === undefined ? 0 : width(second));
        const end = this.offset + length;
        if (!Number.isSafeInteger(end)) fail('limit');
        if (end > this.bytes.length) this.grow(end);
        this.bytes.copyWithin(start + length, start, this.offset);
        this.offset = start;
        this.varint(BigInt(first));
        if (second !== undefined) this.varint(BigInt(second));
        this.offset = end;
    }
    finish() {
        return this.offset === this.bytes.length ? this.bytes : this.bytes.slice(0, this.offset);
    }
}
class Reader {
    bytes;
    offset;
    view;
    constructor(bytes, offset = 0){
        this.bytes = bytes;
        this.offset = offset;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    byte() {
        const value = this.bytes[this.offset++];
        if (value === undefined) return fail('malformed');
        return value;
    }
    varint(bits) {
        let value = 0n;
        for(let i = 0; i < Math.ceil(bits / 7); i++){
            const byte = this.byte();
            value |= BigInt(byte & 127) << BigInt(i * 7);
            if (!(byte & 128)) {
                if (value >= 1n << BigInt(bits)) return fail('malformed');
                return value;
            }
        }
        return fail('malformed');
    }
    length(max) {
        const n = Number(this.varint(32));
        if (n > max) return fail('limit');
        return n;
    }
    raw(length) {
        if (length > this.bytes.length - this.offset) return fail('malformed');
        const span = this.bytes.subarray(this.offset, this.offset + length);
        this.offset += length;
        return span;
    }
    skip(length) {
        if (length > this.bytes.length - this.offset) fail('malformed');
        this.offset += length;
    }
}
function writeExtensions(extensions, member, out, budget, depth, child) {
    const start = out.offset;
    for (const field of extensions){
        budget.visit(depth + 1);
        const value = member(field);
        if (!field.required && value === null) continue;
        const body = out.offset;
        child(field.value, field.required ? value : object(value, [
            'some'
        ]).some);
        out.prefix(body, field.id, out.offset - body);
    }
    out.prefix(start, out.offset - start);
}
function write(schema, value, out, budget, depth, types, checks) {
    budget.visit(depth);
    const s = resolve(schema, types, (schema)=>validate(schema, value, checks));
    const child = (item, value)=>write(item, value, out, budget, depth + 1, types, checks);
    switch(s.k){
        case 'unit':
            if (value !== null) fail('value');
            return;
        case 'bool':
            if (typeof value !== 'boolean') fail('value');
            out.byte(value ? 1 : 0);
            return;
        case 'float':
            {
                if (typeof value !== 'number' || !Number.isFinite(value) && (!Object.hasOwn(s, 'allowNonFinite') || s.allowNonFinite !== true || s.min !== undefined || s.max !== undefined) || s.bits === 32 && !Object.is(Math.fround(value), value)) return fail('value');
                if (s.min !== undefined && value < s.min || s.max !== undefined && value > s.max) return fail('value');
                const bytes = new Uint8Array(s.bits / 8), view = new DataView(bytes.buffer);
                if (s.bits === 32) view.setFloat32(0, value, true);
                else view.setFloat64(0, value, true);
                out.raw(bytes);
                return;
            }
        case 'u':
        case 'i':
            {
                if (s.bits <= 32 ? typeof value !== 'number' || !Number.isSafeInteger(value) : typeof value !== 'bigint') fail('value');
                const n = BigInt(value), bits = BigInt(s.bits), signed = s.k === 'i';
                const min = signed ? -(1n << bits - 1n) : 0n, max = (1n << bits - (signed ? 1n : 0n)) - 1n;
                if (n < min || n > max) fail('limit');
                if (s.min !== undefined && n < BigInt(s.min) || s.max !== undefined && n > BigInt(s.max)) return fail('value');
                if (s.bits === 8) out.byte(Number(n & 255n));
                else out.varint(signed ? n << 1n ^ n >> bits - 1n : n);
                return;
            }
        case 'bytes':
            {
                if (!isTypedArray(value, Uint8Array)) return fail('value');
                if (s.min !== undefined && value.length < s.min) fail('value');
                if (s.max !== undefined && value.length > s.max) fail('limit');
                out.varint(BigInt(value.length));
                out.raw(value);
                return;
            }
        case 'packed':
            {
                if (s.word === 'bool') {
                    if (!Array.isArray(value)) return fail('value');
                    if (s.max !== undefined && value.length > s.max) return fail('limit');
                    out.varint(BigInt(value.length));
                    if (value.length > out.limit - out.offset) return fail('limit');
                    for (const item of value){
                        if (typeof item !== 'boolean') return fail('value');
                        out.byte(item ? 1 : 0);
                    }
                    return;
                }
                const kind = s.word, ctor = packedArrays[kind];
                if (!isTypedArray(value, ctor)) return fail('value');
                const opaque = kind === 'hash16' || kind === 'hash32', width = kind === 'hash16' ? 16 : kind === 'hash32' ? 32 : ctor.BYTES_PER_ELEMENT;
                if (value.byteLength % width) return fail('value');
                if (s.max !== undefined && value.byteLength / width > s.max) fail('limit');
                out.varint(BigInt(value.byteLength));
                if (value.byteLength > out.limit - out.offset) fail('limit');
                if (s.nonzero && value.includes(0n)) return fail('value');
                const span = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
                if ((kind === 'finite-f32' || kind === 'finite-f64') && !finiteWords(span, width, littleEndian)) return fail('value');
                if (littleEndian || opaque) out.raw(span);
                else {
                    const copy = new Uint8Array(span);
                    swapWords(copy, width);
                    out.raw(copy);
                }
                return;
            }
        case 'text':
            {
                if (typeof value !== 'string') return fail('value');
                const remaining = Math.min(s.max ?? out.limit, out.limit - out.offset);
                if (value.length > remaining) fail('limit');
                const buffer = new Uint8Array(Math.min(remaining, value.length * 3)), encoded = utf16.encodeInto(value, buffer);
                if (encoded.read !== value.length) fail('limit');
                const span = buffer.subarray(0, encoded.written);
                if (utf8.decode(span) !== value) fail('value');
                out.varint(BigInt(span.length));
                out.raw(span);
                return;
            }
        case 'newtype':
            child(s.item, value);
            return;
        case 'list':
        case 'array':
        case 'tuple':
            {
                if (!Array.isArray(value)) return fail('value');
                if (s.k === 'array' && value.length !== s.max || s.k === 'list' && value.length > (s.max ?? budget.remaining)) fail('limit');
                if (s.k === 'tuple' && value.length !== s.items.length) fail('value');
                budget.length(value.length);
                if (s.k === 'list') out.varint(BigInt(value.length));
                for(let i = 0; i < value.length; i++){
                    if (!Object.hasOwn(value, i)) fail('value');
                    const item = s.k === 'tuple' ? s.items[i] : s.item;
                    if (item === undefined) return fail('value');
                    child(item, value[i]);
                }
                return;
            }
        case 'option':
            {
                if (value === null) {
                    out.byte(0);
                    return;
                }
                const record = object(value, [
                    'some'
                ]);
                out.byte(1);
                child(s.item, record.some);
                return;
            }
        case 'recover':
            {
                if (value === null) {
                    out.byte(0);
                    return;
                }
                const record = object(value, [
                    'some'
                ]);
                out.byte(1);
                const start = out.offset;
                child(s.item, record.some);
                out.prefix(start, out.offset - start);
                return;
            }
        case 'result':
            {
                const key = value && typeof value === 'object' && Object.hasOwn(value, 'ok') ? 'ok' : 'err';
                const record = object(value, [
                    key
                ]);
                out.byte(key === 'ok' ? 0 : 1);
                child(s[key], record[key]);
                return;
            }
        case 'record':
            {
                const record = object(value, s.fields);
                for (const field of s.fields)child(field.value, record[field.name]);
                return;
            }
        case 'extension-record':
            {
                budget.length(s.fields.length + s.extensions.length);
                const record = object(value, [
                    ...s.fields,
                    ...s.extensions
                ]);
                for (const field of s.fields)child(field.value, record[field.name]);
                writeExtensions(s.extensions, (field)=>record[field.name], out, budget, depth, child);
                return;
            }
        case 'extension-tuple':
            {
                if (!Array.isArray(value) || value.length !== s.items.length + s.extensions.length) return fail('value');
                budget.length(value.length);
                let index = 0;
                for (const item of s.items){
                    if (!Object.hasOwn(value, index)) fail('value');
                    child(item, value[index++]);
                }
                writeExtensions(s.extensions, (field)=>{
                    const index = field.id - 1;
                    if (!Object.hasOwn(value, index)) return fail('value');
                    return value[index];
                }, out, budget, depth, child);
                return;
            }
        case 'enum':
            {
                const record = object(value, [
                    'tag',
                    'value'
                ]), variant = s.variants.find((v)=>v.name === record.tag);
                if (!variant) return fail('value');
                out.varint(BigInt(variant.id));
                child(variant.value, record.value);
                return;
            }
        case 'open-variant':
            {
                if (value === null && !s.required) {
                    out.byte(0);
                    return;
                }
                const record = object(value, [
                    'tag',
                    'value'
                ]), variant = s.variants.find((v)=>v.name === record.tag);
                if (!variant) return fail('value');
                const body = out.offset;
                child(variant.value, record.value);
                const length = out.offset - body;
                out.prefix(body, variant.id * 2 + Number(length !== 0), length || undefined);
                return;
            }
        default:
            return fail('value');
    }
}
function read(schema, input, budget, depth, types, checks) {
    const before = budget.incompatible;
    const value = readValue(resolve(schema, types), input, budget, depth, types, checks);
    if (budget.incompatible === before) resolve(schema, types, (schema)=>validate(schema, value, checks));
    return value;
}
function readSpan(schema, span, budget, depth, types, checks) {
    const input = new Reader(span);
    const value = read(schema, input, budget, depth, types, checks);
    if (input.offset !== span.length) fail('malformed');
    return value;
}
function readExtensions(extensions, input, budget, depth, types, checks, put) {
    const entries = new Reader(input.raw(Number(input.varint(32))));
    let previous = 0, index = 0, missingRequired = false;
    function absent(field) {
        budget.visit(depth + 1);
        if (field.required) missingRequired = true;
        else put(field, null);
    }
    while(entries.offset < entries.bytes.length){
        budget.visit(depth + 1);
        const id = Number(entries.varint(32));
        if (id <= previous) fail('malformed');
        previous = id;
        const length = Number(entries.varint(32));
        let field = extensions[index];
        while(field && field.id < id){
            absent(field);
            field = extensions[++index];
        }
        if (field?.id === id) {
            const value = readSpan(field.value, entries.raw(length), budget, depth + 1, types, checks);
            put(field, field.required ? value : {
                some: value
            });
            index++;
        } else entries.skip(length);
    }
    for(; index < extensions.length; index++)absent(extensions[index]);
    if (missingRequired) budget.incompatible++;
}
function readValue(schema, input, budget, depth, types, checks) {
    const s = schema;
    budget.visit(depth);
    const child = (item)=>read(item, input, budget, depth + 1, types, checks);
    switch(s.k){
        case 'unit':
            return null;
        case 'bool':
            {
                const byte = input.byte();
                if (byte > 1) return fail('malformed');
                return byte === 1;
            }
        case 'float':
            {
                const bytes = input.raw(s.bits / 8), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                const value = s.bits === 32 ? view.getFloat32(0, true) : view.getFloat64(0, true);
                if (!Number.isFinite(value) && (!Object.hasOwn(s, 'allowNonFinite') || s.allowNonFinite !== true || s.min !== undefined || s.max !== undefined) || s.min !== undefined && value < s.min || s.max !== undefined && value > s.max) return fail('malformed');
                return value;
            }
        case 'u':
        case 'i':
            {
                let n = s.bits === 8 ? BigInt(input.byte()) : input.varint(s.bits);
                if (s.k === 'i') n = s.bits === 8 ? n >= 128n ? n - 256n : n : n >> 1n ^ -(n & 1n);
                if (s.min !== undefined && n < BigInt(s.min) || s.max !== undefined && n > BigInt(s.max)) return fail('malformed');
                return s.bits <= 32 ? Number(n) : n;
            }
        case 'bytes':
            {
                const length = input.length(s.max ?? input.bytes.length - input.offset);
                if (s.min !== undefined && length < s.min) fail('malformed');
                return new Uint8Array(input.raw(length));
            }
        case 'packed':
            {
                if (s.word === 'bool') {
                    const span = input.raw(input.length(Math.min(s.max ?? input.bytes.length, input.bytes.length - input.offset)));
                    for (const byte of span)if (byte > 1) return fail('malformed');
                    const values = new Array(span.length);
                    for(let i = 0; i < span.length; i++)values[i] = span[i] === 1;
                    return values;
                }
                const kind = s.word, ctor = packedArrays[kind];
                const opaque = kind === 'hash16' || kind === 'hash32', width = kind === 'hash16' ? 16 : kind === 'hash32' ? 32 : ctor.BYTES_PER_ELEMENT;
                const length = input.length(Math.min(s.max === undefined ? input.bytes.length : s.max * width, input.bytes.length - input.offset));
                if (length % width) return fail('malformed');
                if (length === 0) return new ctor(0);
                const span = input.raw(length);
                if ((kind === 'finite-f32' || kind === 'finite-f64') && !finiteWords(span, width, true)) return fail('malformed');
                const bytes = new Uint8Array(span);
                if (!littleEndian && !opaque) swapWords(bytes, width);
                const value = new ctor(bytes.buffer);
                if (s.nonzero && value.includes(0n)) return fail('malformed');
                return value;
            }
        case 'text':
            return utf8.decode(input.raw(input.length(Math.min(s.max ?? input.bytes.length, input.bytes.length - input.offset))));
        case 'newtype':
            return child(s.item);
        case 'list':
        case 'array':
        case 'tuple':
            {
                const length = s.k === 'list' ? input.length(Math.min(s.max ?? budget.remaining, budget.remaining)) : s.k === 'array' ? s.max : s.items.length;
                budget.length(length);
                const values = [];
                for(let i = 0; i < length; i++){
                    const item = s.k === 'tuple' ? s.items[i] : s.item;
                    if (item === undefined) return fail('value');
                    values.push(child(item));
                }
                return values;
            }
        case 'option':
            {
                const tag = input.byte();
                if (tag === 0) return null;
                if (tag !== 1) return fail('malformed');
                return {
                    some: child(s.item)
                };
            }
        case 'recover':
            {
                const tag = input.byte();
                if (tag === 0) return null;
                if (tag !== 1) return fail('malformed');
                const before = budget.incompatible;
                const span = input.raw(Number(input.varint(32)));
                const value = readSpan(s.item, span, budget, depth + 1, types, checks);
                if (budget.incompatible === before) return {
                    some: value
                };
                budget.incompatible = before;
                return null;
            }
        case 'result':
            {
                const tag = input.varint(32);
                if (tag > 1n) return fail('malformed');
                return tag === 0n ? {
                    ok: child(s.ok)
                } : {
                    err: child(s.err)
                };
            }
        case 'record':
            {
                const value = Object.create(null);
                for (const field of s.fields)value[field.name] = child(field.value);
                return value;
            }
        case 'extension-record':
            {
                const value = Object.create(null);
                for (const field of s.fields)value[field.name] = child(field.value);
                readExtensions(s.extensions, input, budget, depth, types, checks, (field, member)=>{
                    value[field.name] = member;
                });
                return value;
            }
        case 'extension-tuple':
            {
                budget.length(s.items.length);
                const value = [];
                for (const item of s.items)value.push(child(item));
                readExtensions(s.extensions, input, budget, depth, types, checks, (field, member)=>{
                    value[field.id - 1] = member;
                });
                return value;
            }
        case 'enum':
            {
                const id = Number(input.varint(32)), variant = s.variants.find((v)=>v.id === id);
                if (!variant) return fail('malformed');
                return {
                    tag: variant.name,
                    value: child(variant.value)
                };
            }
        case 'open-variant':
            {
                const head = Number(input.varint(32));
                if (head === 0) return s.required ? fail('malformed') : null;
                if (head === 1) return fail('malformed');
                const hasPayload = head % 2 === 1;
                const length = hasPayload ? Number(input.varint(32)) : 0;
                if (hasPayload && length === 0) return fail('malformed');
                const id = Math.floor(head / 2);
                const variant = s.variants.find((v)=>v.id === id);
                if (!variant) {
                    budget.visit(depth + 1);
                    input.skip(length);
                    if (s.required) budget.incompatible++;
                    return null;
                }
                return {
                    tag: variant.name,
                    value: readSpan(variant.value, input.raw(length), budget, depth + 1, types, checks)
                };
            }
        default:
            return fail('value');
    }
}
function decodePayload(bytes, schema, types, checks, nodes, depth, frameId) {
    try {
        const input = new Reader(bytes, frameId === undefined ? 0 : headerBytes);
        if (frameId !== undefined && input.view.getBigUint64(2, true) !== frameId) return fail('identity');
        const budget = new Budget(nodes, depth);
        const value = read(schema, input, budget, 1, types, checks);
        if (input.offset !== bytes.length) {
            const extra = bytes.length - input.offset;
            throw new WireError('malformed', 'trailing_bytes', `${extra} trailing byte${extra === 1 ? '' : 's'} after the decoded value.`);
        }
        if (budget.incompatible !== 0) return fail('incompatible');
        return value;
    } catch (error) {
        if (error instanceof WireError) throw error;
        return fail('malformed');
    }
}
export function createPayloadCodec(metadata, registry = {}, checks = {}) {
    const meta = metadata, { schema } = meta, types = registry;
    if (!Number.isSafeInteger(meta.bytes) || meta.bytes < minimumRootBytes(schema, types)) fail('value');
    for (const value of [
        meta.nodes,
        meta.depth
    ])if (!Number.isSafeInteger(value) || value < 1) fail('value');
    return {
        encode (value) {
            const out = new Writer(meta.bytes);
            write(schema, value, out, new Budget(meta.nodes, meta.depth), 1, types, checks);
            return out.finish();
        },
        decode (bytes) {
            if (!isTypedArray(bytes, Uint8Array)) return fail('value');
            if (bytes.length > meta.bytes) return fail('limit');
            return decodePayload(bytes, schema, types, checks, meta.nodes, meta.depth);
        }
    };
}
export function createCodec(metadata, registry = {}, checks = {}) {
    const meta = metadata, { request, response } = meta, types = registry, id = BigInt(meta.id);
    if (id < 0n || id >= 1n << 64n) fail('value');
    for (const value of [
        meta.requestBytes,
        meta.responseBytes,
        meta.requestNodes,
        meta.responseNodes,
        meta.requestDepth,
        meta.responseDepth
    ]){
        if (!Number.isSafeInteger(value) || value < 1) fail('value');
    }
    if (meta.requestBytes < headerBytes + minimumRootBytes(request, types) || meta.responseBytes < headerBytes + minimumRootBytes(response, types)) fail('value');
    function encode(value, direction) {
        const out = new Writer(direction ? meta.responseBytes : meta.requestBytes, headerBytes);
        out.header(id, direction);
        write(direction ? response : request, value, out, new Budget(direction ? meta.responseNodes : meta.requestNodes, direction ? meta.responseDepth : meta.requestDepth), 1, types, checks);
        return out.finish();
    }
    function decode(bytes, direction) {
        if (!isTypedArray(bytes, Uint8Array)) return fail('value');
        if (bytes.length > (direction ? meta.responseBytes : meta.requestBytes)) return fail('limit');
        if (bytes.length < headerBytes) {
            const frame = direction === 0 ? 'Request' : 'Response';
            throw new WireError('malformed', 'short_header', `${frame} frame is too short (expected at least ${headerBytes} bytes, received ${bytes.length}).`);
        }
        if (bytes[0] !== 73 || bytes[1] !== 87 || bytes[10] !== direction) return fail('identity');
        return decodePayload(bytes, direction ? response : request, types, checks, direction ? meta.responseNodes : meta.requestNodes, direction ? meta.responseDepth : meta.requestDepth, id);
    }
    return {
        encodeRequest: (value)=>encode(value, 0),
        decodeRequest: (bytes)=>decode(bytes, 0),
        encodeResponse: (value)=>encode(value, 1),
        decodeResponse: (bytes)=>decode(bytes, 1)
    };
}
