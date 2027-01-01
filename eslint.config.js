import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default [
  // Ignore patterns
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.pnpm-store/**',
      '**/coverage/**',
    ],
  },

  // Base JavaScript config for all files
  {
    files: ['**/*.js', '**/*.ts', '**/*.tsx'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.es2021,
      },
    },
    rules: {
      // Code quality
      'no-console': 'off', // Allow console for server-side logging
      'no-unused-vars': 'warn',
      'prefer-const': 'warn',
      'no-var': 'error',
    },
  },

  // TypeScript-specific config
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: ['**/*.ts', '**/*.tsx'],
  })),

  // Additional TypeScript rules
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },

  // The MCP SDK needs zod 4 and the rest uses zod 3. A schema of one does not work in the other.
  {
    files: ['apps/isekai-backend/src/**/*.ts'],
    ignores: ['apps/isekai-backend/src/mcp/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'zod4', message: "Only src/mcp uses zod 4. Import from 'zod' here." }] },
      ],
    },
  },
  {
    files: ['apps/isekai-backend/src/mcp/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'zod', message: "MCP schemas need zod 4. Import from 'zod4' here." }] },
      ],
    },
  },
];
