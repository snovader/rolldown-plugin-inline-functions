import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'hypotes';
import { fc, it as property } from 'hypotes/fast-check';
import { inline } from '#source/inline';
import { expectSameBehavior, expectSameChunkBehavior, run, type Call } from '#test/modules';

it('computes the same with constants, functions and constructors in place', async () => {
    const source = `
const TWO = 2;
const half = value => value / 2;
const floor = Math.floor;

/* @inline */
function convert(value, factor, round, ArrayType) {
    return new ArrayType([round(value * factor), factor]);
}
export function doubled(value) { return convert(value, TWO, floor, Float64Array); }
export function halved(value) { return convert(value, TWO, half, Int8Array); }`;

    const code = await expectSameBehavior(source, [
        ['doubled', 2.75],
        ['halved', 7],
        ['halved', 300],
        ['doubled', 'not a number']
    ]);
    expect(code).not.toContain('convert');
});

it('calls a named method on its receiver, or not at all on a missing one', async () => {
    const source = `
const counter = {
    count: 0,
    up() { return ++this.count; },
    down() { return --this.count; }
};

/* @inline */
function step(target, method) { return [target?.[method](), counter[method]()]; }
export function up(target) { return step(target, 'up'); }
export function down(target) { return step(target, 'down'); }`;

    await expectSameBehavior(source, [
        ['up', null],
        ['up', { up: () => 'called' }],
        ['down', undefined],
        ['down', {}]
    ]);
});

it('keeps the order of side effects, and the errors thrown between them', async () => {
    const source = `
export const log = [];
const record = value => { log.push(value); return value; };
const fail = value => { throw new RangeError('no ' + value); };

/* @inline */
function visit(value, before, after) {
    log.push('start');
    try {
        return before(value) + after(value);
    } finally {
        log.push('end');
    }
}
export function both(value) { return visit(value, record, record); }
export function failing(value) { return visit(value, record, fail); }`;

    await expectSameBehavior(source, [
        ['both', 1],
        ['failing', 2],
        ['both', 3]
    ]);
});

it('returns nothing from a function that a caller calls as a statement', async () => {
    const source = `
export const log = [];

/* @inline */
function store(value, size) {
    if (value < 0) {
        return;
    }
    log.push(value * size);
}
export function byte(value) { store(value, BYTE); }
export function word(value) { store(value, WORD); }
const BYTE = 1;
const WORD = 2;`;

    await expectSameBehavior(source, [
        ['byte', 5],
        ['word', 5],
        ['word', -1]
    ]);
});

it("reads and writes an instance's state from a private method's copies", async () => {
    const source = `
const BYTE = 1;
const WORD = 2;

class Writer {
    position = 0;
    written = [];

    /* @inline */
    #put(value, size, method) {
        this.written.push(value[method]());
        this.position += size;
        return this;
    }
    byte(value) { return this.#put(value, BYTE, 'toString'); }
    word(value) { return this.#put(value, WORD, 'toFixed'); }
}

export function write(...values) {
    const writer = new Writer();
    for (const value of values) {
        writer.byte(value).word(value);
    }
    return [writer.position, writer.written];
}`;

    await expectSameBehavior(source, [['write', 1, 2.5, 3]]);
});

it('reads a replaced parameter in a closure and in a nested function', async () => {
    const source = `
const SCALE = 3;

/* @inline */
function scaler(offset, scale) {
    function nested(value) { return value * scale; }
    return [1, 2].map(value => nested(value) + scale + offset);
}
export function scaled(offset) { return scaler(offset, SCALE); }`;

    await expectSameBehavior(source, [['scaled', 10]]);
});

it("leaves a property and a label alone that share a parameter's name", async () => {
    const source = `
const SIZE = 4;

/* @inline */
function measure(value, size) {
    size: for (;;) {
        break size;
    }
    return { size: value.size * size }.size;
}
export function measured(value) { return measure(value, SIZE); }`;

    const code = await expectSameBehavior(source, [['measured', { size: 5 }]]);
    expect(code).toContain('{ size: value.size * SIZE }.size');
});

