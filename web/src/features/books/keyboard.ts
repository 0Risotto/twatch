export type ReaderKeyAction = 'next' | 'prev' | 'up' | 'down' | 'first' | 'last'

function isInteractive(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(
    target.closest(
      'input, textarea, select, button, a, summary, [contenteditable="true"], [role="textbox"], [role="slider"]',
    ),
  )
}

/**
 * Shared page/navigation shortcuts for the reader surface.
 * Works in the parent document and inside an EPUB iframe.
 */
export function readerKeyAction(
  event: KeyboardEvent,
  document = window.document,
): ReaderKeyAction | null {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return null
  if (isInteractive(event.target)) return null

  const selection = document.getSelection()
  if (selection && !selection.isCollapsed) return null

  if (event.key === ' ' && event.shiftKey) return 'prev'
  if (event.shiftKey) return null

  switch (event.key) {
    case 'ArrowDown':
    case 'j':
    case 'J':
      return 'down'
    case 'ArrowUp':
    case 'k':
    case 'K':
      return 'up'
    case 'ArrowRight':
    case 'PageDown':
    case 'n':
    case 'N':
    case ' ':
      return 'next'
    case 'ArrowLeft':
    case 'PageUp':
    case 'p':
    case 'P':
      return 'prev'
    case 'Home':
      return 'first'
    case 'End':
      return 'last'
    default:
      return null
  }
}
