import { Pane } from 'tweakpane'

/** GUI Stack 的 DOM 容器 ID（与 index.html 中的 id 对应） */
const STACK_ID = 'gui-stack'

function getStack(): HTMLElement | null {
  const el = document.getElementById(STACK_ID)
  if (!el) console.warn(`[mountGUI] #${STACK_ID} not found in DOM`)
  return el
}

export function mountPane(title?: string): Pane {
  const stack = getStack()
  return new Pane({
    title,
    container: stack ?? undefined // 没有 stack 时 fallback 到 auto-place
  })
}

/** 自定义容器持有根元素；同时释放面板绑定与监听器。 */
export function unmountPane(pane: Pane): void {
  pane.element.remove()
  pane.dispose()
}
