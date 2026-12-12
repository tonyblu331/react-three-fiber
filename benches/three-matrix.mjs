// Run after pnpm install, with Playwright available and Chromium installed.
// node benches/three-matrix.mjs node_modules/three /path/to/another/node_modules/three
// CHROMIUM_PATH selects a system Chromium. SOFTWARE_GPU=1 opts into SwiftShader.
// Optional CPU comparison against the preceding visibility implementation.
// git show 51b2b9ec:packages/fiber/src/core/visibility.ts > /tmp/visibility.ts
// BASELINE_VISIBILITY=/tmp/visibility.ts node benches/three-matrix.mjs
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import { once } from 'node:events'
const { chromium } = createRequire(import.meta.url)('playwright')
const dirs = process.argv.slice(2)
if (!dirs.length) dirs.push('node_modules/three')
const software = process.env.SOFTWARE_GPU === '1'
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: software
    ? [
        '--disable-gpu-watchdog',
        '--enable-unsafe-webgpu',
        '--enable-unsafe-swiftshader',
        '--use-angle=swiftshader',
        '--enable-features=Vulkan',
        '--disable-vulkan-surface',
      ]
    : [],
})
let script
const server = createServer((req, res) => {
  if (req.url === '/app.js') {
    res.setHeader('Content-Type', 'text/javascript')
    res.end(script)
  } else res.end('<body><script type=module src="/app.js"></script>')
}).listen(0, '127.0.0.1')
await once(server, 'listening')
async function run(options) {
  const { outputFiles } = await build({
    ...options,
    bundle: true,
    write: false,
    format: 'esm',
    minify: true,
    jsx: 'automatic',
  })
  script = outputFiles[0].contents
  const page = await browser.newPage()
  try {
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('http://127.0.0.1:' + server.address().port)
    const report = await page.evaluate(() => window.report)
    if (!report?.passed || errors.length) process.exitCode = 1
    return { report, errors, gzip: gzipSync(script).length }
  } finally {
    await page.close()
  }
}
// Deliberately a build experiment. A partial namespace must not become the public getThree() contract.
const core =
  'BoxGeometry Group Mesh Color CubeTextureLoader Frustum HalfFloatType Raycaster Scene Sphere TextureLoader Uniform Vector2 Vector3 ACESFilmicToneMapping BasicShadowMap CubeReflectionMapping DataTexture EquirectangularReflectionMapping FileLoader ImageLoader LinearFilter LinearMipMapLinearFilter Matrix4 OrthographicCamera PCFShadowMap PerspectiveCamera RGBAFormat SRGBColorSpace Texture UnsignedByteType VSMShadowMap'.split(
    ' ',
  )
const explicit = {
  name: 'explicit-catalogue',
  setup(build) {
    build.onLoad({ filter: /support[\\/]webgpu\.ts$/ }, ({ path }) => {
      const contents = readFileSync(path, 'utf8').replace(
        'three: THREE,',
        'three: {' + core.map((k) => k + ': THREE.' + k).join(',') + '},',
      )
      if (contents.includes('three: THREE,')) throw Error('support replacement failed')
      return { contents, loader: 'ts' }
    })
    build.onLoad({ filter: /core[\\/]extend\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, 'utf8')
      if (!source.includes('const object = root.getState().internal.support?.three'))
        throw Error('constructor lookup changed')
      return {
        contents: source.replace(
          /  const object = root.getState\(\).internal.support\?\.three.*\n.*return isConstructor.*$/m,
          '  return undefined',
        ),
        loader: 'ts',
      }
    })
  },
}
try {
  for (const dir of dirs) {
    const root = resolve(dir)
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    if (pkg.name !== 'three') throw Error('Expected a Three.js package')
    const alias = Object.fromEntries(
      ['three/webgpu', 'three/tsl', 'three'].map((k) => [
        k,
        join(root, 'build', k === 'three' ? 'three.module.js' : k.replace('/', '.') + '.js'),
      ]),
    )
    alias['three/examples'] = join(root, 'examples')
    const baseline = process.env.BASELINE_VISIBILITY
    const cpu = baseline
      ? await run({
          alias,
          entryPoints: ['benches/visibility-cpu.js'],
          plugins: [
            {
              name: 'baseline',
              setup(build) {
                build.onResolve({ filter: /^baseline-visibility$/ }, () => ({
                  path: resolve(baseline),
                  namespace: 'baseline',
                }))
                build.onLoad({ filter: /.*/, namespace: 'baseline' }, ({ path }) => ({
                  contents: readFileSync(path, 'utf8'),
                  loader: 'ts',
                  resolveDir: resolve('packages/fiber/src/core'),
                }))
              },
            },
          ],
        })
      : undefined
    const integration = await run({ alias, entryPoints: ['benches/visibility.jsx'] })
    const normal = await run({ alias, entryPoints: ['benches/plane.jsx'] })
    const minimal = await run({ alias, entryPoints: ['benches/plane.jsx'], plugins: [explicit] })
    if (Number(integration.report?.revision) !== Number(pkg.version.split('.')[1])) process.exitCode = 1
    console.log(
      JSON.stringify(
        { version: pkg.version, software, browser: browser.version(), cpu, integration, normal, minimal },
        null,
        2,
      ),
    )
  }
} finally {
  server.close()
  await browser.close()
}
