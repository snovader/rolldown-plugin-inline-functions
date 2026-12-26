import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bench, type Group } from '@snovader/benk';
import { rolldown, type Plugin } from 'rolldown';
import { inlineFunctions } from 'rolldown-plugin-inline-functions';
import { generateModule, type Mark } from './modules.ts';

const MODULES = 200;
const LINES = 200;

const directory = mkdtempSync(join(tmpdir(), 'inline-functions-benchmark-'));

/**
 * Writes a project of modules that an entry module imports and exports, so
 * that rolldown keeps each. Returns the entry's path.
 */
function writeProject(name: string, marked: number, mark?: Mark): string {
    const names = Array.from(
        { length: MODULES },
        (_, index) => `${name}${index}`
    );
    for (const module of names) {
        writeFileSync(
            join(directory, `${module}.ts`),
            generateModule(LINES, marked, mark)
        );
    }

    const entry = join(directory, `${name}.ts`);
    writeFileSync(
        entry,
        names
            .map(module => `export * as ${module} from './${module}.ts';`)
            .join('\n')
    );
    return entry;
}

async function build(input: string, plugins: Plugin[]): Promise<number> {
    const bundle = await rolldown({ input, plugins, logLevel: 'silent' });
    try {
        const { output } = await bundle.generate({
            format: 'esm',
            sourcemap: 'hidden'
        });
        return output[0].code.length;
    } finally {
        await bundle.close();
    }
}

/** A whole build with and without the plugin, with source maps */
function builds(name: string, input: string): Group {
    return {
        name,
        variants: [
            {
                name: 'without the plugin',
                async: true,
                run: () => build(input, [])
            },
            {
                name: 'with the plugin',
                async: true,
                run: () => build(input, [inlineFunctions()])
            }
        ]
    };
}

try {
    await bench([
        // Rolldown filters these out by their code, before it calls the plugin
        builds(
            `build ${MODULES} modules of ${LINES} lines without @inline`,
            writeProject('plain', 0)
        ),
        // The plugin transforms each: without it, the build has less to do, as
        // it keeps the functions and their calls
        builds(
            `build ${MODULES} modules of ${LINES} lines with 2 @inline functions each`,
            writeProject('marked', 2)
        ),
        // The plugin leaves a directive in each function, parses the chunk
        // that has them, and writes a comment before each call
        builds(
            `build ${MODULES} modules of ${LINES} lines with 2 @noinline functions each`,
            writeProject('kept', 2, 'noinline')
        )
    ]);
} finally {
    rmSync(directory, { recursive: true, force: true });
}
