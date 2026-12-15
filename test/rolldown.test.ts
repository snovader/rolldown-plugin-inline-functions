import { fileURLToPath } from 'node:url';
import { expect, it } from 'hypotes';
import { rolldown } from 'rolldown';
import { inlineFunctions } from 'rolldown-plugin-inline-functions';

const SCALES = fileURLToPath(new URL('fixtures/scales.ts', import.meta.url));

interface Scales {
    doubled: (value: number) => number;
    tripled: (value: number) => number;
}

/** The code of the bundle that rolldown builds from `input` with the plugin */
async function bundle(input: string): Promise<string> {
    const build = await rolldown({ input, plugins: [inlineFunctions()] });
    try {
        const { output } = await build.generate({ format: 'esm' });
        return output[0].code;
    } finally {
        await build.close();
    }
}

it('inlines an annotated function in a build, which behaves as its source', async () => {
    const code = await bundle(SCALES);
    expect(code).not.toContain('scaled');

    const scales = (await import(`data:text/javascript,${encodeURIComponent(code)}`)) as Scales;
    expect(scales.doubled(4)).toBe(8);
    expect(scales.tripled(4)).toBe(12);
});
