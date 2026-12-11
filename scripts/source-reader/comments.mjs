import ts from 'typescript'

const chinese = /\p{Script=Han}/u
const specialComment = /@|\b(?:copyright|license|spdx|eslint|prettier|biome|istanbul|c8 ignore)\b/i

function proseComments(source) {
  const file = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true)
  if (file.parseDiagnostics.length) {
    throw new Error('Expected syntactically valid TypeScript')
  }

  const comments = new Map()
  function visit(node) {
    for (const range of ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []) {
      const raw = source.slice(range.pos, range.end)
      const match = /^(\/\/ |\/\*\* )([^\r\n\u2028\u2029]+?)( \*\/)?$/.exec(raw)
      if (!match || (match[1] === '/** ') !== Boolean(match[3])) continue
      const [, marker, prose, closing = ''] = match
      if (!chinese.test(prose) || specialComment.test(prose)) continue

      const { line, character } = file.getLineAndCharacterOfPosition(range.pos)
      const indent = source.slice(range.pos - character, range.pos)
      const nextLine = source.indexOf('\n', range.end)
      const trailing = source.slice(range.end, nextLine < 0 ? source.length : nextLine)
      if (indent.trim() || trailing.trim()) continue
      comments.set(line, { prefix: indent + marker, prose, suffix: closing + trailing })
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return comments
}

function checkTranslation(original, translated) {
  if (
    typeof translated !== 'string' ||
    !translated ||
    translated !== translated.trim() ||
    /[\r\n\u2028\u2029]/.test(translated) ||
    translated.includes('*/') ||
    specialComment.test(translated) ||
    chinese.test(translated)
  ) {
    throw new Error(`Invalid single-line English annotation for: ${original}`)
  }
  const numbers = (text) => (text.match(/\d+(?:[./]\d+)*/g) ?? []).join(' ')
  if (numbers(original) !== numbers(translated)) {
    throw new Error(`The translation changed a number in: ${original}`)
  }
}

export function translateSource(source, translations) {
  const lines = source.split('\n')
  for (const [line, { prefix, prose, suffix }] of proseComments(source)) {
    if (!Object.hasOwn(translations, prose)) {
      throw new Error(`Missing reviewed translation at line ${line + 1}: ${prose}`)
    }
    const translated = translations[prose]
    checkTranslation(prose, translated)
    lines[line] = prefix + translated + suffix
  }
  return lines.join('\n')
}

export function verifyCommentOnly(source, candidate) {
  const originalLines = source.split('\n')
  const candidateLines = candidate.split('\n')
  const comments = proseComments(source)
  if (originalLines.length !== candidateLines.length) {
    throw new Error('Translation changed the number of source lines')
  }

  originalLines.forEach((originalLine, line) => {
    const translatedLine = candidateLines[line]
    const comment = comments.get(line)
    if (!comment) {
      if (originalLine !== translatedLine) throw new Error(`Unexpected edit at line ${line + 1}`)
      return
    }
    const { prefix, prose, suffix } = comment
    if (!translatedLine.startsWith(prefix) || !translatedLine.endsWith(suffix)) {
      throw new Error(`Translation changed the comment boundary at line ${line + 1}`)
    }
    checkTranslation(
      prose,
      translatedLine.slice(prefix.length, translatedLine.length - suffix.length)
    )
  })

  const compilerOptions = { target: ts.ScriptTarget.ESNext, removeComments: true }
  const transpile = (text) => ts.transpileModule(text, { compilerOptions }).outputText
  if (transpile(source) !== transpile(candidate)) {
    throw new Error('Translation changed the JavaScript output')
  }
}
