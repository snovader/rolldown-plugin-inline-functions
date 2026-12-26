import { describe, expect, it } from 'hypotes';
import { inlineChunk } from '#source/chunk';
import { InlineError } from '#source/errors';
import { expectSameChunkBehavior } from '#test/modules';

const INLINE = '"inline-functions:inline";';
const NOINLINE = '"inline-functions:noinline";';

/** A chunk with a `@noinline` function, and `rest` after it */
function keptChunk(rest: string): string {
    return `function keep(value) {
\t${NOINLINE}
\treturn value + 1;
}
${rest}`;
}

/** A chunk with an exported `@inline` function, and `rest` after it */
function scaledChunk(rest: string): string {
    return `const OFFSET = 1;
function scale(value, size) {
\t${INLINE}
\treturn (value + OFFSET) * size;
}
${rest}`;
}

function transformed(code: string, esm = true): string {
    return inlineChunk(code, 'chunk.js', { esm })!.code;
}

it('leaves a chunk alone that has no marked function', () => {
    const code = 'const text = "inline-functions:noinline";\nexport { text };';
    expect(inlineChunk(code, 'chunk.js', { esm: true })).toBeUndefined();
});

describe('a call of a @noinline function', () => {
    it.each([
        ['return keep(value) * 2;', 'return /* @__NOINLINE__ */ keep(value) * 2;'],
        ['return other(keep(value));', 'return other(/* @__NOINLINE__ */ keep(value));'],
        [
            'if (!keep(value)) throw keep(1);',
            'if (!/* @__NOINLINE__ */ keep(value)) throw /* @__NOINLINE__ */ keep(1);'
        ],
        ['return keep(value).length;', 'return /* @__NOINLINE__ */ keep(value).length;'],
        ['return keep?.(value);', 'return /* @__NOINLINE__ */ keep?.(value);'],
        ['return () => keep(value);', 'return () => /* @__NOINLINE__ */ keep(value);'],
        ['keep(value);', '/* @__NOINLINE__ */ keep(value);'],
        ['if (value) keep(value);', 'if (value) /* @__NOINLINE__ */ keep(value);'],
        // SWC takes a comment after a statement on its line for that statement's
        ['other(); keep(value);', 'other(); (/* @__NOINLINE__ */ keep(value));'],
        ['{ other(); } keep(value);', '{ other(); } (/* @__NOINLINE__ */ keep(value));']
    ] as const)('gets the comment in %s', (body, annotated) => {
        const code = transformed(keptChunk(`function use(value) { ${body} }\nexport { use };`));

        expect(code).toContain(`function use(value) { ${annotated} }`);
        expect(code).not.toContain('inline-functions');
    });

    it.each([
        ['return new keep(value);'],
        ['return keep.call(null, value);'],
        ['return [value].map(keep);'],
        ['return value.keep(value);'],
        ['return keep`text`;']
    ] as const)("isn't one in %s, which stays as it is", body => {
        const use = `function use(value) { ${body} }`;
        const code = transformed(keptChunk(`${use}\nfunction called() { return keep(1); }`));

        expect(code).toContain(use);
    });

    it('keeps the comment that it already has, in either form', () => {
        const code = transformed(
            keptChunk(
                'function use(value) { return /* @__NOINLINE__ */ keep(value) + /*#__NOINLINE__*/ keep(1); }'
            )
        );
        expect(code.match(/NOINLINE/g)).toHaveLength(2);
    });

    it('gets the comment under a local of the same name too, which changes nothing', () => {
        const code = transformed(keptChunk('function use(keep) { return keep(1); }'));
        expect(code).toContain('return /* @__NOINLINE__ */ keep(1);');
    });

    it('gets the comment inside a wrapper, as a format other than ES has', () => {
        const code = transformed(
            `(function () {\n${keptChunk('function use(value) { return keep(value); }')}\n})();`,
            false
        );
        expect(code).toContain('return /* @__NOINLINE__ */ keep(value);');
        expect(code).not.toContain('inline-functions');
    });

    it('removes the carrier with its line, and keeps a directive before it', () => {
        const code = transformed(
            'function keep(value) {\n\t"use strict";\n\t"inline-functions:noinline";\n\treturn value;\n}\nkeep(1);'
        );
        expect(code).toBe(
            'function keep(value) {\n\t"use strict";\n\treturn value;\n}\n/* @__NOINLINE__ */ keep(1);'
        );
    });

    it('runs as the chunk did without the comments', async () => {
        const code = await expectSameChunkBehavior(
            keptChunk(`const log = [];
function use(value) { keep(value); log.push(keep(value)); return keep(keep(value)); }
export { log, use };`),
            [
                ['use', 1],
                ['use', 'text']
            ]
        );
        expect(code.match(/@__NOINLINE__/g)).toHaveLength(4);
    });
});

