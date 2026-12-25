import js from '@eslint/js'
import globals from 'globals'
import vue from 'eslint-plugin-vue'
import tseslint from 'typescript-eslint'

/**
 * Finds mistakes, not matters of taste: names that are never used, a `v-for` without a key, a condition that is
 * always true. How the code is laid out (long lines, several statements on one) is left as it is; nothing here
 * rewrites files.
 */
export default tseslint.config(
  { ignores: ['dist/**', 'unpackage/**', 'node_modules/**', 'public/**', 'src/static/**', 'src/uni_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...vue.configs['flat/essential'],
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node, uni: 'readonly', plus: 'readonly', UniApp: 'readonly', getCurrentPages: 'readonly' },
      parserOptions: { parser: tseslint.parser, extraFileExtensions: ['.vue'] },
    },
    rules: {
      // The pages and parts of this app are named after what they are (`AppIcon`, `ShowMore`); one word is enough.
      'vue/multi-word-component-names': 'off',
      // uni-app's own elements (`view`, `text`, `image`, `button`) are the elements here.
      'vue/no-reserved-component-names': 'off',
      // Nothing is done on purpose when storage or a clean-up fails; the comment in the block says why.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // TypeScript knows which names exist (the type check fails on an unknown one); this rule does not know the types of the browser.
      'no-undef': 'off',
      // The file API of the App and some callbacks of uni-app come without types of their own.
      '@typescript-eslint/no-explicit-any': 'off',
      // A timer that is cleared by a function written above the line that starts it stays a `let`.
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
      '@typescript-eslint/no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
    },
  },
)