it("runs a function's copies in a class's methods, accessors and constructor", async () => {
    const source = `
export const log = [];
const DOUBLE = 2;
const TRIPLE = 3;

/* @inline */
function scale(value, factor) {
    log.push(value);
    return value * factor;
}

/* @inline */
function record(value, factor) {
    log.push(value * factor);
}

class Scales {
    constructor(value) { record(value, DOUBLE); }
    static tripled(value) { return scale(value, TRIPLE); }
    doubled(value) { return scale(value, DOUBLE); }
    get double() { return scale(DOUBLE, DOUBLE); }
    set triple(value) { record(value, TRIPLE); }
}

export function run(value) {
    const scales = new Scales(value);
    scales.triple = value;
    return [Scales.tripled(value), scales.doubled(value), scales.double, scales.triple];
}`;

    const code = await expectSameBehavior(source, [
        ['run', 2],
        ['run', 'text']
    ]);
    expect(code).not.toContain('scale(');
    expect(code).not.toContain('record(');
});

it("runs a private method's copies in its class's accessors and constructor", async () => {
    const source = `
const BYTE = 1;
const WORD = 2;

class Reader {
    position = 0;
    read = [];

    /* @inline */
    #advance(size, method) {
        this.read.push(this.position[method]());
        this.position += size;
        return this.position;
    }
    /* @inline */
    #skip(size, start) {
        this.position += size + start;
    }
    constructor(size) { this.#skip(size, WORD); }
    get byte() { return this.#advance(BYTE, 'toString'); }
    set skip(size) { this.#skip(size, BYTE); }
}

class Subclass extends Reader {
    get word() { return this.byte + this.byte; }
}

export function run(skip) {
    const reader = new Subclass(skip);
    reader.skip = skip;
    return [reader.byte, reader.word, reader.position, reader.read];
}`;

    const code = await expectSameBehavior(source, [
        ['run', 4],
        ['run', -1]
    ]);
    expect(code).not.toContain('#advance');
    expect(code).not.toContain('#skip');
});

/** A module's constants, functions and method names, which callers pass */
const PRELUDE = `
export const log = [];
const K0 = 0;
const K1 = 3;
const K2 = -2.5;
const F0 = value => value;
const F1 = value => -value;
function F2(value) { log.push(value); return String(value); }
`;
const CONSTANTS = ['K0', 'K1', 'K2'];
const FUNCTIONS = ['F0', 'F1', 'F2'];
const METHODS = ['toString', 'valueOf', 'toLocaleString', 'missing'];

/**
 * Expressions over a function's parameters: `a` and `b`, which a caller
 * forwards, and `k`, `f` and `m`, which it replaces with a constant, a
 * function and a method's name. `k` is also a property's name, which stays.
 */
const expression = fc.letrec<{ expression: string }>(tie => ({
    expression: fc.oneof(
        { maxDepth: 4, withCrossShrink: true },
        fc.constantFrom('a', 'b', 'k', '1', "'s'", 'null'),
        fc
            .tuple(
                tie('expression'),
                fc.constantFrom('+', '-', '*', '%', '<', '===', '??', '&&'),
                tie('expression')
            )
            .map(([left, operator, right]) => `(${left} ${operator} ${right})`),
        tie('expression').map(argument => `f(${argument})`),
        tie('expression').map(receiver => `(${receiver})?.[m]()`),
        tie('expression').map(receiver => `(${receiver})[m]()`),
        tie('expression').map(value => `({ k: ${value} }).k`),
        tie('expression').map(value => `(() => ${value})()`),
        tie('expression').map(value => `[${value}, k].length`),
        tie('expression').map(value => `[${value}, k.constructor.name, -k, k ** 2]`),
        tie('expression').map(value => `\`\${${value}}\${k}\``),
        fc
            .tuple(tie('expression'), tie('expression'), tie('expression'))
            .map(([test, yes, no]) => `(${test} ? ${yes} : ${no})`)
    )
}));

/**
 * The constant, function and method name that one caller passes, and whether
 * the caller is `@noinline` itself, where it's a function
 */
const specialization = fc.tuple(
    fc.constantFrom(...CONSTANTS),
    fc.constantFrom(...FUNCTIONS),
    fc.constantFrom(...METHODS),
    fc.boolean()
);

/** How many carriers of `@noinline` the code has */
function keptCount(code: string): number {
    return code.match(/"inline-functions:noinline";/g)?.length ?? 0;
}

const value = fc.oneof(
    fc.integer({ min: -4, max: 4 }),
    fc.double({ noNaN: true }),
    fc.constantFrom(null, undefined, 'text')
);

