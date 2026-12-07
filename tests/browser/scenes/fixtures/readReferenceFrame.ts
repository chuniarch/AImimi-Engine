import { commands } from 'vitest/browser'

/** RGBA8 in WebGL readPixels order, captured from the pre-cleanup renderer. */
export async function readReferenceFrame(
  name: string,
  width: number,
  height: number
): Promise<Uint8Array> {
  const encoded = await commands.readFile(
    'tests/browser/scenes/fixtures/frames/' + name + '.rgba.gz',
    'base64'
  )
  const compressed = Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0))
  const raw = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'))
  const pixels = new Uint8Array(await new Response(raw).arrayBuffer())
  if (pixels.length !== width * height * 4) throw new Error('Invalid reference frame size: ' + name)
  return pixels
}

/**
 * Captured from the legacy renderer at c62fa90a. Its Cave pass produces
 * distinct frames on Metal, SwiftShader LLVM and SwiftShader Subzero.
 * Both software backends share the HW4 reference within the original pixel limits.
 */
export function legacySceneFramePrefix(gl: WebGLRenderingContext, scene: 'hw3' | 'hw4'): string {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const renderer: unknown = info
    ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
    : gl.getParameter(gl.RENDERER)
  if (typeof renderer === 'string' && renderer.includes('SwiftShader')) {
    if (scene === 'hw4') return 'swiftshader/hw4'
    if (renderer.includes('Subzero')) return 'swiftshader-subzero/hw3'
    if (renderer.includes('LLVM')) return 'swiftshader-llvm/hw3'
  }
  return scene
}
