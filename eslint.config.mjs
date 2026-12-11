import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/', 'vendor/', 'node_modules/'] },
  js.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // Desestructurar para descartar campos (`const { token, ...rest } = t`) es intencional.
      'no-unused-vars': ['error', { ignoreRestSiblings: true, caughtErrors: 'none' }],
      // `catch {}` vacío se usa a propósito para APIs del navegador que pueden fallar sin importancia.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // Servidor, Worker, scripts y pruebas.
    files: ['**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    // Las funciones que se pasan a page.evaluate() corren dentro de la página.
    files: ['test/turno.browser.test.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // Panel y vista del cliente.
    files: ['app.js', 'admin.js', 'client.js', 'shared.js'],
    languageOptions: { sourceType: 'module', globals: globals.browser },
  },
  {
    files: ['sw.js'],
    languageOptions: { globals: globals.serviceworker },
  },
];
