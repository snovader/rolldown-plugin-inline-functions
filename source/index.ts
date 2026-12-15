import type { Plugin } from 'rolldown';
import { InlineError } from './errors.ts';
import { inline } from './inline.ts';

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

/**
 * Inlines each function annotated with `@inline` into the functions that
 * forward to it, before Rolldown strips types and inlines constants. A
 * forwarding function passes its own parameters unchanged, followed by
 * constant identifiers, or by string literals that name methods to call. The
 * build fails on an annotated function that can't be inlined safely.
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
                code: '@inline'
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
        }
    };
}
