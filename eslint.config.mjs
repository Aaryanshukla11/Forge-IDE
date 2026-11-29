import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import boundaries from 'eslint-plugin-boundaries';
import importX from 'eslint-plugin-import-x';

function allowDeps(fromType, allowedTypes) {
  if (allowedTypes.length === 0) {
    return {
      from: { element: { type: fromType } },
      disallow: { to: { element: { types: ['*'] } } },
    };
  }
  return {
    from: { element: { type: fromType } },
    allow: { to: { element: { types: allowedTypes } } },
  };
}

const LAYER_POLICIES = [
  allowDeps('protocol', []),
  allowDeps('core-persistence', ['protocol']),
  allowDeps('core-security', ['protocol', 'core-persistence']),
  allowDeps('core-models', ['protocol', 'core-persistence', 'core-security']),
  allowDeps('core-workspace', ['protocol', 'core-persistence', 'core-security', 'core-models']),
  allowDeps('core-terminal', ['protocol', 'core-persistence', 'core-security']),
  allowDeps('core-browser', ['protocol', 'core-persistence', 'core-security']),
  allowDeps('core-tools', [
    'protocol',
    'core-persistence',
    'core-security',
    'core-workspace',
    'core-terminal',
    'core-browser',
  ]),
  allowDeps('core-agent', [
    'protocol',
    'core-persistence',
    'core-security',
    'core-models',
    'core-workspace',
    'core-tools',
  ]),
  allowDeps('extension-host', ['protocol', 'core-persistence', 'core-security']),
  allowDeps('daemon', [
    'protocol',
    'core-persistence',
    'core-security',
    'core-models',
    'core-workspace',
    'core-terminal',
    'core-browser',
    'core-tools',
    'core-agent',
    'extension-host',
  ]),
  allowDeps('desktop', ['protocol']),
  allowDeps('ui', ['protocol']),
  allowDeps('tests', [
    'protocol',
    'core-persistence',
    'core-security',
    'core-models',
    'core-workspace',
    'core-terminal',
    'core-browser',
    'core-tools',
    'core-agent',
    'extension-host',
    'daemon',
    'desktop',
    'ui',
  ]),
];

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/*.tsbuildinfo', '.turbo/**', 'docs/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      boundaries,
      'import-x': importX,
    },
    settings: {
      'import-x/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: './tsconfig.eslint.json',
          noWarnOnMultipleProjects: true,
        },
      },
      'boundaries/include': ['apps/**/*', 'packages/**/*', 'tests/**/*'],
      'boundaries/elements': [
        { type: 'protocol', pattern: 'packages/protocol/**' },
        { type: 'core-persistence', pattern: 'packages/core-persistence/**' },
        { type: 'core-security', pattern: 'packages/core-security/**' },
        { type: 'core-models', pattern: 'packages/core-models/**' },
        { type: 'core-workspace', pattern: 'packages/core-workspace/**' },
        { type: 'core-terminal', pattern: 'packages/core-terminal/**' },
        { type: 'core-browser', pattern: 'packages/core-browser/**' },
        { type: 'core-tools', pattern: 'packages/core-tools/**' },
        { type: 'core-agent', pattern: 'packages/core-agent/**' },
        { type: 'extension-host', pattern: 'packages/extension-host/**' },
        { type: 'daemon', pattern: 'apps/daemon/**' },
        { type: 'desktop', pattern: 'apps/desktop/**' },
        { type: 'ui', pattern: 'apps/ui/**' },
        { type: 'tests', pattern: 'tests/**' },
      ],
    },
    rules: {
      'import-x/no-cycle': ['error', { maxDepth: Infinity }],
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          policies: LAYER_POLICIES,
        },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
    },
  },
  {
    files: ['**/*.mjs', 'vitest.config.ts'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
      },
    },
  },
);