describe('a @noinline function that is never called by its name', () => {
    it.each([
        ['export { keep };'],
        ['const alias = keep;\nexport function use(value) { return alias(value); }'],
        ['export function use(value) { return new keep(value); }']
    ] as const)('is reported for %s', rest => {
        const { uncalled, code } = inlineChunk(keptChunk(rest), 'chunk.js', { esm: true })!;

        expect(uncalled).toStrictEqual(['keep']);
        expect(code).not.toContain('inline-functions');
    });

    it("isn't reported when it's called", () => {
        const { uncalled } = inlineChunk(keptChunk('keep(1);'), 'chunk.js', { esm: true })!;
        expect(uncalled).toStrictEqual([]);
    });
});

describe('an exported @inline function', () => {
    it("is copied into a function and into a class's method, and removed with its lines", () => {
        const code = transformed(
            scaledChunk(`function doubled(value) {
\treturn scale(value, 2);
}
var Scales = class {
\ttripled(value) {
\t\treturn scale(value, TRIPLE);
\t}
};
const TRIPLE = 3;
export { Scales, doubled };`)
        );

        expect(code).toBe(`const OFFSET = 1;
function doubled(value) {
\treturn (value + OFFSET) * 2;
}
var Scales = class {
\ttripled(value) {
 const size = TRIPLE;
\treturn (value + OFFSET) * size;
}
};
const TRIPLE = 3;
export { Scales, doubled };`);
    });

    it.each([
        ['-2', 'return size ** value;', 'return (-2) ** value;'],
        ['2', 'return size.toFixed(value);', 'return (2).toFixed(value);'],
        ['2n', 'return size.toString(value);', 'return (2n).toString(value);'],
        ['2', 'return size[value];', 'return (2)[value];'],
        ['"text"', 'size; return value;', '("text"); return value;'],
        ['"text"', 'return size.length + value;', 'return "text".length + value;'],
        ['true', 'return size ? value : -value;', 'return true ? value : -value;'],
        ['null', 'return size ?? value;', 'return null ?? value;'],
        ['"not a name"', 'return value[size]();', 'return value["not a name"]();'],
        ['"name"', 'return value[size]();', 'return value.name();'],
        ['"name"', 'return value[size];', 'return value["name"];']
    ] as const)('reads the literal %s in %s', (literal, body, expanded) => {
        const code = transformed(`function scale(value, size) {
\t${INLINE}
\t${body}
}
function scaled(value) { return scale(value, ${literal}); }
export { scaled };`);

        expect(code).toContain(expanded);
    });

    it.each([
        ['/x/', /must be an identifier or a literal/],
        ['[1]', /must be an identifier or a literal/],
        ['-SIZE', /must be an identifier or a literal/],
        ['!0', /must be an identifier or a literal/],
        ['`text`', /must be an identifier or a literal/]
    ] as const)('is rejected for the argument %s', (argument, error) => {
        const code = scaledChunk(`function scaled(value) { return scale(value, ${argument}); }`);
        expect(() => transformed(code)).toThrow(error);
    });

    it('is rejected where a literal would be assigned to', () => {
        const code = `function scale(value, size) {\n\t${INLINE}\n\tsize += value;\n\treturn size;\n}
function scaled(value) { return scale(value, 2); }`;
        expect(() => transformed(code)).toThrow(/Unsupported use of @inline parameter size/);
    });

    it.each([
        ['export { scale };'],
        ['export { scale as s };'],
        ['export default scale;']
    ] as const)('is rejected in a chunk that exports it, in %s', rest => {
        expect(() => transformed(scaledChunk(rest))).toThrow(
            /Unsupported reference to @inline function scale: its chunk exports it/
        );
    });

    it.each([
        ['function other(value) { return scale(value, 2) + 1; }'],
        ['var Other = class { static { scale(1, 2); } };'],
        ['var other = () => class { scaled(value) { return scale(value, 2); } };']
    ] as const)('is rejected for the reference in %s', rest => {
        expect(() => transformed(scaledChunk(rest))).toThrow(
            /Unsupported reference to @inline function scale: it can only be called as the whole body of a function or method of its chunk/
        );
    });

    it('is rejected in a chunk that exports it where it declares it', () => {
        const code = `export function scale(value, size) {\n\t${INLINE}\n\treturn value * size;\n}`;
        expect(() => transformed(code)).toThrow(/its chunk exports it/);
    });

    it.each([
        [
            'in a format other than ES',
            scaledChunk('function scaled(value) { return scale(value, 2); }'),
            false
        ],
        [
            'inside a wrapper',
            `var init = wrap(() => {\n${scaledChunk('function scaled(value) { return scale(value, 2); }')}\n});`,
            true
        ]
    ] as const)('is rejected %s', (_, code, esm) => {
        expect(() => transformed(code, esm)).toThrow(
            /scale can only be inlined at the top level of a chunk of format "es"/
        );
    });

    it('is rejected where the chunk has it as an expression', () => {
        const code = `var scale = function (value, size) {\n\t${INLINE}\n\treturn value * size;\n};`;
        expect(() => transformed(code)).toThrow(/Expected a function declaration/);
    });

    it('is copied into a @noinline function, whose calls get the comment', async () => {
        const code = await expectSameChunkBehavior(
            scaledChunk(`function doubled(value) {
\t${NOINLINE}
\treturn scale(value, 2);
}
function use(value) { return doubled(value) + 1; }
export { use };`),
            [['use', 3]]
        );

        expect(code).toContain('function doubled(value) {\n\treturn (value + OFFSET) * 2;\n}');
        expect(code).toContain('return /* @__NOINLINE__ */ doubled(value) + 1;');
        expect(code).not.toContain('inline-functions');
    });

    it('takes a class for an argument, which Rolldown declares with var', async () => {
        const code = await expectSameChunkBehavior(
            `var Box = class { constructor(value) { this.value = value; } };
function make(value, type) {
\t${INLINE}
\treturn new type(value).value;
}
function boxed(value) { return make(value, Box); }
export { boxed };`,
            [['boxed', 3]]
        );
        expect(code).toContain('const type = Box;');
    });

    it('is rejected for an argument that the chunk declares with var or let', () => {
        const code = scaledChunk(
            'var SIZE = 2;\nfunction scaled(value) { return scale(value, SIZE); }'
        );
        expect(() => transformed(code)).toThrow(/SIZE is declared with let or var/);
    });

    it.each([
        ['function each(list, scale) { return list.map(item => scale(item)); }'],
        ['const each = (list, { scale }) => list.map(scale);'],
        ['const each = (list, [scale = 1]) => list.map(item => item * scale);'],
        ['function each(list) { var scale = list.length; return scale; }'],
        ['function each(list) { for (const scale of list) return scale; }'],
        ['function each(list) { for (let scale = 0; scale < 1; scale++) return list[scale]; }'],
        ['function each(list) { if (list) { let scale = 1; return scale; } }'],
        ['function each(list) { function scale() {} return scale(list); }'],
        ['function each(list) { class scale {} return new scale(list); }'],
        ['function each(list) { try { return list(); } catch (scale) { return scale; } }'],
        ['function each(list) { switch (list) { case 1: { const scale = 2; return scale; } } }'],
        ['const each = function scale(list) { return list ? scale(null) : 0; };'],
        ['var Each = class scale { static of(list) { return new scale(list); } };'],
        ['var Each = class { static { var scale = 1; this.scale = scale; } };'],
        ['function each(list) { return { scale: list, list: list.scale }; }']
    ] as const)('leaves a local of its name alone, in %s', async rest => {
        const code = await expectSameChunkBehavior(
            scaledChunk(
                `${rest}\nfunction scaled(value) { return scale(value, 2); }\nexport { scaled };`
            ),
            [['scaled', 3]]
        );

        expect(code).toContain(rest);
        expect(code).toContain('return (value + OFFSET) * 2;');
    });

    it.each([
        // A parameter doesn't reach the function's own name, or its siblings
        ['function each(scale) { return scale; }\nconst other = scale;'],
        // A block's local doesn't reach what's after the block
        ['function each(list) { { let scale = 1; } return scale(list, 2) + 1; }'],
        ['function each(list) { for (const scale of list) {} return scale(list, 2) + 1; }'],
        // A parameter's default is read before the body's var is there
        ['function each(list = scale(1, 2)) { var scale = list; return scale; }'],
        // A static block's var is its own
        ['var Each = class { static { var scale = 1; } static of() { return scale(1, 2) + 1; } };'],
        ['function each(list) { switch (list) { case 1: let scale; default: return scale; } }'],
        ['var scale$1 = scale;']
    ] as const)('is rejected for a reference out of the reach of a local, in %s', rest => {
        const code = scaledChunk(`${rest}\nfunction scaled(value) { return scale(value, 2); }`);
        expect(() => transformed(code)).toThrow(/Unsupported reference to @inline function scale/);
    });

    it.each([
        ['function each(scale, size) { return scale(scale, size); }'],
        ['function each(list, scale = String) { return scale(list); }'],
        ['var Each = class scale { of(value, size) { return scale(value, size); } };'],
        ['var Each = class { of(value, { scale }) { return scale(value, 2); } };']
    ] as const)(
        'leaves a function alone whose whole body calls a local of its name, in %s',
        rest => {
            const code = transformed(
                scaledChunk(`${rest}\nfunction scaled(value) { return scale(value, 2); }`)
            );

            expect(code).toContain(rest);
            expect(code).toContain('return (value + OFFSET) * 2;');
        }
    );

    it.each([
        ['const root = (0, eval)("this");'],
        ['const run = eval;'],
        ['function run(code) { return globalThis.eval(code); }']
    ] as const)('is copied in a chunk that only passes eval on, in %s', rest => {
        const code = transformed(
            scaledChunk(`${rest}\nfunction scaled(value) { return scale(value, 2); }`)
        );
        expect(code).toContain('return (value + OFFSET) * 2;');
    });

    it.each([
        ['function run(code) { return eval(code); }'],
        ['function run(code) { return (eval)(code); }']
    ] as const)('is rejected in a chunk that calls eval by its name, in %s', rest => {
        const code = scaledChunk(`${rest}\nfunction scaled(value) { return scale(value, 2); }`);
        expect(() => transformed(code)).toThrow(
            /eval could refer to removed @inline function scale/
        );
    });

    it('is rejected when it forwards to another', () => {
        const code = scaledChunk(`function twice(value, size) {
\t${INLINE}
\treturn scale(value, size);
}
function scaled(value) { return twice(value, 2); }`);
        expect(() => transformed(code)).toThrow(/cannot forward to scale, which is @inline too/);
    });

    it('has the comment in each copy before a call of a @noinline function', async () => {
        const code = await expectSameChunkBehavior(
            `const log = [];
function keep(value) {
\t${NOINLINE}
\tlog.push(value);
\treturn value + 1;
}
function scale(value, size, round) {
\t"use strict";
\t${INLINE}
\tkeep(size);
\treturn round(keep(value) * size);
}
const floor = Math.floor;
function doubled(value) { return scale(value, 2, floor); }
function halved(value) { return scale(value, .5, floor); }
export { doubled, halved, log };`,
            [
                ['doubled', 2.5],
                ['halved', 5]
            ]
        );

        expect(code).not.toContain('scale');
        expect(code).not.toContain('inline-functions');
        expect(code.match(/^\s*\/\* @__NOINLINE__ \*\/ keep\(/gm)).toHaveLength(2);
        expect(code.match(/round\(\/\* @__NOINLINE__ \*\/ keep\(value\)/g)).toHaveLength(2);
    });

    it('reads an argument where the body used the parameter where checkInitialized is false', () => {
        const code = inlineChunk(
            scaledChunk(
                'function tripled(value) { return scale(value, TRIPLE); }\nconst TRIPLE = 3;'
            ),
            'chunk.js',
            { esm: true, checkInitialized: false }
        )!.code;
        expect(code).toContain('return (value + OFFSET) * TRIPLE;');
    });
});

it("reports a chunk that doesn't parse", () => {
    expect(() => transformed('function keep( { "inline-functions:noinline"; }')).toThrow(
        InlineError
    );
});
