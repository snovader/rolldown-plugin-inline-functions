import { describe, expect, it } from 'hypotes';
import { inline } from '#source/inline';
import { expectSameBehavior } from '#test/modules';

const WRITER = `
/* @inline */
function write(bytes, values, ArrayType): void {
    // ArrayType constructs the view
    new ArrayType(bytes.buffer).set(values);
}
`;

it('specializes a local function for each caller and leaves other text alone', () => {
    const source = `${WRITER}
export function a(bytes, values) { write(bytes, values, Uint16Array); }
export function b(bytes, values) { write(bytes, values, Float32Array); }`;

    const output = inline(source, 'writers.ts').code;
    expect(output).toContain('new Uint16Array(bytes.buffer).set(values)');
    expect(output).toContain('new Float32Array(bytes.buffer).set(values)');
    expect(output).toContain('// ArrayType constructs the view');
    expect(output).not.toContain('write(');
});

it('preserves Unicode before the helper and inside the copied body', () => {
    const source = `const prefix = '𝄞';
/* @inline */
function label(value, format) { return prefix + '音' + format(value); }
function a(value) { return label(value, String); }`;

    expect(inline(source, 'labels.ts').code).toBe(`const prefix = '𝄞';
;
function a(value) { return prefix + '音' + String(value); }`);
});

it('limits a private helper to its declaring class', () => {
    const source = `
class A {
    /* @inline */
    #read(index, width) { return index * width; }
    get(index) { return this.#read(index, SIZE); }
}
class B {
    #read(index) { return index; }
    get(index) { return this.#read(index); }
}`;

    const output = inline(source, 'readers.ts').code;
    expect(output).toContain('get(index) { this.#inlineBrand; return index * SIZE; }');
    expect(output).toContain('get(index) { return this.#read(index); }');
});

it('specializes method calls on their receivers, preserving optional access', () => {
    const source = `
class Reader {
    /* @inline */
    #read(position, method, size) {
        return this.view[method](position) + this.other?.[method](position + size);
    }
    byte(position) { return this.#read(position, 'getInt8', BYTE); }
    word(position) { return this.#read(position, 'getUint16', WORD); }
}`;

    const output = inline(source, 'reader.ts').code;
    expect(output).toContain('this.view.getInt8(position) + this.other?.getInt8(position + BYTE)');
    expect(output).toContain(
        'this.view.getUint16(position) + this.other?.getUint16(position + WORD)'
    );
    expect(output).not.toContain('#read');
});

it('keeps the method access separate from a numeric literal', () => {
    const source = `
/* @inline */
function format(method) { return 1[method](); }
function a() { return format('toString'); }`;

    expect(inline(source, 'numbers.ts').code).toContain('return 1 .toString();');
});

it('reads a constant where a computed member used the parameter', () => {
    const source = `
/* @inline */
function invoke(view, method) { return view[method](); }
function a(view) { return invoke(view, METHOD); }`;

    expect(inline(source, 'reader.ts').code).toContain('return view[METHOD]();');
});

it.each([
    ['view[method]()', "'not-a-name'", /Invalid @inline method name/],
    ['view[method]', "'read'", /Unsupported use/],
    ['method(view)', "'read'", /Unsupported use/],
    ['view[method](method)', "'read'", /Unsupported use/]
] as const)('rejects unsafe method specialization of %s with %s', (body, arg, error) => {
    const source = `
/* @inline */
function invoke(view, method) { return ${body}; }
function a(view) { return invoke(view, ${arg}); }`;

    expect(() => inline(source, 'reader.ts')).toThrow(error);
});

it('specializes the store and position increment of a setter', () => {
    const source = `
class Writer {
    /* @inline */
    #put(value, store, size): void { store(value); this.position += size; }
    byte(value) { this.#put(value, storeByte, BYTE); }
    word(value) { this.#put(value, storeWord, WORD); }
}`;

    const output = inline(source, 'writer.ts').code;
    expect(output).toContain(
        'byte(value) { this.#inlineBrand; storeByte(value); this.position += BYTE; }'
    );
    expect(output).toContain(
        'word(value) { this.#inlineBrand; storeWord(value); this.position += WORD; }'
    );
    expect(output).not.toContain('#put');
});

