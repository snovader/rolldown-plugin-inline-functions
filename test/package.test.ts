import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { installNodeModules, pack, succeed } from '@snovader/pack';
import { afterAll, beforeAll, describe, expect, it } from 'hypotes';

const ROOT = join(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

/** The README's samples in a language, in the order that it gives them */
function readmeSamples(language: string): string[] {
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
    const fences = new RegExp(`\`\`\`${language}\\n(.*?)\`\`\``, 'gs');
    return Array.from(readme.matchAll(fences), match => match[1]);
}

/**
 * Code without the comments that say which module each part is from, which
 * rolldown writes differently from one version to another
 */
function withoutComments(code: string): string {
    return code
        .split('\n')
        .filter(line => !line.startsWith('//'))
        .join('\n');
}

/** The version of a package that this repository installs */
function installedVersion(name: string): string {
    const manifest = require(`${name}/package.json`) as { version: string };
    return manifest.version;
}

// The quick start's configuration and module, and the bundle that it shows
const [CONFIG, SCALES] = readmeSamples('ts');
const [BUNDLE] = readmeSamples('js');

// @snovader/pack starts npm and Yarn by name, which Windows has only as
// command scripts
describe.skipIf(process.platform === 'win32')('the packed package', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'inline-functions-'));
    const consumer = join(sandbox, 'consumer');

    /** Runs one of the consumer's commands, and returns what it printed */
    function command(path: string, args: string[]): string {
        return succeed(process.execPath, [path, ...args], { cwd: consumer });
    }

    // A project that installs the tarball and rolldown, with the files of the
    // README's quick start
    beforeAll(() => {
        // `yarn test:dist` names its tarballs' directory from the
        // repository's root, since Yarn's shell has no `$PWD` on Windows.
        // `pack` and npm read the tarball from other directories.
        if (process.env.SNOVADER_PACKED) {
            process.env.SNOVADER_PACKED = resolve(ROOT, process.env.SNOVADER_PACKED);
        }
        const tarball = pack(ROOT, sandbox);
        installNodeModules(consumer, [tarball, `rolldown@${installedVersion('rolldown')}`]);

        mkdirSync(join(consumer, 'source'));
        writeFileSync(join(consumer, 'rolldown.config.ts'), CONFIG);
        writeFileSync(join(consumer, 'source/scales.ts'), SCALES);
        writeFileSync(
            join(consumer, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: {
                    module: 'nodenext',
                    strict: true,
                    noEmit: true,
                    skipLibCheck: true,
                    types: []
                },
                include: ['rolldown.config.ts']
            })
        );
    });

    afterAll(() => {
        rmSync(sandbox, { recursive: true, force: true });
    });

    it("builds the README's quick start to the bundle that the README shows", () => {
        command(join(consumer, 'node_modules/rolldown/bin/cli.mjs'), ['-c']);

        const bundle = readFileSync(join(consumer, 'dist/scales.js'), 'utf8');
        expect(withoutComments(bundle)).toBe(withoutComments(BUNDLE));

        const script = `const { doubled, tripled } = await import('./dist/scales.js');
console.log(doubled(4), tripled(4));`;
        expect(command('--input-type=module', ['--eval', script])).toBe('8 12\n');
    });

    it('exports the plugin and its error, with their types', () => {
        const script = `console.log(Object.keys(await import('rolldown-plugin-inline-functions')).join());`;
        expect(command('--input-type=module', ['--eval', script])).toBe(
            'InlineError,inlineFunctions\n'
        );

        // The README's configuration, checked against the declarations
        const tsc = join(dirname(require.resolve('typescript/package.json')), 'bin/tsc');
        expect(command(tsc, ['-p', consumer])).toBe('');
    });
});