property.prop([
    expression.expression,
    fc.array(specialization, { minLength: 1, maxLength: 3 }),
    fc.array(fc.tuple(value, value), { minLength: 1, maxLength: 3 })
])(
    'behaves the same for any expression of the parameters, in each specialization',
    async (body, specializations, inputs) => {
        // Each caller as a function, which can be @noinline, or as a class's
        // static method, in turn
        const callers = specializations.map(([constant, fn, method, kept], index) => {
            const call = `return helper(a, b, ${constant}, ${fn}, '${method}');`;
            return index % 2 === 0
                ? `${kept ? '/* @noinline */\n' : ''}export function caller${index}(a, b) { ${call} }`
                : `class Caller${index} { static call(a, b) { ${call} } }
export const caller${index} = (a, b) => Caller${index}.call(a, b);`;
        });
        const source = `${PRELUDE}
/* @inline */
function helper(a, b, k, f, m) { log.push(a); return ${body}; }
${callers.join('\n')}`;

        const calls = specializations.flatMap((_, index) =>
            inputs.map((args): Call => [`caller${index}`, ...args])
        );
        const code = await expectSameBehavior(source, calls);
        expect(code).not.toContain('helper');

        // The copy carries its caller's mark to the chunk
        const kept = specializations.filter(([, , , mark], index) => mark && index % 2 === 0);
        expect(keptCount(code)).toBe(kept.length);
    }
);

/** What a chunk's caller passes where a module's passed a constant */
const LITERALS = ['0', '3', '-2.5', '7n', "'text'", 'true', 'null'];

/**
 * Code of another module or of a package, in the same chunk, with a local
 * that has the marked function's name: `shadow`, which calls the local with
 * its argument, and which `fn` is behind
 */
const SHADOWS: Array<(fn: string) => string> = [
    fn => `function shadow(a) { const helper = ${fn}; return helper(a); }`,
    fn => `function shadow(a, helper = ${fn}) { return helper(a); }`,
    fn => `const shadow = a => [${fn}].map(helper => helper(a))[0];`,
    fn => `const shadow = (a, { helper } = { helper: ${fn} }) => helper(a);`,
    fn => `function shadow(a) { try { throw ${fn}; } catch (helper) { return helper(a); } }`,
    fn =>
        `function shadow(a) { function helper(value) { return ${fn}(value); } return helper(a); }`,
    fn => `function shadow(a) { for (const helper of [${fn}]) return helper(a); }`,
    fn =>
        `function shadow(a) { if (a !== 0) { var helper = ${fn}; } return helper ? helper(a) : a; }`,
    fn =>
        `const shadow = function helper(a, again = true) { return again ? helper(${fn}(a), false) : a; };`,
    fn => `var Shadow = class helper { static of(a) { return ${fn}(helper.name + a); } };
const shadow = a => Shadow.of(a);`
];

property.prop([
    expression.expression,
    fc.array(
        fc.tuple(
            fc.constantFrom(...LITERALS),
            fc.constantFrom(...FUNCTIONS),
            fc.constantFrom(...METHODS, 'not a name'),
            fc.boolean()
        ),
        { minLength: 1, maxLength: 3 }
    ),
    fc.array(fc.tuple(value, value), { minLength: 1, maxLength: 3 }),
    fc.tuple(fc.constantFrom(...SHADOWS), fc.constantFrom(...FUNCTIONS))
])(
    'behaves the same in a chunk, where a caller passes a literal, beside a local of its name',
    async (body, specializations, inputs, [shadow, behind]) => {
        // Each caller as a function, which can be @noinline and is then
        // called through another, or as a method of a class as Rolldown
        // writes one, in turn
        const callers = specializations.map(([literal, fn, method, kept], index) => {
            const call = `return helper(a, b, ${literal}, ${fn}, "${method}");`;
            if (index % 2 !== 0) {
                return `var Caller${index} = class { call(a, b) { ${call} } };
const caller${index} = (a, b) => new Caller${index}().call(a, b);`;
            }
            return kept
                ? `function kept${index}(a, b) {\n\t"inline-functions:noinline";\n\t${call}\n}
const caller${index} = (a, b) => kept${index}(a, b);`
                : `function caller${index}(a, b) { ${call} }`;
        });
        const names = specializations.map((_, index) => `caller${index}`);
        const source = `${PRELUDE.replace('export const log', 'const log')}
${shadow(behind)}
function helper(a, b, k, f, m) {
	"inline-functions:inline";
	log.push(a);
	return ${body};
}
${callers.join('\n')}
export { log, shadow, ${names.join(', ')} };`;

        const calls = names.flatMap(name => inputs.map((args): Call => [name, ...args]));
        const shadowed = inputs.map(([first]): Call => ['shadow', first]);
        const code = await expectSameChunkBehavior(source, [...calls, ...shadowed]);

        // The function is gone, and the local of its name is as it was
        expect(code).not.toContain('function helper(a, b, k, f, m)');
        expect(code).toContain(shadow(behind));
        expect(code).not.toContain('inline-functions');

        // A @noinline caller got the copy, and its own call the comment
        const kept = specializations.filter(([, , , mark], index) => mark && index % 2 === 0);
        expect(code.match(/\/\* @__NOINLINE__ \*\/ kept\d\(a, b\)/g) ?? []).toHaveLength(
            kept.length
        );
    }
);

