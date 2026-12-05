/** 离散高斯核，截到 5σ；对称归一化保留常量，使用成对线性采样减少 texture fetch。 */
export function emeraldGaussianKernel(
  sigmaMetres: number,
  spacingMetres: number
): readonly number[] {
  if (![sigmaMetres, spacingMetres].every((v) => Number.isFinite(v) && v > 0))
    throw new RangeError('Gaussian lengths must be positive and finite')
  const sigma = sigmaMetres / spacingMetres,
    radius = Math.ceil(5 * sigma)
  if (radius > 512) throw new RangeError('Gaussian footprint exceeds supported ocean domain')
  const weights = Array.from({ length: radius + 1 }, (_, i) => Math.exp(-0.5 * (i / sigma) ** 2))
  const sum = weights[0]! + 2 * weights.slice(1).reduce((a, b) => a + b, 0)
  return weights.map((w) => w / sum)
}
export function createEmeraldGaussianFragment(sigmaMetres: number, spacingMetres: number): string {
  const w = emeraldGaussianKernel(sigmaMetres, spacingMetres)
  const number = (n: number) => n.toExponential(12)
  const pairs: string[] = []
  for (let i = 1; i < w.length; i += 2) {
    const a = w[i]!,
      b = w[i + 1] ?? 0,
      sum = a + b,
      offset = i + b / sum
    pairs.push(
      `result += ${number(sum)} * (texture2D(uSource,uv+uAxis*${number(offset)})+texture2D(uSource,uv-uAxis*${number(offset)}));`
    )
  }
  return `precision highp float;precision highp sampler2D;varying vec2 uv;
uniform sampler2D uSource;uniform vec2 uAxis;
void main(){vec4 result=texture2D(uSource,uv)*${number(w[0]!)};${pairs.join('\n')}gl_FragColor=result;}`
}
