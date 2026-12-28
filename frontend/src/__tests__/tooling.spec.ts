/** tooling/checks-run-before-push: the real check scripts, run with their tools stubbed. */
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const read = (path: string) => readFileSync(join(repo, path), 'utf8')

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'turbol-tooling-'))
  dirs.push(d)
  return d
}

function suite(name: string, cases: string[]): string {
  const testcases = cases.map((c) => `<testcase classname="${name}" name="${c}" time="0.1"/>`).join('')
  return (
    `<?xml version="1.0" encoding="UTF-8"?><testsuite name="${name}" tests="${cases.length}">` +
    `<properties><property name="java.home" value="/jvm"/></properties>${testcases}</testsuite>`
  )
}

/** A throwaway repo holding the real lint script, with every tool it calls replaced by a stub. */
function stubbedRepo(failing: string[] = []) {
  const root = tempDir()
  const bin = join(root, 'stub-bin')
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(join(root, 'data-pipeline'))
  mkdirSync(join(root, 'frontend'))
  mkdirSync(bin)
  cpSync(join(repo, 'scripts/lint.sh'), join(root, 'scripts/lint.sh'))
  writeFileSync(join(root, 'scripts/ok.sh'), '#!/bin/sh\necho ok\n')
  const log = join(root, 'calls.log')
  const stub = (path: string, name: string) => {
    const code = failing.includes(name) ? 1 : 0
    writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit ${code}\n`)
    chmodSync(path, 0o755)
  }
  for (const tool of ['shellcheck', 'ruff', 'npx', 'ast-grep']) stub(join(bin, tool), tool)
  stub(join(root, 'sbtw'), 'sbtw')
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '-A'], { cwd: root })
  const run = () =>
    spawnSync('bash', ['scripts/lint.sh'], {
      cwd: root,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8'
    })
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
  return { run, calls }
}

describe('tooling', () => {
  it('tooling/checks-run-before-push: lint.sh runs every language linter and the project rules', () => {
    const r = stubbedRepo()
    expect(r.run().status).toBe(0)
    const calls = r.calls()
    expect(calls).toContain('shellcheck -S warning scripts/lint.sh scripts/ok.sh')
    expect(calls).toContain('ruff check .')
    expect(calls).toContain('npx eslint .')
    expect(calls).toContain('ast-grep test --skip-snapshot-tests')
    expect(calls).toContain('ast-grep scan --error')
    expect(calls).toContain('sbtw -batch scalafixAll --check scalafmtCheckAll')
  })

  it('tooling/checks-run-before-push: a linter finding stops the checks', () => {
    const r = stubbedRepo(['ruff'])
    const result = r.run()
    expect(result.status).not.toBe(0)
    expect(r.calls().some((c) => c.startsWith('npx') || c.startsWith('sbtw'))).toBe(false)
  })

  it('tooling/checks-run-before-push: merge_junit.py combines per-suite reports into one file', () => {
    const src = tempDir()
    writeFileSync(join(src, 'TEST-a.ATest.xml'), suite('a.ATest', ['first', 'second']))
    writeFileSync(join(src, 'TEST-b.BTest.xml'), suite('b.BTest', ['third']))
    writeFileSync(join(src, 'not-a-report.xml'), suite('ignored', ['nope']))
    const out = join(tempDir(), 'reports', 'backend.xml')
    execFileSync('python3', [join(repo, 'scripts/merge_junit.py'), src, out])
    const xml = readFileSync(out, 'utf8')
    expect(xml).toMatch(/^<\?xml/)
    expect(xml).toContain('<testsuites>')
    expect(xml.match(/<testcase /g)).toHaveLength(3)
    expect(xml).toContain('name="third"')
    expect(xml).not.toContain('nope')
    expect(xml).not.toContain('<properties')
  })

  it('tooling/checks-run-before-push: merge_junit.py fails when there is nothing to merge', () => {
    const r = spawnSync('python3', [join(repo, 'scripts/merge_junit.py'), tempDir(), join(tempDir(), 'x.xml')])
    expect(r.status).toBe(1)
  })

  it('tooling/checks-run-before-push: the hook runs the checks, which write the reports the gate reads', () => {
    expect(read('.githooks/pre-push')).toMatch(/scripts\/test-reports\.sh" --gate develop/)
    const script = read('scripts/test-reports.sh')
    expect(script).toContain('bash scripts/lint.sh')
    const { testReports } = JSON.parse(read('formal/specify.json')) as { testReports: string[] }
    expect(testReports.length).toBeGreaterThan(0)
    for (const report of testReports) {
      const written = report.startsWith('reports/') && script.includes(report.replace('reports/', '../reports/'))
      expect(written || script.includes(report), report).toBe(true)
    }
    expect(script).toContain('./formal/specify gate --base "origin/${2:-develop}" --no-cache')
  })
})
