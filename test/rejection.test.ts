import { Script } from 'node:vm';
import { describe, expect, it } from 'hypotes';
import { InlineError } from '#source/errors';
import { inline } from '#source/inline';

/** A module with one function, whose body uses `body`, and one caller of it */
function moduleOf(body: string): string {
    return `
const SIZE = 4;
/* @inline */
function scale(value, size) { ${body} }
export function scaled(value) { return scale(value, SIZE); }`;
}

describe('what a copied body would do differently in its caller', () => {
    it.each([
        ['return arguments.length * size;', /scale cannot use arguments/],
        ['return [value].map(() => arguments[1]);', /scale cannot use arguments/],
        ["return eval('size') * value;", /scale cannot use eval/],
        ['return (() => eval)()(value);', /scale cannot use eval/],
        ['return this.factor * size;', /scale cannot use this/],
        ['return [value].map(item => this ?? item);', /scale cannot use this/],
        ['return new.target ?? size;', /scale cannot use new\.target/],
        ['return value > 0 ? scale(value - 1, size) : size;', /scale cannot refer to itself/]
    ] as const)('rejects %s', (body, error) => {
        expect(() => inline(moduleOf(body), 'scales.js')).toThrow(error);
    });

    it("accepts a nested function's own this and arguments", () => {
        const body = 'return function () { return [this, arguments, size]; }.call(value);';
        const { code } = inline(moduleOf(body), 'scales.js');
        expect(code).toContain('return [this, arguments, SIZE];');
    });

    it('accepts this in a private method, whose callers share it', () => {
        const source = `
class Scales {
    /* @inline */
    #scale(value, size) { return this.factor * value * size; }
    scaled(value) { return this.#scale(value, SIZE); }
}`;
        expect(inline(source, 'scales.js').code).toContain('return this.factor * value * SIZE;');
    });
});

describe('a parameter that a caller replaces', () => {
    it.each([
        ['size = value; return size;'],
        ['size++; return value;'],
        ['[size] = [value]; return size;'],
        ['({ size } = value); return size;'],
        ['for (size of value) {} return size;'],
        ['return [1].map(size => size * value);'],
        ['{ const size = 1; return size * value; }'],
        ['function size() {} return size(value);'],
        ['return { size };'],
        ['try { return value; } catch (size) { return size; }']
    ] as const)('is rejected where %s binds or assigns it', body => {
        expect(() => inline(moduleOf(body), 'scales.js')).toThrow(
            /Unsupported use of @inline parameter size/
        );
    });

    it.each([
        ['return value * size;', 'return value * SIZE;'],
        ['return size;', 'return SIZE;'],
        ['return value[size];', 'return value[SIZE];'],
        ['return -size + typeof size;', 'return -SIZE + typeof SIZE;'],
        ['return value ? size : [size, ...size];', 'return value ? SIZE : [SIZE, ...SIZE];'],
        ['return `${size}` + { [size]: size }.x;', 'return `${SIZE}` + { [SIZE]: SIZE }.x;'],
        ['const local = size; return local;', 'const local = SIZE; return local;'],
        ['if (size) { throw size; } return value;', 'if (SIZE) { throw SIZE; } return value;'],
        ['return value.size + { size: 1 }.size;', 'return value.size + { size: 1 }.size;']
    ] as const)('is replaced where %s reads it', (body, expanded) => {
        expect(inline(moduleOf(body), 'scales.js').code).toContain(expanded);
    });

    it('is replaced under a type assertion, and not in a type', () => {
        const source = `
const SIZE = 4;
/* @inline */
function scale(value: number, size: number): number {
    const typed: typeof size = (size as number) + size!;
    return typed * value;
}
export function scaled(value: number): number { return scale(value, SIZE); }`;

        expect(inline(source, 'scales.ts').code).toContain(
            'const typed: typeof size = (SIZE as number) + SIZE!;'
        );
    });
});

