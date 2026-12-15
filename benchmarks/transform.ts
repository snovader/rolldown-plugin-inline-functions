import { bench, type Group } from '@snovader/benk';
import { parseSync } from 'rolldown/utils';
import { inline } from '#source/inline';
import { assemble } from '#source/source-map';
import { generateModule } from './modules.ts';

/**
 * What the plugin adds for a module that it transforms, beside the parse that
 * it starts with, and the source map that it ends with: `parse` is rolldown's
 * parser alone, and `map` the map of a module without edits. The modules have
 * an `@inline` function in every 100 lines, so a module of 100 times the
 * lines has 100 times the functions.
 */
function bySize(lines: number): Group {
    const code = generateModule(lines, lines / 100);
    expectInlined(code);

    return {
        name: `transform a module of ${lines.toLocaleString('en')} lines`,
        variants: [
            { name: 'parse', run: () => parseSync('module.ts', code) },
            { name: 'inline()', run: () => inline(code, 'module.ts') },
            { name: 'map', run: () => assemble(code, 'module.ts', []) }
        ]
    };
}

/**
 * The plugin checks the whole module for references to each `@inline`
 * function, so its time grows with their count times the module's size. These
 * modules are of one size, with more or fewer of them.
 */
function byMarked(lines: number, counts: number[]): Group {
    return {
        name: `transform ${lines.toLocaleString('en')} lines, by their @inline functions`,
        variants: counts.map(marked => {
            const code = generateModule(lines, marked);
            expectInlined(code);
            return {
                name: `${marked} marked`,
                run: () => inline(code, 'module.ts')
            };
        })
    };
}

/** Throws unless the plugin expands every `@inline` function of a module. */
function expectInlined(code: string): void {
    const transformed = inline(code, 'module.ts').code;
    if (transformed.includes('@inline') || /convert\d+\(/.test(transformed)) {
        throw new Error(
            "The plugin left a generated module's @inline function"
        );
    }
}

await bench([
    bySize(100),
    bySize(1000),
    bySize(10_000),
    byMarked(5000, [1, 10, 100])
]);
