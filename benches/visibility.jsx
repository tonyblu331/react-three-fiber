// Run from the workspace root after pnpm install.
// pnpm exec esbuild benches/visibility.jsx --bundle --minify --format=esm --outfile=public-check/check.js
// echo '<body><script type=module src=check.js></script>' > public-check/index.html
// python3 -m http.server 8080 --bind 127.0.0.1 --directory public-check
// Visit http://127.0.0.1:8080. Results include GPU completion time and depend on the driver.
import { updateFrustum } from '../packages/fiber/src/core/utils/three'
import React from 'react'
import { createRoot, advance } from '../packages/fiber/src/index.tsx'
import { createRoot as legacy } from '../packages/fiber/src/legacy.tsx'
import * as T from 'three/webgpu'
const wait = () => new Promise((r) => setTimeout(r, 15))
async function rendererCheck(gl) {
  const canvas = document.createElement('canvas')
  const root = (gl ? legacy : createRoot)(canvas)
  const props = { size: { width: 128, height: 128, top: 0, left: 0 }, frameloop: 'never', dpr: 1 }
  await root.configure(props)
  let visible = [],
    mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial()),
    frame = 1000
  const show = (b) => (
    <group visible={b}>
      <primitive object={mesh} onVisible={(x) => visible.push(x)} />
    </group>
  )
  const store = root.render(show(false))
  async function until(fn) {
    for (let i = 0; i < 150; i++) {
      if (fn()) return
      await wait()
    }
    throw Error('commit timeout')
  }
  await until(() => mesh.parent && !mesh.parent.visible)
  const state = store.getState(),
    renderer = state.internal.actualRenderer
  if (!gl && !renderer.backend.device) throw Error('WebGPU unavailable. Refusing to benchmark the fallback as WebGPU.')
  const flush = () => (gl ? renderer.getContext().finish() : renderer.backend.device.queue.onSubmittedWorkDone())
  const draw = () => {
    advance((frame += 17), true, store.getState())
    if (store.getState().error) throw store.getState().error
  }
  draw()
  await flush()
  root.render(show(true))
  await until(() => mesh.parent?.visible)
  draw()
  await flush()
  const framed = []
  root.render(<primitive object={mesh} onFramed={(value) => framed.push(value)} />)
  await until(() => mesh.parent?.isScene && !mesh.occlusionTest)
  const rig = new T.Group()
  state.scene.add(rig)
  rig.add(state.camera)
  rig.position.x = 100
  draw()
  const outside = !state.frustum.containsPoint(new T.Vector3())
  rig.position.x = 0
  draw()
  const inside = state.frustum.containsPoint(new T.Vector3())
  const sameFrame = outside && inside && framed.join(',') === 'false,true'
  state.scene.add(state.camera)
  state.scene.remove(rig)
  let dprNotifications = 0
  const unsubscribe = store.subscribe(() => dprNotifications++)
  for (let i = 0; i < 100; i++) store.getState().setDpr([1, 1])
  unsubscribe()
  let count = 0,
    render = renderer.render.bind(renderer)
  renderer.render = (...args) => {
    count++
    return render(...args)
  }
  const counts = []
  for (const fps of [10, 30, undefined]) {
    await root.configure({ ...props, scheduler: { fps } })
    count = 0
    for (let i = 0; i < 12; i++) draw()
    await flush()
    counts.push(count)
  }
  const samples = []
  for (let j = 0; j < 9; j++) {
    let start = performance.now()
    for (let i = 0; i < 10; i++) {
      mesh.rotation.y += 0.02
      draw()
    }
    await flush()
    if (j > 1) samples.push((performance.now() - start) / 10)
  }
  const result = {
    backend: gl ? 'WebGL' : 'WebGPU',
    visible,
    sameFrame,
    outside,
    inside,
    framed,
    dprNotifications,
    restored: mesh.occlusionTest === undefined,
    counts,
    medianMsPerFrame: samples.sort((a, b) => a - b)[3],
  }
  root.unmount()
  mesh.geometry.dispose()
  mesh.material.dispose()
  return result
}

function projectionCheck() {
  // Compare both extractors to homogeneous clipping, independent of Three's plane extraction.
  const f = new T.Frustum(),
    g = new T.Frustum(),
    p = new T.Vector3(),
    q = new T.Vector4()
  let seed = 99,
    rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296,
    total = 0,
    errors = [0, 0]
  for (let ortho of [true, false])
    for (let coord of [T.WebGLCoordinateSystem, T.WebGPUCoordinateSystem])
      for (let rev of [false, true])
        for (let j = 0; j < 10; j++) {
          let n = 0.01 + rand() * 2,
            far = n * (10 + rand() * 500),
            c = ortho
              ? new T.OrthographicCamera(-2, 3, 1, -2, n, far)
              : new T.PerspectiveCamera(30 + rand() * 90, 1.7, n, far)
          c.position.set(4, 5, 6)
          c.rotation.set(rand(), rand(), rand())
          c.coordinateSystem = coord
          Object.defineProperty(c, 'reversedDepth', { value: rev })
          c.updateProjectionMatrix()
          c.updateMatrixWorld()
          f.setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse))
          updateFrustum(c, g)
          for (let i = 0; i < 2000; i++) {
            let d = n * Math.pow((2 * far) / n, rand()) * 0.75,
              scale = ortho ? 2 : d
            p.set((rand() - 0.5) * scale, (rand() - 0.5) * scale, -d).applyMatrix4(c.matrixWorld)
            q.set(p.x, p.y, p.z, 1).applyMatrix4(c.matrixWorldInverse).applyMatrix4(c.projectionMatrix)
            const exp =
              Math.abs(q.x) <= q.w &&
              Math.abs(q.y) <= q.w &&
              q.z <= q.w &&
              q.z >= (rev || coord === T.WebGPUCoordinateSystem ? 0 : -q.w)
            errors[0] += +(exp !== f.containsPoint(p))
            errors[1] += +(exp !== g.containsPoint(p))
            total++
          }
        }

  return { total, defaultPlaneErrors: errors[0], fiberErrors: errors[1] }
}
async function main() {
  const report = { revision: T.REVISION, projection: projectionCheck(), renderers: [] }
  for (const gl of [true, false]) {
    try {
      report.renderers.push(await rendererCheck(gl))
    } catch (e) {
      report.renderers.push({ error: String(e) })
    }
  }
  report.passed =
    report.projection.fiberErrors === 0 &&
    report.renderers.every(
      (r) =>
        r.sameFrame &&
        r.dprNotifications === 0 &&
        r.restored &&
        r.visible.join(',') === 'false,true' &&
        r.counts.join(',') === '2,6,12',
    )
  const pre = document.createElement('pre')
  pre.textContent = JSON.stringify(report, null, 2)
  document.body.appendChild(pre)
  return report
}
window.report = main()