describe('an argument', () => {
    it.each([
        ['let', /must be a constant: SIZE is declared with let or var/],
        ['var', /must be a constant: SIZE is declared with let or var/]
    ] as const)('is rejected when %s declares it', (kind, error) => {
        const source = `
export ${kind} SIZE = 4;
/* @inline */
function scale(value, size) { return value * size; }
export function scaled(value) { return scale(value, SIZE); }`;

        expect(() => inline(source, 'scales.js')).toThrow(error);
    });

    it('is rejected when a pattern declares it with let', () => {
        const source = `
let { sizes: [SIZE = 1] } = globalThis;
/* @inline */
function scale(value, size) { return value * size; }
export function scaled(value) { return scale(value, SIZE); }`;

        expect(() => inline(source, 'scales.js')).toThrow(/must be a constant/);
    });

    it.each([
        ['arguments', /cannot be arguments/],
        ['value', /Conflicting @inline name value/],
        ['4', /must be an identifier or a literal method name/],
        ['SIZE + 1', /must be an identifier or a literal method name/],
        ['this', /must be an identifier or a literal method name/]
    ] as const)('is rejected as %s', (arg, error) => {
        const source = `
/* @inline */
function scale(value, size) { return value * size; }
export function scaled(value) { return scale(value, ${arg}); }`;

        expect(() => inline(source, 'scales.js')).toThrow(error);
    });

    it.each([
        ['await', 'async function'],
        ['yield', 'function*']
    ])('is rejected as %s, an operator in an %s that the body declares', (name, kind) => {
        const source = `
const ${name} = 2;
/* @inline */
function scale(value, size) { return ${kind} () { return value * size; }; }
function scaled(value) { return scale(value, ${name}); }
module.exports.scaled = scaled;`;

        expect(() => inline(source, 'scales.cjs')).toThrow(`An @inline argument cannot be ${name}`);
    });

    it.each([
        ['implements'],
        ['interface'],
        ['let'],
        ['package'],
        ['private'],
        ['protected'],
        ['public'],
        ['static']
    ])('is rejected as %s, a reserved word in strict code that the body holds', name => {
        const source = `
function ${name}() { return 2; }
/* @inline */
function scale(size) { return function () { 'use strict'; return size(); }; }
function scaled() { return scale(${name}); }
module.exports.scaled = scaled;`;

        // A script binds the name, so only its use in strict code fails
        expect(() => new Script(source)).not.toThrow();
        expect(() => inline(source, 'scales.cjs')).toThrow(`An @inline argument cannot be ${name}`);
    });

    it('may share its name with a property of the body', () => {
        const source = `
const buffer = 4;
/* @inline */
function scale(value, size) { return value.buffer * size; }
export function scaled(value) { return scale(value, buffer); }`;

        expect(inline(source, 'scales.js').code).toContain('return value.buffer * buffer;');
    });
});

describe('a reference to the function', () => {
    it.each([
        ['export const other = { scale: 1 }.scale;'],
        ['export function other(value) { return value.scale; }'],
        ['export function other() { scale: for (;;) { break scale; } }'],
        ['export class Other { scale() { return 1; } }'],
        ['export type Scale = { scale: number };'],
        ['export function other(value: { scale: number }): number { return value.scale; }']
    ] as const)("isn't found in %s, which only shares its name", other => {
        const source = `${moduleOf('return value * size;')}\n${other}`;
        const { code } = inline(source, 'scales.ts');

        expect(code).toContain('return value * SIZE;');
        expect(code).toContain(other);
    });

    it.each([
        ['export { scale };'],
        ['export default scale;'],
        ['export const other = scale;'],
        ['export const other = { scale };'],
        ['export function other(value) { return scale(value, SIZE) + 1; }'],
        ['export const other = value => scale(value, SIZE);'],
        ['export class Other { scaled = value => scale(value, SIZE); }'],
        ['export class Other { static { scale(1, SIZE); } }'],
        ['export const Other = class { scaled(value) { return scale(value, SIZE); } };'],
        [
            'export function other() { return class { scaled(value) { return scale(value, SIZE); } }; }'
        ],
        ['export function other(scale) { return scale; }'],
        ['export function other() { const scale = 1; return scale; }'],
        ['function scale(value: string): string;']
    ] as const)('is rejected in %s', other => {
        const source = `${moduleOf('return value * size;')}\n${other}`;
        expect(() => inline(source, 'scales.ts')).toThrow(
            /Unsupported reference to @inline function scale/
        );
    });

    it.each([
        ['static get scaled() { return this.#scale(ONE, SIZE); }'],
        ['static scaled(value) { return this.#scale(value, SIZE); }'],
        ['scaled(value) { return class { inner() { return this.#scale(value, SIZE); } }; }'],
        ['scaled = () => this.#scale(1, SIZE);'],
        ['static scaled(scales) { return scales.#scale(1, SIZE); }'],
        ['has(other) { return #scale in other; }'],
        ['other(scales) { return scales.#scale(1, SIZE); }']
    ] as const)('is rejected for a private method in %s', member => {
        const source = `
class Scales {
    /* @inline */
    #scale(value, size) { return value * size; }
    ${member}
}`;
        expect(() => inline(source, 'scales.js')).toThrow(
            /Unsupported reference to @inline function #scale/
        );
    });
});

