import type { LucideIcon } from 'lucide-react'
import {
  Archive,
  BookOpen,
  Captions,
  Clapperboard,
  Disc3,
  File,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType2,
  Gamepad2,
  type LucideProps,
  Music2,
  Package,
  Presentation,
  Tv,
} from 'lucide-react'

import { cn } from '@/lib/cn'
import { type FileKind, fileKind, mediaKind } from '@/lib/fileKinds'

const ICONS: Record<FileKind, LucideIcon> = {
  movie: Clapperboard,
  tv: Tv,
  audio: Music2,
  image: FileImage,
  subtitle: Captions,
  archive: Archive,
  disc: Disc3,
  pdf: FileText,
  ebook: BookOpen,
  document: FileText,
  spreadsheet: FileSpreadsheet,
  presentation: Presentation,
  code: FileCode2,
  app: Package,
  game: Gamepad2,
  font: FileType2,
  other: File,
}

const TONES: Record<FileKind, string> = {
  movie: 'var(--accent)',
  tv: 'var(--badge-stream)',
  audio: 'var(--warning)',
  image: 'var(--folder)',
  subtitle: 'var(--muted-strong)',
  archive: 'var(--muted)',
  disc: 'var(--info)',
  pdf: 'var(--danger)',
  ebook: 'var(--success)',
  document: 'var(--muted-strong)',
  spreadsheet: 'var(--success)',
  presentation: 'var(--warning)',
  code: 'var(--success)',
  app: 'var(--accent)',
  game: 'var(--badge-stream)',
  font: 'var(--muted-strong)',
  other: 'var(--muted)',
}

export function fileIcon(name: string): LucideIcon {
  return ICONS[fileKind(name)]
}

export function mediaIcon(name: string): LucideIcon {
  const kind = mediaKind(name)
  return kind === 'other' ? Clapperboard : ICONS[kind]
}

export function iconTone(kind: FileKind): string {
  return TONES[kind]
}

export function mediaTone(name: string): string {
  return TONES[mediaKind(name)]
}

interface FileIconProps extends Omit<LucideProps, 'name'> {
  name: string
  className?: string
}

/** Icon for a real file path, inferred from its extension. */
export function FileTypeIcon({ name, className, ...props }: FileIconProps) {
  const kind = fileKind(name)
  const Icon = ICONS[kind]
  return (
    <Icon
      {...props}
      className={cn('shrink-0', className)}
      style={{ color: TONES[kind], ...props.style }}
      aria-hidden
    />
  )
}

/** Icon for a torrent title, which usually has no extension. */
export function MediaIcon({ name, className, ...props }: FileIconProps) {
  const kind = mediaKind(name)
  const Icon = kind === 'other' ? Clapperboard : ICONS[kind]
  return (
    <Icon
      {...props}
      className={cn('shrink-0', className)}
      style={{ color: TONES[kind], ...props.style }}
      aria-hidden
    />
  )
}
