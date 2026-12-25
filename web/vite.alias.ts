import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const alias = {
  '@': path.resolve(fileURLToPath(new URL('.', import.meta.url)), 'src'),
}
