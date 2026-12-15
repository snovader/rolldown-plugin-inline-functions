import oxlint from '@snovader/oxc-config/oxlint';
import hypotes from '@snovader/oxc-config/oxlint/hypotes';
import { defineConfig } from 'oxlint';

export default defineConfig({
    // The tests run on hypotes, whose rules see what they declare and expect
    extends: [oxlint, hypotes],
    ignorePatterns: ['.yarn', 'dist', 'packed'],
    rules: {
        // A module in a parent directory is imported by a private path of
        // package.json's `imports`, such as `#source/inline`, rather than by
        // `../`
        'import/no-relative-parent-imports': 'error',
        // The entry point is imported by the name that package.json's
        // `exports` give it, `rolldown-plugin-inline-functions`, which names
        // the bundle when the tests run on it
        'eslint/no-restricted-imports': [
            'error',
            {
                patterns: [
                    {
                        regex: '^#source/index$',
                        message:
                            'Import the entry point by the name that the package exports it under.'
                    }
                ]
            }
        ]
    }
});
