import { loadGLTF } from '@/loaders/loadGLTF'
import { loadImageAsync } from '@/loaders/loadImage'
import { loadCubeMapImages } from '@/loaders/loadCubeMapImages'
import type { CubeFaces } from '@/rendering/resources/CubeTexture'
import { BALL_SCENE_CONFIG, CORNELL_BOX_CUBEMAP, LUT_PATHS } from '../_config/ballSceneConfig'

/** Match the original PNG unpack orientation before handing raw data to the backend. */
function readEnergyTable(image: HTMLImageElement) {
  const width = image.naturalWidth
  const height = image.naturalHeight
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('HW4 energy table requires a 2D canvas')
  context.setTransform(1, 0, 0, -1, 0, height)
  context.drawImage(image, 0, 0)
  return {
    width,
    height,
    data: new Uint8Array(context.getImageData(0, 0, width, height).data.buffer)
  }
}

export async function loadHW4Assets(signal: AbortSignal) {
  signal.throwIfAborted()
  const model = BALL_SCENE_CONFIG.modelConfigs[0]!
  const [parts, energy, average, images] = await Promise.all([
    loadGLTF(model.path, model.name),
    loadImageAsync(LUT_PATHS.BALL_GGX_E_LUT),
    loadImageAsync(LUT_PATHS.BALL_GGX_Eavg_LUT),
    loadCubeMapImages(CORNELL_BOX_CUBEMAP)
  ])
  // Shared loaders may finish after the user has selected another homework.
  signal.throwIfAborted()
  if (!parts.length) throw new Error('HW4 ball model has no mesh parts')
  const [px, nx, py, ny, pz, nz] = images
  if (!px || !nx || !py || !ny || !pz || !nz) throw new Error('HW4 CornellBox needs six faces')
  const faces: CubeFaces<HTMLImageElement> = [px, nx, py, ny, pz, nz]
  return { parts, faces, energy: readEnergyTable(energy), average: readEnergyTable(average) }
}