it('rejects assignments to a substituted parameter', () => {
    const source = `
/* @inline */
function add(value, size): void { size += value; }
function a(value) { add(value, SIZE); }`;

    expect(() => inline(source, 'writer.ts')).toThrow(/Unsupported use of @inline parameter size/);
});

it.each([
    ['write(bytes, values, constructorOf(values))', /must be an identifier/],
    ['write(values, bytes, Uint16Array)', /forwarded unchanged/],
    ['write(bytes, values)', /argument for each/],
    ['write(bytes, values, bytes)', /Conflicting @inline name/],
    ['return write', /Unsupported reference/],
    ['if (values.length) write(bytes, values, Uint16Array)', /Unsupported reference/]
] as const)('rejects an unsafe use of the helper in %s', (body, error) => {
    const source = `${WRITER} function a(bytes, values) { ${body}; }`;
    expect(() => inline(source, 'writers.ts')).toThrow(error);
});

it('takes a line comment as the marker, and removes it with the function', () => {
    const source = `// @inline
function scale(value, size) { return value * size; }
export function scaled(value) { return scale(value, SIZE); }`;

    expect(inline(source, 'scales.js').code.trim()).toBe(
        ';\nexport function scaled(value) { return value * SIZE; }'
    );
});

it('preserves a directive before capturing an argument', () => {
    const source = `
/* @inline */ function read(value) {
    "use strict"
    return () => value;
}
function wrapper() { return read(LATE); }
init();
const LATE = 123;`;
    expect(inline(source, 'late.cjs').code).toContain('"use strict"; const value = LATE;');
});

it.each(['enum LATE { A }', 'namespace LATE { export const a = 1; }'])(
    'reads at the call a name that %s declares',
    declaration => {
        const source = `
/* @inline */ function read(value: unknown) { return () => value; }
function wrapper() { return read(LATE); }
${declaration}`;
        expect(inline(source, 'late.ts').code).toContain('{ const value = LATE; return');
    }
);

describe('an imported argument', () => {
    const source = `import { SIZE, storeWord } from './words.js';
/* @inline */
function put(bytes, value, store, size) { store(bytes, value); return size; }
export function word(bytes, value) { return put(bytes, value, storeWord, SIZE); }`;

    it('is read into a constant at the call', () => {
        expect(inline(source, 'words.js').code).toContain(
            'word(bytes, value) { const store = storeWord; const size = SIZE; store(bytes, value); return size; }'
        );
    });

    it('is captured where the body uses the parameter nowhere, even where checkInitialized is false', () => {
        const unused = source.replace('return size;', 'return 0;');
        expect(inline(unused, 'words.js', { checkInitialized: false }).code).toContain(
            'word(bytes, value) { const size = SIZE; storeWord(bytes, value); return 0; }'
        );
    });

    it('is read where the body used the parameter where checkInitialized is false', () => {
        expect(inline(source, 'words.js', { checkInitialized: false }).code).toContain(
            'word(bytes, value) { storeWord(bytes, value); return SIZE; }'
        );
    });
});

describe("a private method's receiver check", () => {
    const READER = `
class Reader {
    view;
    #count = 0;
    #size(position) { return position; }
    get #width() { return 2; }
    /* @inline */
    #read(position, width) { BODY }
    word(position) { return this.#read(position, WORD); }
}`;

    it.each([
        ['a private method', 'return this.#size(position) * width;'],
        [
            'a private method that Rolldown may drop',
            '/* @__PURE__ */ this.#size(position); return width;'
        ],
        ['an accessor', 'const size = this.#width; return size * width;'],
        ['an optional private method', 'return this?.#size(position) ?? width;'],
        ['a field', 'return this.#count + width;']
    ])('reads the brand even where the body reads %s first', (_, body) => {
        const output = inline(READER.replace('BODY', body), 'reader.js').code;
        expect(output).toContain('word(position) { this.#inlineBrand; ');
        expect(output).toContain(';#inlineBrand() {}');
    });

    it('reads the brand before an argument that the call read first', () => {
        const source = `${READER.replace('BODY', 'return this.#size(position) * width;')}
const WORD = Math.max(2);`;
        expect(inline(source, 'reader.js').code).toContain(
            'word(position) { this.#inlineBrand; const width = WORD; return this.#size(position) * width; }'
        );
    });

    it('is left out, with the brand, where checkReceiver is false', () => {
        const source = READER.replace('BODY', 'return this.view.getInt16(position) * width;');
        const output = inline(source, 'reader.js', { checkReceiver: false }).code;
        expect(output).toContain('word(position) { return this.view.getInt16(position) * WORD; }');
        expect(output).not.toContain('#inlineBrand');
    });
});

