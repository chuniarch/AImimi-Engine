import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { translateSource, verifyCommentOnly } from './comments.mjs'

const { values } = parseArgs({
  options: {
    repo: { type: 'string', default: '.' },
    ref: { type: 'string', default: 'HEAD' },
    preview: { type: 'string' },
    'english-source': { type: 'string' }
  }
})
if (!values.preview && !values['english-source']) {
  throw new Error('Pass --preview <html-path> or --english-source <ts-path>')
}

const git = (...args) => execFileSync('git', ['-C', values.repo, ...args], { encoding: 'utf8' })
const revision = git('rev-parse', '--verify', '--end-of-options', `${values.ref}^{commit}`).trim()
const path = 'src/simulation/flip/FlipSolver3D.ts'
const chinese = git('show', `${revision}:${path}`)
const translations = JSON.parse(readFileSync(new URL('flip-solver.json', import.meta.url), 'utf8'))
const english = translateSource(chinese, translations)
verifyCommentOnly(chinese, english)

if (values.preview) {
  const template = readFileSync(new URL('reader.html', import.meta.url), 'utf8')
  const payload = JSON.stringify({ path, revision, chinese, english }).replaceAll('<', '\\u003c')
  writeFileSync(
    values.preview,
    template.replace('<!--SOURCE-DATA-->', () => payload)
  )
}
if (values['english-source']) writeFileSync(values['english-source'], english)
console.log(`Verified comment-only translation of ${path} at ${revision.slice(0, 8)}`)
