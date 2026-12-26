import { fileURLToPath } from 'node:url';
import { minify as swc } from '@swc/core';
import { describe, expect, it } from 'hypotes';
import { minify as oxc } from 'oxc-minify';
import { rolldown } from 'rolldown';
import { minify as terser } from 'terser';
import { inlineFunctions, type InlineFunctionsOptions } from 'rolldown-plugin-inline-functions';
import { load } from '#test/modules';

// `readInt32()` calls `assertReadable()` as a statement and `loadInt32()` in
// an expression, once each
const READS = fileURLToPath(new URL('fixtures/cross-module/reads.ts', import.meta.url));

type Minify = (code: string) => Promise<string>;

/** Each minifier with its defaults, for a module */
const MINIFIERS: Array<[string, Minify]> = [
    ['Terser', async code => (await terser(code, { module: true })).code!],
    ['SWC', async code => (await swc(code, { module: true, compress: true, mangle: true })).code],
    ['oxc-minify', async code => (await oxc('reads.js', code, { module: true })).code]
];

async function bundle(options: InlineFunctionsOptions): Promise<string> {
    const build = await rolldown({ input: READS, plugins: [inlineFunctions(options)] });
    try {
        const { output } = await build.generate({ format: 'esm' });
        return output[0].code;
    } finally {
        await build.close();
    }
}

/** How many functions a minified module still declares */
function declarations(code: string): number {
    return code.match(/\bfunction [\w$]+\(/g)?.length ?? 0;
}

describe.each(MINIFIERS)('%s', (_, minify) => {
    it('folds a function with one call into its caller, without the mark', async () => {
        // The plugin leaves the module alone, so the marks are only comments
        const minified = await minify(await bundle({ exclude: /fixtures/ }));
        expect(declarations(minified)).toBeLessThan(3);
    });

    it('keeps each @noinline function out of line', async () => {
        const minified = await minify(await bundle({}));
        expect(declarations(minified)).toBe(3);

        const { readInt32 } = (await load(minified)) as {
            readInt32: (bytes: Uint8Array, offset: number) => number;
        };
        expect(readInt32(new Uint8Array([0, 1, 2, 3, 4]), 1)).toBe(0x04030201);
        expect(() => readInt32(new Uint8Array(4), 1)).toThrow(RangeError);
    });
});