describe('a caller', () => {
    it.each([
        ['scaled(value) { return scale(value, SIZE); }'],
        ['static scaled(value) { return scale(value, SIZE); }'],
        ['get scaled() { return scale(ONE, SIZE); }'],
        ['set scaled(value) { scale(value, SIZE); }'],
        ['constructor(value) { scale(value, SIZE); }'],
        ['#scaled(value) { return scale(value, SIZE); }'],
        ['async *scaled(value) { return scale(value, SIZE); }']
    ] as const)("may be a class's %s, for a function", member => {
        const source = `
/* @inline */
function scale(value, size) { record(value * size); }
export class Scales { ${member} }`;

        const { code } = inline(source, 'scales.js');
        expect(code).toContain('record(');
        expect(code).not.toContain('scale(');
    });

    it.each([
        ['scaled(value) { return this.#scale(value, SIZE); }'],
        ['get scaled() { return this.#scale(ONE, SIZE); }'],
        ['set scaled(value) { this.#scale(value, SIZE); }'],
        ['constructor(value) { this.#scale(value, SIZE); }'],
        ['#scaled(value) { return this.#scale(value, SIZE); }']
    ] as const)("may be the class's %s, for a private method", member => {
        const source = `
export class Scales {
    /* @inline */
    #scale(value, size) { this.record(value * size); }
    ${member}
}`;

        const { code } = inline(source, 'scales.js');
        expect(code).toContain('this.record(');
        expect(code).not.toContain('#scale(');
    });

    it.each([['scales.cjs'], ['scales.cts']] as const)(
        "isn't a method in %s, whose functions may not be strict as a class is",
        id => {
            const source = `
/* @inline */
function scale(value, size) { return value * size; }
class Scales { scaled(value) { return scale(value, SIZE); } }
module.exports = Scales;`;

            expect(() => inline(source, id)).toThrow(
                /Unsupported reference to @inline function scale/
            );
        }
    );
});

describe('a function that @inline marks', () => {
    it.each([
        ['const scale = (value, size) => value * size;', /Expected a function declared/],
        ['class Scales { static #scale() {} }', /Expected a function declared/],
        ['class Scales { scale() {} }', /Expected a function declared/],
        [
            'export default function (value, size) { return value * size; }',
            /Expected a function declared/
        ],
        [
            '/* @noinline */ function scale(value, size) { return value * size; }',
            /cannot be both @inline and @noinline/
        ],
        ['export async function scale(value, size) { return value * size; }', /synchronous body/],
        ['export function scale(value, size = 1) { return value * size; }', /simple parameters/],
        [
            'export function scale(value, size) { return arguments.length * size; }',
            /scale cannot use arguments/
        ],
        ['async function scale(value, size) { return value * size; }', /synchronous body/],
        ['function* scale(value, size) { return value * size; }', /synchronous body/],
        ['function scale(value, size = 1) { return value * size; }', /simple parameters/],
        ['function scale({ value }, size) { return value * size; }', /simple parameters/],
        ['function scale(value, ...size) { return value * size; }', /simple parameters/]
    ] as const)('is rejected as %s', (declaration, error) => {
        const source = `
/* @inline */
${declaration}
export function scaled(value) { return scale(value, SIZE); }`;

        expect(() => inline(source, 'scales.js')).toThrow(error);
    });

    it('is rejected when it forwards to another', () => {
        const source = `
/* @inline */
function scale(value, size) { return value * size; }
/* @inline */
function twice(value, size) { return scale(value, size); }
export function scaled(value) { return twice(value, SIZE); }`;

        expect(() => inline(source, 'scales.js')).toThrow(
            /cannot forward to scale, which is @inline too/
        );
    });

    it('is rejected when a caller drops the value that it returns, whatever its type says', () => {
        const source = `
/* @inline */
function scale(value: number, size: number): void {
    if (value > size) {
        return report(value);
    }
}
export function scaled(value: number): void { scale(value, SIZE); }`;

        expect(() => inline(source, 'scales.ts')).toThrow(
            /Expected a return of scale\(\), which returns a value/
        );
    });

    it('is removed without callers', () => {
        const source = `/* @inline */
function scale(value, size) { return value * size; }
export const SIZE = 4;`;

        expect(inline(source, 'scales.js').code.trim()).toBe(';\nexport const SIZE = 4;');
    });
});

it('reports where in the module an unsafe use is', () => {
    const source = moduleOf('return arguments.length * size;');

    let thrown: unknown;
    try {
        inline(source, 'scales.js');
    } catch (error) {
        thrown = error;
    }
    expect(thrown).toBeInstanceOf(InlineError);
    expect((thrown as InlineError).position).toBe(source.indexOf('arguments'));
});

