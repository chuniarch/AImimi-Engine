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
