/** Running and deploying: the real scripts (with their tools stubbed) and the files the deployment serves. */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const read = (path: string) => readFileSync(join(repo, path), 'utf8')

const dirs: string[] = []
const children: ChildProcess[] = []
afterEach(() => {
  for (const c of children.splice(0))
    try {
      process.kill(-c.pid!, 'SIGKILL')
    } catch {
      // Already gone.
    }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'turbol-deploy-'))
  dirs.push(dir)
  const log = join(dir, 'log')
  writeFileSync(log, '')
  const script = (path: string, body: string) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`)
    chmodSync(path, 0o755)
  }
  const env = { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, LOG: log }
  return { dir, log: () => readFileSync(log, 'utf8'), script, env }
}

describe('run.sh', () => {
  it('deployment/run-locally: starts Postgres, the backend and the frontend, and stops them together', async () => {
    const s = sandbox()
    cpSync(join(repo, 'run.sh'), join(s.dir, 'run.sh'))
    cpSync(join(repo, 'dev'), join(s.dir, 'dev'), { recursive: true })
    mkdirSync(join(s.dir, 'frontend'))
    writeFileSync(join(s.dir, 'frontend/package-lock.json'), '{}')
    const stub = (name: string, body: string) => s.script(join(s.dir, 'bin', name), body)
    stub('docker', 'echo "docker $*" >> "$LOG"')
    stub('java', `echo 'openjdk version "21.0.1"' >&2`)
    stub('node', 'echo 22')
    stub(
      'npm',
      'echo "npm $*" >> "$LOG"\nif [ "$1" = run ]; then echo "frontend up" >> "$LOG"; exec sleep 30; fi'
    )
    // sbt's part of dev/run-backend.sh: stage a backend that logs where it was started and stays up.
    stub(
      'sbt',
      `echo "sbt $*" >> "$LOG"
