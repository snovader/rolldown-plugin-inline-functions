import type { Plugin } from 'rolldown';
import { inline } from './inline.ts';

/**
 * Inlines each function annotated with `@inline` into the functions that
 * forward to it, before Rolldown strips types and inlines constants. A
 * forwarding function passes its own parameters unchanged, followed by stable
 * identifiers, or by string literals that name methods to call.
 */
export function inlineFunctions(): Plugin {
    return {
        name: 'inline-functions',
        transform: {
            filter: { id: /\.[cm]?[jt]sx?$/, code: /@inline/ },
            handler(code, id, meta) {
                return { code: inline(code, id, meta.magicString) };
            }
        }
    };
}