it("reports a module that doesn't parse", () => {
    expect(() => inline('/* @inline */ function (', 'scales.js')).toThrow(InlineError);
});

describe('references that a copy cannot preserve', () => {
    it.each(['fn! = () => 10', '(fn! as any)++', '[fn!] = []'])(
        'rejects a write through a TypeScript assertion in %s',
        write => {
            const source = `
function original() { return 42; }
/* @inline */ function replace(fn: () => number) { ${write}; }
function replaceLocal() { replace(original); }
export function run() { replaceLocal(); return original(); }`;
            expect(() => inline(source, 'replace.ts')).toThrow(
                /Unsupported use of @inline parameter fn/
            );
        }
    );

    it.each(['<Component />', '<Component.Item />'])(
        'rejects a parameter as the tag in %s',
        tag => {
            const source = `
function A() { return 'A'; }
/* @inline */ function render(Component) { return ${tag}; }
export function run() { return render(A); }`;
            expect(() => inline(source, 'render.tsx')).toThrow(
                /Unsupported use of @inline parameter Component/
            );
        }
    );

    it('rejects a JSX tag that would lose its declaration', () => {
        const source = `
/* @inline */ function Component() { return 'A'; }
export function run() { return <Component />; }`;
        expect(() => inline(source, 'render.jsx')).toThrow(
            /Unsupported reference to @inline function Component/
        );
    });

    it('rejects new.target in a private method copied into a constructor', () => {
        const source = `
class C {
    /* @inline */ #init() { this.created = new.target !== undefined; }
    constructor() { this.#init(); }
}`;
        expect(() => inline(source, 'init.js')).toThrow(/#init cannot use new\.target/);
    });

    it("rejects a free name that would read the class's inner binding", () => {
        const source = `
class C { static method() { return fn(); } }
/* @inline */ function fn() { return C.v; }
const before = C;
C = { v: 3 };
export function run() { return before.method(); }`;
        expect(() => inline(source, 'capture.js')).toThrow(/fn.*class name C/);
    });

    it('rejects a tagged template whose copies would each get a template object', () => {
        const source = `
const tag = strings => strings;
/* @inline */ function shared() { return tag\`hello\`; }
function a() { return shared(); }
function b() { return shared(); }
export function run() { return a() === b(); }`;
        expect(() => inline(source, 'template.js')).toThrow(/shared.*tagged template/);
    });

    it('rejects an argument that would turn indirect eval into direct eval', () => {
        const source = `
/* @inline */ function apply(f) { const localValue = 15; return f('typeof localValue'); }
export function run() { return apply(eval); }`;
        expect(() => inline(source, 'indirect.js')).toThrow(/eval/);
    });

    it.each([
        ['the body', 'with ({ SIZE: 42 }) return x;'],
        ['a nested function', 'return (function () { with ({ SIZE: 42 }) return x; })();']
    ])('rejects with in %s, whose object could take a replaced name', (_, body) => {
        const source = `
const SIZE = 2;
/* @inline */ function helper(x) { ${body} }
function fn() { return helper(SIZE); }
module.exports.run = fn;`;
        expect(() => inline(source, 'with.cjs')).toThrow(/helper cannot use with/);
    });

    it('rejects direct eval that could name a removed declaration', () => {
        const source = `
/* @inline */ function f() { return 1; }
export function run() { return eval('f()'); }`;
        expect(() => inline(source, 'direct.js')).toThrow(/eval/);
    });

    it('rejects a module var declared in a block', () => {
        const source = `
if (true) { var N = 2; }
function update() { N = 3; }
/* @inline */ function scale(n) { update(); return n; }
export function run() { return scale(N); }`;
        expect(() => inline(source, 'block.js')).toThrow(/N is declared with let or var/);
    });
});

it('rejects a name that an unused parameter could capture', () => {
    const source = `
init();
const LATE = 123;
const other = 1;
/* @inline */ function read(other, n) { return n; }
export function run() { return read(LATE, other); }`;
    expect(() => inline(source, 'conflict.js')).toThrow(/Conflicting @inline name other/);
});

it('rejects eval in a class that could name a removed private method', () => {
    const source = `
class Reader {
    /* @inline */ #read() { return 1; }
    read() { return this.#read(); }
    run(code) { return eval(code); }
}`;
    expect(() => inline(source, 'reader.js')).toThrow(
        /eval could refer to removed @inline function #read/
    );
});

it.each([
    [
        `/* @inline */
function scale(value: number, size: number): number;
function scale(value: unknown, size: number) { return Number(value) * size; }
export function scaled(value: number) { return scale(value, SIZE); }`,
        /Expected @inline before the implementation of scale, after its overload signatures/
    ],
    [
        `class Scales {
    /* @inline */
    #scale(value: number, size: number): number;
    #scale(value: unknown, size: number) { return Number(value) * size; }
    scaled(value: number) { return this.#scale(value, SIZE); }
}`,
        /Expected @inline before the implementation of #scale, after its overload signatures/
    ],
    // A method that @inline can't mark gets the error that says so
    [
        `class Scales {
    /* @inline */
    scale(value: number): number;
    scale(value: unknown) { return Number(value); }
}`,
        /Expected a function declared in the module or a private instance method after @inline/
    ]
] as const)('says where @inline goes before an overload signature, in %s', (source, error) => {
    expect(() => inline(source, 'scales.ts')).toThrow(error);
});

it.each([
    ['type Scale = (value: number) => number;'],
    ['export type Scale = (value: number) => number;'],
    ['interface Scale { (value: number): number }'],
    ['export interface Scale { (value: number): number }']
] as const)('leaves a doc comment alone that tags the type %s', declaration => {
    // A documentation tool has a tag of the same name for a type
    const source = `/** @inline */\n${declaration}\nexport const scale: Scale = value => value;`;
    expect(inline(source, 'scales.ts').code).toBe(source);
});

it('rejects a comment before a type that is not a doc comment', () => {
    const source = '/* @inline */\ntype Scale = (value: number) => number;';
    expect(() => inline(source, 'scales.ts')).toThrow(/Expected a function declared in the module/);
});

it('rejects an exported @inline function that forwards to another', () => {
    const source = `
/* @inline */
function scale(value, size) { return value * size; }
/* @inline */
export function scaled(value) { return scale(value, SIZE); }`;
    expect(() => inline(source, 'scales.js')).toThrow(
        /cannot forward to scale, which is @inline too/
    );
});

describe('a function that @noinline marks', () => {
    it.each([
        ['const keep = value => value;'],
        ['const keep = function (value) { return value; };'],
        ['class Kept { keep(value) { return value; } }'],
        ['class Kept { #keep(value) { return value; } }'],
        ['class Kept { static keep(value) { return value; } }'],
        ['export default function (value) { return value; }'],
        ['declare function keep(value: string): string;'],
        ['const kept = 1;']
    ] as const)('is rejected as %s', declaration => {
        const marked = declaration.replace(/(keep\(|#keep\(|static keep\()/, '/* @noinline */ $1');
        const source = marked === declaration ? `/* @noinline */\n${declaration}` : marked;

        expect(() => inline(source, 'kept.ts')).toThrow(
            /Expected a function declared in the module after @noinline/
        );
    });

    it.each([
        [
            'function keep(value: string): string;',
            'function keep(value: unknown) { return value; }'
        ],
        [
            'export function keep(value: string): string;',
            'export function keep(value: unknown) { return value; }'
        ]
    ] as const)(
        'says where it goes before the overload signature %s',
        (signature, implementation) => {
            const before = `/* @noinline */\n${signature}\n${implementation}`;
            expect(() => inline(before, 'kept.ts')).toThrow(
                /Expected @noinline before the implementation of keep, after its overload signatures/
            );

            const after = `${signature}\n/* @noinline */\n${implementation}`;
            expect(inline(after, 'kept.ts').code).toContain('"inline-functions:noinline";');
        }
    );

    it.each([
        ['const keep = (value) => value;'],
        ['class Kept { keep(value) { return value; } }']
    ] as const)('is rejected in a doc comment too, before %s', declaration => {
        expect(() => inline(`/** @noinline */\n${declaration}`, 'kept.ts')).toThrow(
            /Expected a function declared in the module after @noinline/
        );
    });

    it('is rejected inside another function', () => {
        const source = `
export function outer(value) {
    /* @noinline */
    function keep(inner) { return inner; }
    return keep(value);
}`;
        expect(() => inline(source, 'kept.js')).toThrow(/Expected a function declared/);
    });

    it.each([
        ['/* @noinline */ /* @inline */'],
        ['// @inline\n// @noinline\n'],
        ['/* @noinline */ /* @noinline */']
    ] as const)('is rejected with the marks %s', marks => {
        const source = `${marks} function keep(value) { return value; }`;
        expect(() => inline(source, 'kept.js')).toThrow(/cannot be both @inline and @noinline/);
    });
});