mkdir -p backend/target/universal/stage/bin
printf '#!/usr/bin/env bash\\necho "backend up $INSTALL_CONFIG_OVERRIDES_PATH" >> "$LOG"\\nexec sleep 30\\n' > backend/target/universal/stage/bin/backend
chmod +x backend/target/universal/stage/bin/backend`
    )
    const run = spawn('bash', [join(s.dir, 'run.sh')], {
      env: s.env,
      detached: true,
      stdio: 'ignore'
    })
    children.push(run)
    const exited = new Promise((done) => run.on('exit', done))
    await vi.waitFor(
      () => {
        expect(s.log()).toContain('backend up')
        expect(s.log()).toContain('frontend up')
      },
      { timeout: 8000, interval: 50 }
    )
    expect(s.log()).toMatch(/docker compose -f dev\/docker-compose\.yml up -d/)
    expect(s.log()).toContain('sbt backend/stage')
    expect(s.log()).toContain('dev/conf/install.yml')
    expect(s.log()).toContain('npm run dev -- --port 5173 --strictPort')
    expect(read('dev/docker-compose.yml')).toContain('image: postgres')

    run.kill('SIGTERM')
    await exited
    expect(s.log()).toMatch(/docker compose -f dev\/docker-compose\.yml stop/)
  }, 15_000)
})

describe('the container', () => {
  /** Runs deployment/render/entrypoint.sh with nginx and the backend stubbed; gives the nginx config it wrote. */
  function start() {
    const s = sandbox()
    const app = join(s.dir, 'app')
    const tmp = join(s.dir, 'tmp')
    mkdirSync(tmp)
    mkdirSync(app)
    // The same script with its /tmp files kept in the test's own directory.
    writeFileSync(
      join(app, 'entrypoint.sh'),
      read('deployment/render/entrypoint.sh').replaceAll('/tmp/', `${tmp}/`)
    )
    cpSync(join(repo, 'deployment/render/nginx.conf'), join(app, 'nginx.conf'))
    s.script(join(s.dir, 'bin/nginx'), 'echo "nginx $*" >> "$LOG"')
    s.script(
      join(app, 'bin/backend'),
      'echo "backend tiles=$TURBOL_TILE_DIR" >> "$LOG"; cat "$INSTALL_CONFIG_OVERRIDES_PATH" >> "$LOG"'
    )
    execFileSync('bash', [join(app, 'entrypoint.sh')], {
      env: {
        ...s.env,
        PORT: '10000',
        DB_USER: 'u',
        DB_NAME: 'n',
        DB_HOST: 'h',
        DB_PASSWORD: 'p'
      }
    })
    const conf = join(tmp, 'nginx.conf')
    expect(existsSync(conf)).toBe(true)
    return { conf: readFileSync(conf, 'utf8'), log: s.log(), tiles: join(tmp, 'turbol-tiles') }
  }
  /** The body of the `location <match> {...}` block. */
  const location = (conf: string, match: string) => {
    const at = conf.indexOf(`location ${match} {`)
    expect(at, match).toBeGreaterThan(-1)
    return conf.slice(at, conf.indexOf('\n    }', at))
  }

  it("deployment/static-files-off-jvm: nginx listens on the public port with the frontend's files, and passes /api to the backend unbuffered", () => {
    const { conf, log } = start()
    expect(log).toContain('nginx -c ')
    expect(log).toContain('port: 8082')
    // Every placeholder outside the comments was filled in.
    expect(conf.replace(/#.*$/gm, '')).not.toMatch(/__[A-Z_]+__/)
    expect(conf).toContain('listen 10000 default_server;')
    expect(conf).toContain('server 127.0.0.1:8082;')
    expect(conf).toContain('root /opt/turbol/static;')
    expect(conf).toContain('gzip_static on;')
    const api = location(conf, '/api/')
    expect(api).toContain('proxy_pass http://backend;')
    expect(api).toContain('proxy_buffering off;')
    expect(location(conf, '/assets/')).toContain('try_files $uri =404;')
    expect(location(conf, '/')).toContain('try_files $uri /index.html;')

    const image = read('Dockerfile')
    expect(image).toMatch(/apt-get install .* nginx/)
    expect(image).toMatch(/exec gzip -9 -k/)
    expect(image).toContain('COPY --from=frontend /src/frontend/dist/ ./static/')
  })

  it('deployment/map-tiles-off-jvm: nginx serves saved tiles from the directory the backend saves them to, and the rest go to the backend', () => {
    const { conf, log, tiles } = start()
    expect(log).toContain(`backend tiles=${tiles}`)
    const latest = location(conf, '~ ^/api/turbulence/tiles/latest/(\\d+/\\d+/\\d+/\\d+\\.png)$')
    expect(latest).toContain(`root ${tiles}/latest;`)
    expect(latest).toContain('try_files /$1 @backend;')
    const byFrame = location(
      conf,
      '~ ^/api/turbulence/tiles/([A-Za-z0-9_.-]+/\\d+/\\d+/\\d+/\\d+\\.png)$'
    )
    expect(byFrame).toContain(`root ${tiles};`)
    expect(byFrame).toContain('try_files /$1 @backend;')
    expect(location(conf, '@backend')).toContain('proxy_pass http://backend;')
  })

  it("deployment/egress-budget: saved tiles are cached for a year by frame, a minute for 'latest', and crawlers stay off /api", () => {
    const { conf } = start()
    expect(
      location(conf, '~ ^/api/turbulence/tiles/latest/(\\d+/\\d+/\\d+/\\d+\\.png)$')
    ).toContain('add_header Cache-Control "public, max-age=60";')
    expect(
      location(conf, '~ ^/api/turbulence/tiles/([A-Za-z0-9_.-]+/\\d+/\\d+/\\d+/\\d+\\.png)$')
    ).toContain('add_header Cache-Control "public, max-age=31536000, immutable";')
    expect(read('frontend/public/robots.txt')).toMatch(/User-agent: \*\nDisallow: \/api\//)
  })
})
