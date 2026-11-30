import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Same rules as .editorconfig: 4 spaces, single quotes, semicolons, Allman braces, always braces
export default defineConfig(
    { ignores: ['dist', 'node_modules', 'e2e', 'scripts', 'video'] },
    js.configs.recommended,
    tseslint.configs.recommended,
    {
        plugins: { '@stylistic': stylistic },
        rules: {
            'curly': ['error', 'all'],
            '@stylistic/brace-style': ['error', 'allman', { allowSingleLine: false }],
            '@stylistic/indent': ['error', 4, { SwitchCase: 1 }],
            '@stylistic/semi': ['error', 'always'],
            '@stylistic/quotes': ['error', 'single', { avoidEscape: true }],
            '@stylistic/comma-dangle': ['error', 'always-multiline'],
            '@stylistic/max-len': ['warn', { code: 140, ignoreStrings: true, ignoreUrls: true, ignoreTemplateLiterals: true }],
            '@typescript-eslint/consistent-type-imports': 'error',
        },
    },
);
