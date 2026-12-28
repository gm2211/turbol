// Fixtures for the project lint rules in eslint.config.ts: each rule must reject its failing case and
// accept its passing one, so a broken selector can't silently stop enforcing the property.
import { ESLint } from 'eslint'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const cwd = fileURLToPath(new URL('../..', import.meta.url))
const eslint = new ESLint({ cwd })

async function restricted(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath })
  return result!.messages.filter((m) => m.ruleId === 'no-restricted-syntax').map((m) => m.message)
}

describe('project lint rules', () => {
  it('categories/consistent-category-colours: rejects a second category palette', async () => {
    const messages = await restricted(
      "export const palette = { Smooth: '#22c55e', Severe: '#dc2626' }\n",
      'src/components/turbulence/fixturePalette.ts'
    )
    expect(messages).toHaveLength(2)
    expect(messages[0]).toContain('categories/consistent-category-colours')
  })

  it('categories/consistent-category-colours: accepts colours taken from categoryColors', async () => {
    const messages = await restricted(
      "import { categoryColors } from '@/api/turbulence'\nexport const palette = { Smooth: categoryColors.Smooth, ring: '#dc2626' }\n",
      'src/components/turbulence/fixturePalette.ts'
    )
    expect(messages).toEqual([])
  })

  it('categories/consistent-category-colours: the palette itself is allowed in api/turbulence.ts', async () => {
    expect(await restricted("export const p = { Smooth: '#16a34a' }\n", 'src/api/turbulence.ts')).toEqual([])
  })
})
