import * as T from 'three/webgpu'
import { updateFrustum } from '../packages/fiber/src/core/utils/three'
import { registerThree } from '../packages/fiber/src/core/three'
import { checkVisibility as base } from 'baseline-visibility'
import { checkVisibility as candidate } from '../packages/fiber/src/core/visibility'
registerThree(T)
const measure = (gl) => {
  const camera = new T.PerspectiveCamera(60, 1, 1, 100)
  camera.coordinateSystem = gl ? T.WebGLCoordinateSystem : T.WebGPUCoordinateSystem
  camera.updateProjectionMatrix()
  const objects = new Map(),
    scene = new T.Scene(),
    geom = new T.BoxGeometry(),
    mat = new T.MeshBasicMaterial()
  const state = {
    camera,
    frustum: new T.Frustum(),
    internal: { visibilityRegistry: objects, occlusionCache: new Map(), occlusionEnabled: true },
  }
  for (let i = 0; i < 1000; i++) {
    const object = new T.Mesh(geom, mat)
    object.position.set((i % 20) - 10, (((i / 20) | 0) % 20) - 10, -8)
    scene.add(object)
    objects.set(i, { object })
  }
  const results = {}
  for (let type of ['onFramed', 'onVisible', 'onOccluded']) {
    let hits = 0
    for (const entry of objects.values()) {
      entry.handlers = { [type]: () => hits++ }
      state.internal.occlusionCache.set(entry.object, false)
    }
    const runs = [[], []]
    for (let i = 0; i < 22; i++)
      for (const j of [i % 2, 1 - (i % 2)]) {
        let t = performance.now()
        for (let k = 0; k < 50; k++) {
          if (j) camera.updateWorldMatrix(true, false)
          updateFrustum(camera, state.frustum)
          if (j) candidate(state, state.frustum)
          else base(state)
        }
        if (i >= 5) runs[j].push((performance.now() - t) / 50)
      }
    results[type] = { medianMsBeforeAfter: runs.map((a) => a.sort((a, b) => a - b)[8]), hits }
  }
  return { gl, results }
}
const measurements = [measure(true), measure(false)]
window.report = {
  measurements,
  passed: measurements.every(({ results }) => Object.values(results).every((r) => r.hits === 1000)),
}
