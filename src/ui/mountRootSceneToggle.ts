import '@/styles/root-scene-toggle.css'

type RootScene = 'games202' | 'ocean' | 'ocean-swell' | 'ocean-navy'

export function readRootScene(query: URLSearchParams): RootScene {
  const scene = query.get('scene')
  if (scene === 'ocean-swell' || scene === 'ocean-navy') return scene
  if (scene === 'ocean' || scene === 'sea-of-thieves') return 'ocean'
  return 'games202'
}

/** Keep the visible URL and the scene switcher's shareable links on the same settings. */
export function replaceRootSceneParameter(name: string, value: string | null): void {
  function withParameter(href: string): URL {
    const url = new URL(href)
    if (value === null) url.searchParams.delete(name)
    else url.searchParams.set(name, value)
    return url
  }
  window.history.replaceState(window.history.state, '', withParameter(window.location.href))
  for (const link of document.querySelectorAll<HTMLAnchorElement>('.root-scene-links a'))
    link.href = withParameter(link.href).href
}

/** 根场景共用主页；浏览器导航支持书签、后退及在新标签页打开。 */
export function mountRootSceneToggle(current: RootScene): () => void {
  const nav = document.createElement('nav')
  nav.className = 'root-scene-links'
  nav.setAttribute('aria-label', '场景切换')

  const destinations: [RootScene, string][] = [
    ['games202', '切换到 Games202'],
    ['ocean', '切换到 Ocean'],
    ['ocean-swell', '低日照涌浪'],
    ['ocean-navy', '深蓝风浪']
  ]
  for (const [scene, label] of destinations) {
    if (scene === current) continue
    const url = new URL(window.location.href)
    url.searchParams.set('scene', scene)
    const link = document.createElement('a')
    link.className = 'root-scene-toggle'
    link.textContent = label
    link.href = url.href
    nav.append(link)
  }
  document.body.append(nav)
  return () => nav.remove()
}
