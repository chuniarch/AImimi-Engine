import assert from 'node:assert/strict'
import test from 'node:test'
import { translateSource, verifyCommentOnly } from './comments.mjs'

const source = [
  '/** 固定步长求解器。 */',
  'class FlipSolver3D {',
  '  /** 每次推进 1/120 秒。 */',
  '  step() {',
  '    // 读取粒子的位置。',
  '    const label = "// 中文字符串"',
  '    // @ts-expect-error 保留原指令',
  '    missing(label)',
  '    return 1 / 120',
  '  }',
  '}',
  ''
].join('\r\n')

const translations = {
  '固定步长求解器。': 'Fixed-step solver.',
  '每次推进 1/120 秒。': 'Advance by 1/120 second.',
  '读取粒子的位置。': 'Read the particle positions.'
}

test('replaces only complete standalone prose comments and preserves CRLF', () => {
  const english = translateSource(source, translations)
  const expected = [
    '/** Fixed-step solver. */',
    'class FlipSolver3D {',
    '  /** Advance by 1/120 second. */',
    '  step() {',
    '    // Read the particle positions.',
    '    const label = "// 中文字符串"',
    '    // @ts-expect-error 保留原指令',
    '    missing(label)',
    '    return 1 / 120',
    '  }',
    '}',
    ''
  ].join('\r\n')
  assert.equal(english, expected)
  assert.doesNotThrow(() => verifyCommentOnly(source, english))
})

test('reports edited Chinese prose whose translation is missing', () => {
  const edited = source.replace('每次推进 1/120 秒。', '每个子步推进 1/120 秒。')
  assert.throws(() => translateSource(edited, translations), /每个子步推进 1\/120 秒/)
})

test('rejects a changed timestep, compiler directive, and comment with code after it', () => {
  const english = translateSource(source, translations)
  assert.throws(() => verifyCommentOnly(source, english.replace('return 1 / 120', 'return 1 / 60')))
  assert.throws(() => verifyCommentOnly(source, english.replace('@ts-expect-error', '@ts-ignore')))
  assert.throws(() =>
    translateSource(source, {
      ...translations,
      '每次推进 1/120 秒。': 'Escape */ const changed = true'
    })
  )
  assert.throws(() =>
    translateSource(source, {
      ...translations,
      '读取粒子的位置。': 'Read the particles.\nreturn 0'
    })
  )
})

test('rejects changing a numeric literal in the translated explanation', () => {
  assert.throws(
    () =>
      translateSource(source, {
        ...translations,
        '每次推进 1/120 秒。': 'Advance by 1/60 second.'
      }),
    /number/
  )
})
