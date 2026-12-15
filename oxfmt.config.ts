import oxfmt from '@snovader/oxc-config/oxfmt';
import { defineConfig } from 'oxfmt';

export default defineConfig({
    ...oxfmt,
    ignorePatterns: [
        '.yarn',
        'dist',
        'packed',
        // Yarn writes these in a format of its own
        '**/package.json'
    ],
    // The package imports itself by the name that it exports, after other
    // packages and before its private paths
    sortImports: {
        ...oxfmt.sortImports,
        internalPattern: ['rolldown-plugin-inline-functions']
    }
});
