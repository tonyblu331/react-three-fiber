// Same one-plane fixture for both catalogue strategies. No renderer fallback is accepted.
import { createRoot, extend, advance } from '../packages/fiber/src'
import { Mesh, PlaneGeometry, MeshBasicMaterial, RenderTarget } from 'three/webgpu'
extend({ Mesh, PlaneGeometry, MeshBasicMaterial })
window.report = (async () => {
  const canvas = document.createElement('canvas')
  const root = createRoot(canvas)
  try {
    await root.configure({ size: { width: 64, height: 64, left: 0, top: 0 }, frameloop: 'never', dpr: 1 })
    const store = root.render(
      <mesh>
        <planeGeometry args={[4, 4]} />
        <meshBasicMaterial color="red" toneMapped={false} />
      </mesh>,
    )
    for (let i = 0; i < 100 && !store.getState().scene.children.some((x) => x.isMesh); i++)
      await new Promise(requestAnimationFrame)
    const state = store.getState()
    if (!state.internal.actualRenderer.backend.device) throw Error('WebGPU device unavailable')
    const renderer = state.internal.actualRenderer
    const target = new RenderTarget(64, 64)
    renderer.setRenderTarget(target)
    let pixel
    try {
      advance(17, true, state)
      if (store.getState().error) throw store.getState().error
      pixel = Array.from(await renderer.readRenderTargetPixelsAsync(target, 32, 32, 1, 1)).slice(0, 4)
    } finally {
      renderer.setRenderTarget(null)
      target.dispose()
    }
    return { pixel, passed: pixel[0] > 240 && pixel[1] < 10 && pixel[2] < 10 && pixel[3] === 255 }
  } finally {
    root.unmount()
  }
})()