it('keeps statements separate across a removed declaration', async () => {
    await expectSameBehavior(
        `
let calls = 0
function log() { calls++; return () => calls += 10 }
log()
/* @inline */ function f() { return calls }
(log)()
export function run() { return f() }`,
        [['run']]
    );
});

it('keeps a field separate from a computed method across a removed method', async () => {
    await expectSameBehavior(
        `
class C {
    n = 1
    /* @inline */ #read() { return this.n }
    ['read']() { return this.#read() }
}
export function run() { return new C().read() }`,
        [['run']]
    );
});

it('checks the receiver of a borrowed method before running any of the copy', async () => {
    await expectSameBehavior(
        `
export const log = [];
class C {
    /* @inline */ #get() { log.push(1); return 42; }
    get() { return this.#get(); }
}
export function run() { return C.prototype.get.call({}); }`,
        [['run']]
    );
});

it('checks the receiver of a getter called through a proxy', async () => {
    await expectSameBehavior(
        `
class C {
    /* @inline */ #read() { return 2; }
    get x() { return this.#read(); }
}
export function run() { return new Proxy(new C(), {}).x; }`,
        [['run']]
    );
});

it('reads an uninitialized constant at the call even when only a closure needs it', async () => {
    await expectSameBehavior(
        `
/* @inline */ function helper(n) { return () => n; }
function fn() { return helper(C); }
let result;
try { result = fn(); } catch { result = () => 'threw'; }
const C = 123;
export function run() { return result(); }`,
        [['run']]
    );
});

it('checks private receivers before fields initialize without taking an existing name', async () => {
    const source = `
class Reader {
    first = this.read();
    #inlineBrand() { return 1; }
    /* @inline */ #read() { return this.#inlineBrand(); }
    read() { return this.#read(); }
}
export function run() { return new Reader().first; }`;
    await expectSameBehavior(source, [['run']]);
});

it('checks the receiver before reading an uninitialized argument', async () => {
    const source = `
class C {
    /* @inline */ #get(value) { return value; }
    get() { return this.#get(LATE); }
}
let result;
try { C.prototype.get.call({}); } catch (error) { result = error.name; }
const LATE = 123;
export function run() { return result; }`;
    await expectSameBehavior(source, [['run']]);
});

describe('a name that is uninitialized at the call, and used only in a closure', () => {
    it.each([
        ['a default export', 'export default class LATE {}'],
        ['a using declaration', 'using LATE = { [Symbol.dispose]() {} };'],
        ['a destructured constant', 'const { LATE } = { LATE: 123 };']
    ])('is read at the call when it is %s', async (_kind, declaration) => {
        const code = await expectSameBehavior(
            `
/* @inline */ function helper(n) { return () => n; }
function fn() { return helper(LATE); }
let result;
try { result = fn(); } catch { result = () => 'threw'; }
${declaration}
export function run() { return typeof result(); }`,
            [['run']]
        );
        expect(code).toContain('const n = LATE;');
    });

    it("leaves a caller's own parameter of the same name as it is", async () => {
        const code = await expectSameBehavior(
            `
/* @inline */ function helper(LATE, n) { return () => [LATE, n]; }
function fn(LATE) { return helper(LATE, OTHER); }
let result;
try { result = fn(1); } catch { result = () => 'threw'; }
const LATE = 123, OTHER = [];
export function run() { return result(); }`,
            [['run']]
        );
        expect(code).toContain('fn(LATE) { const n = OTHER;');
    });
});

it('reads import.meta in a copy as the function did', async () => {
    await expectSameBehavior(
        `
/* @inline */ function kind(suffix) { return typeof import.meta.url + suffix; }
export function run() { return kind(SUFFIX); }
const SUFFIX = '!';`,
        [['run']]
    );
});

