import { expect } from 'hypotes';
import { inlineChunk } from '#source/chunk';
import { inline } from '#source/inline';

/** What a call did: the value that it returned, or the error that it threw */
export type Outcome = { value: unknown } | { error: string };

/** A call of a module's export, as its name and its arguments */
export type Call = [name: string, ...args: unknown[]];

type Exports = Record<string, unknown>;

let loads = 0;

/** Evaluates `code` as a module of its own, with state of its own. */
export async function load(code: string): Promise<Exports> {
    // A comment that differs makes the URL, and so the module, a new one
    const unique = `${code}\n// ${loads++}`;
    return (await import(
        `data:text/javascript,${encodeURIComponent(unique)}`
    )) as Exports;
}

function outcomeOf(call: () => unknown): Outcome {
    try {
        return { value: call() };
    } catch (error) {
        // V8's message for a TypeError quotes the expression that failed, as
        // `view[method] is not a function`, which the plugin rewrites
        return {
            error: error instanceof TypeError ? 'TypeError' : String(error)
        };
    }
}

/**
 * Runs `calls` in order on a fresh module of `code`. Returns what each did,
 * and the module's export `log`, which a module records its side effects in.
 */
export async function run(
    code: string,
    calls: Call[]
): Promise<{ outcomes: Outcome[]; log: unknown }> {
    const exports = await load(code);
    const outcomes = calls.map(([name, ...args]) =>
        outcomeOf(() =>
            (exports[name] as (...args: unknown[]) => unknown)(...args)
        )
    );
    return { outcomes, log: exports.log };
}

/**
 * Expects the module `source`, in JavaScript, to do the same before and after
 * the plugin transforms it: the same results, errors and side effects for
 * `calls`. Returns the transformed code.
 */
export async function expectSameBehavior(
    source: string,
    calls: Call[]
): Promise<string> {
    const { code } = inline(source, 'module.js');
    expect(await run(code, calls)).toStrictEqual(await run(source, calls));
    return code;
}

/**
 * Expects the chunk `source`, whose marked functions have their carriers, to
 * do the same before and after the plugin applies the marks. A carrier is a
 * directive, which does nothing when the chunk runs as it is. Returns the
 * transformed code.
 */
export async function expectSameChunkBehavior(
    source: string,
    calls: Call[]
): Promise<string> {
    const transformed = inlineChunk(source, 'chunk.js', { esm: true });
    expect(transformed).toBeDefined();

    const { code } = transformed!;
    expect(await run(code, calls)).toStrictEqual(await run(source, calls));
    return code;
}
