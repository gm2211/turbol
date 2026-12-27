import { globalIgnores } from 'eslint/config'
import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript'
import js from '@eslint/js'
import pluginVue from 'eslint-plugin-vue'
import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'

// Flat-config equivalent of the previous .eslintrc.cjs:
// plugin:vue/vue3-essential + eslint:recommended + @vue/eslint-config-typescript + prettier/skip-formatting
export default defineConfigWithVueTs(
  {
    name: 'app/files-to-lint',
    files: ['**/*.{vue,ts,mts,tsx,js,mjs,cjs}']
  },

  globalIgnores(['**/dist/**', '**/dist-ssr/**', '**/coverage/**']),

  js.configs.recommended,
  pluginVue.configs['flat/essential'],
  vueTsConfigs.base,
  vueTsConfigs.eslintRecommended,
  {
    name: 'app/rules',
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }]
    }
  },

  // Project rule (categories/consistent-category-colours): the category palette is defined once, as
  // categoryColors in src/api/turbulence.ts, so tiles, routes, legends and the 3D view can't drift.
  // Tested by src/__tests__/lintRules.spec.ts.
  {
    name: 'app/project-rules',
    files: ['src/**/*.{vue,ts}'],
    ignores: ['src/api/turbulence.ts', 'src/**/__tests__/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'Property[key.name=/^(NoData|Smooth|Light|Moderate|Severe|Extreme)$/][value.type="Literal"][value.value=/^#[0-9a-fA-F]{3,8}$/]',
          message:
            'categories/consistent-category-colours: use categoryColors from @/api/turbulence instead of a second palette.'
        }
      ]
    }
  },

  skipFormatting
)