it.each([
    ['a method', '#size() { return 1; }', 'this.#size()'],
    ['an accessor', 'get #size() { return 1; }', 'this.#size']
])('checks the receiver before the copy reads %s', async (_, size, read) => {
    const code = await expectSameBehavior(
        `
const VALUE = 2;
export const log = [];
class C {
    ${size}
    /* @inline */ #get(value) { return ${read} + log.push(value); }
    get() { return this.#get(VALUE); }
}
export function own() { return new C().get(); }
export function borrowed() { return C.prototype.get.call({}); }
export function proxied() { return new Proxy(new C(), {}).get(); }`,
        [['own'], ['borrowed'], ['proxied']]
    );
    expect(code).toContain('this.#inlineBrand;');
});

it('runs a copy for any receiver where checkReceiver is false', async () => {
    const source = `
class C {
    value = 2;
    /* @inline */ #read(scale) { return this.value * scale; }
    get x() { return this.#read(SCALE); }
}
const SCALE = 3;
export function run() { return new Proxy(new C(), {}).x; }`;

    expect(await run(source, [['run']])).toStrictEqual({
        outcomes: [{ error: 'TypeError' }],
        log: undefined
    });
    const { code } = inline(source, 'module.js', { checkReceiver: false });
    expect(await run(code, [['run']])).toStrictEqual({
        outcomes: [{ value: 6 }],
        log: undefined
    });
});

it.each([
    ['that has a copy', 'read() { return this.#read(); }'],
    ['that has no copy', '']
])('keeps the private member of an instance, for a method %s', async (_, read) => {
    const code = await expectSameBehavior(
        `
class Base { constructor(target) { return target; } }
class C extends Base {
    /* @inline */ #read() { return 42; }
    ${read}
}
const target = {};
export function construct() { new C(target); }`,
        [['construct'], ['construct']]
    );
    expect(code).toContain('#inlineBrand() {}');
});

it('constructs one object twice where checkReceiver is false', async () => {
    const source = `
class Base { constructor(target) { return target; } }
class C extends Base {
    /* @inline */ #read() { return 42; }
    read() { return this.#read(); }
}
const target = {};
export function construct() { new C(target); }`;

    expect(await run(source, [['construct'], ['construct']])).toStrictEqual({
        outcomes: [{ value: undefined }, { error: 'TypeError' }],
        log: undefined
    });
    const { code } = inline(source, 'module.js', { checkReceiver: false });
    expect(await run(code, [['construct'], ['construct']])).toStrictEqual({
        outcomes: [{ value: undefined }, { value: undefined }],
        log: undefined
    });
});

/**
 * Writes `files` to a fresh directory, and returns what `run()` of `entry`
 * returns. With `transform`, the plugin transforms each file that mentions
 * `@inline` first.
 */
async function runFiles(
    files: Record<string, string>,
    entry: string,
    transform: boolean
): Promise<unknown> {
    const directory = mkdtempSync(join(tmpdir(), 'inline-functions-'));
    try {
        for (const [name, source] of Object.entries(files)) {
            const code =
                transform && source.includes('@inline') ? inline(source, name).code : source;
            writeFileSync(join(directory, name), code);
        }
        const module = (await import(pathToFileURL(join(directory, entry)).href)) as {
            run: () => unknown;
        };
        return module.run();
    } finally {
        rmSync(directory, { recursive: true });
    }
}

it('reads an import at the call while a cycle leaves it uninitialized', async () => {
    const files = {
        'scales.js': `
import { FACTOR } from './factors.js';
/* @inline */ function scaler(factor) { return value => value * factor; }
export function scale() { return scaler(FACTOR); }`,
        'factors.js': `
import { scale } from './scales.js';
let early;
try { early = scale(); } catch (error) { early = () => error.name; }
export const FACTOR = 3;
export function run() { return [early(2), scale()(2)]; }`
    };

    const expected = ['ReferenceError', 6];
    expect(await runFiles(files, 'factors.js', false)).toStrictEqual(expected);
    expect(await runFiles(files, 'factors.js', true)).toStrictEqual(expected);
});

it('checks the receiver where the copy reads a private method only if this is not nullish', async () => {
    const code = await expectSameBehavior(
        `
class C {
    #size() { return 1; }
    /* @inline */ #read() { return this?.#size() ?? 42; }
    read() { return this.#read(); }
}
export function own() { return new C().read(); }
export function nullish() { return C.prototype.read.call(null); }
export function borrowed() { return C.prototype.read.call({}); }`,
        [['own'], ['nullish'], ['borrowed']]
    );
    expect(code).toContain('this.#inlineBrand;');
});
