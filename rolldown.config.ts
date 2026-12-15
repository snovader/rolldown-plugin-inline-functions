import { join } from 'node:path';
import { defineConfig } from 'rolldown';
import packageJson from './package.json' with { type: 'json' };

/**
 * The packages that the package's dependents install, which stay imports:
 * rolldown, whose parser and magic string the plugin uses
 */
const EXTERNAL: string[] = Object.keys(packageJson.peerDependencies);

/** Whether an import names one of the external packages, or a subpath of one */
function isExternal(id: string): boolean {
    return EXTERNAL.some(name => id === name || id.startsWith(`${name}/`));
}

/**
 * Bundles the package's entry point into one module in `dist/`, as it's
 * published. tsc writes the declarations beside it, with
 * `tsconfig.dist.json`.
 */
export default defineConfig({
    input: { index: join(import.meta.dirname, 'source/index.ts') },
    platform: 'node',
    external: isExternal,
    output: {
        dir: join(import.meta.dirname, 'dist'),
        format: 'esm',
        // Empties it first, as `rm -rf dist` would, which Yarn's shell runs
        // from the system, and Windows doesn't have
        cleanDir: true
    }
});
