import eslint from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsparser from '@typescript-eslint/parser';
import eslintConfigPrettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import globals from 'globals';

const nativeDialogMessage = 'The desktop renderer disables native dialogs. Use an in-app dialog.';

export default [
  // Global ignores
  {
    ignores: [
      'dist/',
      'dist-electron/',
      'node_modules/',
      'release/',
      'build/',
      'sandbox/',
      'scripts/',
    ],
  },

  // Base recommended rules
  eslint.configs.recommended,
  {
    // Preserve the ESLint 9 rule scope during the tooling upgrade.
    rules: {
      'no-unassigned-vars': 'off',
      'no-useless-assignment': 'off',
      'preserve-caught-error': 'off',
    },
  },

  // CommonJS / JS files (config files at root level)
  {
    files: ['**/*.{js,cjs,mjs}'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },

  // TypeScript files
  {
    files: ['**/*.{ts,tsx,mts}'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: {
          jsx: true,
        },
      },
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.es2021,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      'simple-import-sort': simpleImportSort,
    },
    rules: {
      // TypeScript recommended rules (manually included for flat config)
      ...tseslint.configs.recommended.rules,

      // Tightened rules (warn level for gradual adoption)
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',

      // React hooks
      // Keep the existing Hooks checks; compiler rules are adopted separately.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',

      // React refresh
      'react-refresh/only-export-components': 'off',

      // Import sorting
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',

      // Disable rules that TypeScript compiler already handles
      'no-undef': 'off',
      'no-redeclare': 'off',

      // Rules kept off (existing codebase compatibility)
      'no-control-regex': 'off',
      'no-useless-escape': 'off',
      'no-constant-condition': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/ban-ts-comment': 'off',
    },
  },

  {
    files: ['src/renderer/**/*.{ts,tsx,mts,js,jsx,mjs}'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          globals: ['alert', 'confirm', 'prompt'].map(name => ({ name, message: nativeDialogMessage })),
          checkGlobalObject: true,
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'MemberExpression:matches([property.name=/^(alert|confirm|prompt)$/], [computed=true][property.value=/^(alert|confirm|prompt)$/])' +
            ':matches([object.property.name="defaultView"], [object.left.property.name="defaultView"], [object.left.expression.property.name="defaultView"], [object.right.property.name="defaultView"], [object.right.expression.property.name="defaultView"])',
          message: nativeDialogMessage,
        },
      ],
    },
  },

  // Prettier must be last to override formatting rules
  eslintConfigPrettier,
];
