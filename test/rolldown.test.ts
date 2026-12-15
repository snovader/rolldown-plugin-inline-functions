import { SourceMap } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'hypotes';
import { rolldown, type InputOptions, type OutputChunk } from 'rolldown';
import {
    inlineFunctions,
    InlineError,
    type InlineFunctionsOptions
} from 'rolldown-plugin-inline-functions';
import { load } from '#test/modules';

const SCALES = fileURLToPath(new URL('fixtures/scales.ts', import.meta.url));
const PLAIN = fileURLToPath(new URL('fixtures/plain.ts', import.meta.url));
const USES_ARGUMENTS = fileURLToPath(new URL('fixtures/uses-arguments.ts', import.meta.url));
const READER = fileURLToPath(new URL('fixtures/reader.ts', import.meta.url));
const LATE = fileURLToPath(new URL('fixtures/late.ts', import.meta.url));
const COUNTED = fileURLToPath(new URL('fixtures/counted.ts', import.meta.url));
const CHECKED = fileURLToPath(new URL('fixtures/checked.ts', import.meta.url));
const UNUSED_ARGUMENT = fileURLToPath(new URL('fixtures/unused-argument.ts', import.meta.url));

/** The bundle that rolldown builds from `input` with the plugin, and `others` */
async function bundle(
    input: string,
    options?: InlineFunctionsOptions,
    others?: InputOptions
): Promise<OutputChunk> {
    const build = await rolldown({ ...others, input, plugins: [inlineFunctions(options)] });
    try {
        // The map without the comment that names its file, which Node
        // 24.13.1 fails to resolve from the `data:` URL that a test loads the
        // code by
        const { output } = await build.generate({ format: 'esm', sourcemap: 'hidden' });
        return output[0];
    } finally {
        await build.close();
    }
}

it('inlines an annotated function in a build, which behaves as its source', async () => {
    const { code } = await bundle(SCALES);
    expect(code).not.toContain('scaled');

    const scales = await load(code);
    expect((scales.doubled as (value: number) => number)(4)).toBe(8);
    expect((scales.tripled as (value: number) => number)(4)).toBe(12);
});

it("maps the bundle's copies of a function to the function in its source", async () => {
    const { code, map } = await bundle(SCALES);
    const lines = code.split('\n');
    const line = lines.findIndex(text => text.includes('value * DOUBLE'));
    expect(line).toBeGreaterThanOrEqual(0);

    const entry = new SourceMap({
        file: '',
        sourceRoot: '',
        version: 3,
        sources: map!.sources,
        sourcesContent: map!.sourcesContent,
        names: map!.names,
        mappings: map!.mappings
    }).findEntry(line, lines[line].indexOf('value * DOUBLE'));
    expect((entry as { originalSource: string }).originalSource).toMatch(/scales\.ts$/);
    // `return value * factor;`, in `scaled()`
    expect(entry).toHaveProperty('originalLine', 5);
    expect(entry).toHaveProperty('originalColumn', 11);
});

it.each<[string, InlineFunctionsOptions]>([
    ['excluded', { exclude: /fixtures\/scales/ }],
    ['excluded by a glob', { exclude: '**/fixtures/**' }],
    ['not included', { include: /\.js$/ }],
    ['not included by a glob', { include: ['**/source/**'] }]
])('leaves a module alone that is %s', async (_, options) => {
    const { code } = await bundle(SCALES, options);
    expect(code).toContain('function scaled');
});

it.each<[string, InlineFunctionsOptions]>([
    ['included', { include: /fixtures\/.*\.ts$/ }],
    ['included by a glob', { include: '**/fixtures/*.ts' }],
    ['not excluded', { exclude: [/\.js$/, '**/source/**'] }]
])('inlines in a module that is %s', async (_, options) => {
    const { code } = await bundle(SCALES, options);
    expect(code).not.toContain('scaled');
});

it.each<[string, InlineFunctionsOptions, unknown]>([
    ['throws at the call by default', {}, 'threw'],
    ['is read where used where checkInitialized is false', { checkInitialized: false }, 123]
])('an argument that is uninitialized at the call %s, in a bundle', async (_, options, result) => {
    const { code } = await bundle(LATE, options);
    expect(code).not.toContain('later(');

    const { run } = (await load(code)) as { run: () => unknown };
    expect(run()).toBe(result);
});

