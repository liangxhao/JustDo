import js from '@eslint/js';
import typescript from '@typescript-eslint/eslint-plugin';
import parser from '@typescript-eslint/parser';
import hooks from 'eslint-plugin-react-hooks';

export default [
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: {
      globals: Object.fromEntries([
        'Buffer', 'URL', 'process', 'console', 'fetch', 'TextDecoder', 'document', 'window', 'parent',
        'location', 'setTimeout', 'clearTimeout', 'MutationObserver', 'XMLSerializer', 'DOMParser',
      ].map(key => [key, 'readonly'])),
    },
  },
  {
    files: ['**/*.{ts,tsx,mts}'],
    languageOptions: { parser },
    plugins: { '@typescript-eslint': typescript, 'react-hooks': hooks },
    rules: {
      ...typescript.configs['eslint-recommended'].overrides[0].rules,
      ...typescript.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
];
