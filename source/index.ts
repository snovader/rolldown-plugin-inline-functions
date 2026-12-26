import type { Plugin } from 'rolldown';
import { inlineChunk } from './chunk.ts';
import { InlineError } from './errors.ts';
import { inline } from './inline.ts';
import { CARRIER_PREFIX } from './marks.ts';

export { InlineError };

/**
 * Which modules a filter matches by their ids: a glob pattern, or a regular
 * expression, which is tested against the id with forward slashes
 */
export type Pattern = string | RegExp;

export interface InlineFunctionsOptions {
    /**
     * The modules that the plugin reads. Defaults to JavaScript's and
     * TypeScript's files, by their extensions.
     */
    include?: Pattern | Pattern[];
    /**
     * The modules that the plugin leaves alone, among those that `include`
     * matches. Defaults to what's in `node_modules`.
     */
    exclude?: Pattern | Pattern[];
    /**
     * Whether a copy reads each argument that might still be uninitialized
     * when the caller runs, such as an import, into a constant at the call,
     * as the call read it. Defaults to true. Without it, a copy reads the
     * name where its body used the parameter, each time.
     */
    checkInitialized?: boolean;
    /**
     * Whether a copy of a private method checks, as the call did, that `this`
     * is an instance of the class, and throws a `TypeError` if it isn't.
     * Defaults to true. Without the check, a copy runs for any receiver, such
     * as a proxy of an instance, as a public method's code would.
     */
    checkReceiver?: boolean;
}

const INCLUDE = /\.[cm]?[jt]sx?$/;
const EXCLUDE = /\/node_modules\//;

/** Either mark, one of which a module that the plugin reads has to mention */
const MARKS = ['@inline', '@noinline'];

/** The line and column of an offset in a chunk, as Rolldown gives a module's */
function locationOf(
    code: string,
    offset: number
): { line: number; column: number } {
    const before = code.slice(0, offset).split('\n');
    return {
        line: before.length,
        column: before[before.length - 1].length
    };
}

/**
 * What Rolldown has in a chunk's file name where the hash goes, which it
 * knows only once every plugin has rendered the chunk
 */
const HASH_PLACEHOLDER = /!~\{[^}]*\}~/g;

/**
 * A chunk's file name as its user knows it, with `[hash]` where the hash
 * goes, as in the pattern of the output's `chunkFileNames`
 */
function nameOf(chunk: { fileName: string }): string {
    return chunk.fileName.replaceAll(HASH_PLACEHOLDER, '[hash]');
}

/**
 * An error with the chunk's name as its `id`, and its line and column as
 * `loc`, which Rolldown adds for a module, and can't for a chunk
 */
function inChunk(
    error: InlineError,
    fileName: string,
    code: string
): InlineError {
    const { position } = error;
    const loc =
        position == null
            ? undefined
            : { file: fileName, ...locationOf(code, position) };
    return Object.assign(error, { id: fileName, loc });
}

/**
 * Inlines each function annotated with `@inline` into the functions that
 * forward to it, before Rolldown strips types and inlines constants. A
 * forwarding function passes its own parameters unchanged, followed by
 * constant identifiers, or by string literals that name methods to call. The
 * build fails on an annotated function that can't be inlined safely.
 *
 * An annotated function that its module exports is inlined in the chunk,
 * where its callers in other modules are. There too, each call of a function
 * annotated with `@noinline` gets a `@__NOINLINE__` comment, which keeps a
 * minifier from inlining the function there.
 */
export function inlineFunctions(options: InlineFunctionsOptions = {}): Plugin {
    return {
        name: 'inline-functions',
        transform: {
            filter: {
                id: {
                    include: options.include ?? INCLUDE,
                    exclude: options.exclude ?? EXCLUDE
                },
                code: MARKS
            },
            handler(code, id) {
                try {
                    return inline(code, id, {
                        checkInitialized: options.checkInitialized,
                        checkReceiver: options.checkReceiver
                    });
                } catch (error) {
                    // The error itself, which Rolldown adds the module and the
                    // position's line to, and keeps among the build's errors
                    if (error instanceof InlineError) {
                        this.error(error, error.position);
                    }
                    throw error;
                }
            }
        },
        renderChunk: {
            // Rolldown calls the hook only for a chunk with a marked function
            filter: { code: CARRIER_PREFIX },
            handler(code, chunk, outputOptions) {
                const fileName = nameOf(chunk);
                try {
                    const transformed = inlineChunk(code, fileName, {
                        esm: outputOptions.format === 'es',
                        checkInitialized: options.checkInitialized,
                        sourcemap: Boolean(outputOptions.sourcemap)
                    });
                    if (transformed == null) {
                        return null;
                    }

                    for (const name of transformed.uncalled) {
                        this.warn(
                            `@noinline function ${name} has no call by its name in ${fileName}, where its calls get the comment: a call in another chunk, or by the bundle's users, gets none`
                        );
                    }
                    return { code: transformed.code, map: transformed.map };
                } catch (error) {
                    // A chunk has no module for Rolldown to find the line in
                    if (error instanceof InlineError) {
                        this.error(inChunk(error, fileName, code));
                    }
                    throw error;
                }
            }
        }
    };
}