it.each<[string, InlineFunctionsOptions, number]>([
    ['once by default', {}, 1],
    ['at each use where checkInitialized is false', { checkInitialized: false }, 2]
])("reads a CommonJS module's export %s, in a bundle", async (_, options, reads) => {
    const { code } = await bundle(COUNTED, options);
    expect(code).not.toContain('doubled(');

    const counted = (await load(code)) as { twice: () => number; reads: () => number };
    expect(counted.twice()).toBe(4);
    expect(counted.reads()).toBe(reads);
});

it.each<[string, InlineFunctionsOptions]>([
    ['by default', {}],
    ['where checkInitialized is false', { checkInitialized: false }]
])('keeps an import that only an unused parameter reads %s, in a bundle', async (_, options) => {
    // Without verbatimModuleSyntax, TypeScript drops an import that's unused
    const { code } = await bundle(UNUSED_ARGUMENT, options, { tsconfig: false });
    expect(code).not.toContain('logged(');

    const { run } = (await load(code)) as { run: () => number };
    expect(run()).toBe(1);
});

it('checks the receiver where Rolldown drops the call of a private method in the copy', async () => {
    const { code } = await bundle(CHECKED);
    const { Checked } = (await load(code)) as { Checked: new () => { read: () => number } };

    expect(new Checked().read()).toBe(42);
    expect(() => new Proxy(new Checked(), {}).read()).toThrow(TypeError);
});

/** A reader of the bundle that `options` build, through a proxy of one */
async function proxiedReader(options: InlineFunctionsOptions): Promise<[string, () => number]> {
    const { code } = await bundle(READER, options);
    const { Reader } = (await load(code)) as {
        Reader: new (view: DataView) => { getUint16: (position: number) => number };
    };
    const reader = new Proxy(new Reader(new DataView(new Int16Array([-2]).buffer)), {});
    return [code, () => reader.getUint16(0)];
}

it("checks a private method's receiver in each copy, as the call did", async () => {
    const [code, read] = await proxiedReader({});
    expect(code).not.toContain('#read');
    expect(code.match(/this\.#inlineBrand;/g)).toHaveLength(2);
    expect(read).toThrow(TypeError);
});

it('runs a copy for any receiver where checkReceiver is false', async () => {
    const [code, read] = await proxiedReader({ checkReceiver: false });
    expect(code).not.toContain('#read');
    expect(code).not.toContain('#inlineBrand');
    expect(read()).toBe(65534);
});

/** Builds `input` with the plugin, and returns the ids that its hook was called with. */
async function transformedBy(input: string): Promise<string[]> {
    const ids: string[] = [];
    const plugin = inlineFunctions();
    const transform = plugin.transform as {
        handler: (this: unknown, code: string, id: string) => unknown;
    };
    const { handler } = transform;
    transform.handler = function (code, id) {
        ids.push(id);
        return handler.call(this, code, id);
    };

    const build = await rolldown({ input, plugins: [plugin] });
    try {
        await build.generate({ format: 'esm' });
    } finally {
        await build.close();
    }
    return ids;
}

it('is called for a module that mentions @inline, and for no other', async () => {
    // Rolldown filters the others out itself, without a call into JavaScript
    expect(await transformedBy(PLAIN)).toStrictEqual([]);

    const ids = await transformedBy(SCALES);
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(/scales\.ts$/);
});

it('fails the build on an unsafe use, naming the module and the position', async () => {
    const failure = bundle(USES_ARGUMENTS);

    await expect(failure).rejects.toThrow(/@inline function scale cannot use arguments/);
    await expect(failure).rejects.toThrow(/uses-arguments\.ts:5:11/);
});

it("fails with the error itself among the build's errors, with where it is", async () => {
    const failure: unknown = await bundle(USES_ARGUMENTS).catch((error: unknown) => error);
    const [error] = (failure as { errors: unknown[] }).errors;

    expect(error).toBeInstanceOf(InlineError);
    expect(error).toHaveProperty('plugin', 'inline-functions');
    expect(error).toHaveProperty('loc.line', 5);
    expect(error).toHaveProperty('loc.column', 11);
    expect((error as { id: string }).id).toMatch(/uses-arguments\.ts$/);
});
