import type { ReaderProgress, ReaderSettings } from './types'

export const HIGHLIGHT_COLORS = ['#f6d365', '#8bd3dd', '#f6a6c1', '#b8e986']
export const DEFAULT_HIGHLIGHT_COLOR = HIGHLIGHT_COLORS[0]
export const FONT_SIZE_MIN = 70
export const FONT_SIZE_MAX = 180
export const FONT_SIZE_STEP = 10
export const DEFAULT_READER_SETTINGS: ReaderSettings = { fontSize: 100, spread: false }
export const DEFAULT_PROGRESS: ReaderProgress = { locator: '', percent: 0, label: 'Not started' }
export const COPY_FEEDBACK_MS = 1500
export const DEFAULT_PDF_LOCATOR = 'page:1'