describe('a function whose mark is applied in the chunk', () => {
    it('gets a directive for an exported @inline function, which stays', () => {
        const source = `const OFFSET = 1;
/* @inline */
export function scale(value, size) { return (value + OFFSET) * size; }
export function scaled(value) { return scale(value, SIZE); }`;

        expect(inline(source, 'scales.js').code).toBe(`const OFFSET = 1;
export function scale(value, size) { "inline-functions:inline"; return (value + OFFSET) * size; }
export function scaled(value) { return scale(value, SIZE); }`);
    });

    it.each([
        ['function keep(value) {', 'function keep(value) { "inline-functions:noinline";'],
        [
            'export function keep(value) {',
            'export function keep(value) { "inline-functions:noinline";'
        ],
        [
            'export default function keep(value) {',
            'export default function keep(value) { "inline-functions:noinline";'
        ],
        [
            'function keep(value) { "use strict"',
            'function keep(value) { "use strict"; "inline-functions:noinline";'
        ],
        [
            "function keep(value) { 'use strict'; 'other';",
            "function keep(value) { 'use strict'; 'other'; \"inline-functions:noinline\";"
        ]
    ])('gets a directive for a @noinline function, in %s', (declaration, carried) => {
        const source = `// @noinline\n${declaration}\n    return value;\n}\nkeep(1);`;
        expect(inline(source, 'kept.js').code).toBe(`${carried}\n    return value;\n}\nkeep(1);`);
    });

    it('reads a mark in a doc comment that says nothing else', () => {
        const source = `/** @inline */
function scale(value, size) { return value * size; }
/**
 * @noinline
 */
export function scaled(value) { return scale(value, SIZE); }`;

        expect(inline(source, 'scales.js').code).toBe(`;
export function scaled(value) { "inline-functions:noinline"; return value * SIZE; }`);
    });

    it('leaves the calls of a @noinline function to the chunk', () => {
        const source = `/* @noinline */
function keep(value: number): number { return value; }
export const kept = keep(1);`;
        expect(inline(source, 'kept.ts').code).toContain('export const kept = keep(1);');
    });

    it.each([
        ['function doubled(value) {'],
        ['export function doubled(value) {'],
        ['export default function doubled(value) {']
    ])('gets the directive in the copy that replaces its body, in %s', async declaration => {
        const source = `const log = [];
const TWO = 2;
/* @inline */
function scale(value, size) { "use strict"; log.push(value); return value * size; }
/* @noinline */
${declaration} return scale(value, TWO); }
export function use(value) { return doubled(value) + 1; }
export { log };`;

        const code = await expectSameBehavior(source, [
            ['use', 3],
            ['use', 'text']
        ]);
        expect(code).toContain(
            `${declaration} "use strict"; "inline-functions:noinline"; const size = TWO; log.push(value); return value * size; }`
        );
        expect(code.match(/inline-functions/g)).toHaveLength(1);
    });

    it('copies a module function into a caller that is the default export', () => {
        const source = `/* @inline */
function scale(value, size) { return value * size; }
export default function scaled(value) { return scale(value, SIZE); }`;
        expect(inline(source, 'scales.js').code).toContain(
            'export default function scaled(value) { return value * SIZE; }'
        );
    });
});
