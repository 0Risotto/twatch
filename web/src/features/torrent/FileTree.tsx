import { ChevronDown, ChevronRight, Eye, Folder, FolderOpen, Pencil, Play } from 'lucide-react'

import type { FileSnapshot } from '@/types/api'

import { canPreview, fileKind, previewLabel } from '@/lib/fileKinds'
import { formatBytes } from '@/lib/format'

import { Badge } from '@/components/ui/Badge'
import { IconButton } from '@/components/ui/Button'
import { FileTypeIcon } from '@/components/ui/FileIcon'
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox'

import type { FolderInfo, TreeRow } from '@/features/torrent/tree'

export function Checkbox({
  checked,
  indeterminate,
  onChange,
  label,
}: {
  checked: boolean
  indeterminate?: boolean
  onChange: () => void
  label: string
}) {
  return (
    <SelectionCheckbox
      checked={checked}
      indeterminate={indeterminate}
      onChange={onChange}
      label={label}
    />
  )
}

function FileBadges({ file }: { file: FileSnapshot }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {file.downloading && (
        <Badge tone="download" dot>
          downloading
        </Badge>
      )}
      {file.complete && <Badge tone="success">local</Badge>}
      {file.watched && <Badge tone="stream">watched</Badge>}
      {file.downloaded && !file.complete && <Badge tone="success">saved</Badge>}
    </span>
  )
}

export function TreeRowView({
  row,
  expanded,
  onToggleFolder,
  onToggleFile,
  onToggleFolderSelection,
  onOpen,
  onRename,
}: {
  row: TreeRow
  expanded: Set<string>
  onToggleFolder: (path: string) => void
  onToggleFile: (file: FileSnapshot) => void
  onToggleFolderSelection: (folder: FolderInfo) => void
  onOpen: (index: number) => void
  onRename: (index: number, name: string) => void
}) {
  const indent = row.depth * 18

  if (row.type === 'folder' && row.folder) {
    const folder = row.folder
    const isOpen = expanded.has(folder.path)
    const all = folder.selected === folder.fileIndices.length && folder.fileIndices.length > 0
    const some = folder.selected > 0 && !all
    return (
      <div
        className="group flex h-[42px] items-center gap-2 rounded-[6px] px-2 hover:bg-[var(--hover)]"
        style={{ paddingLeft: indent + 8 }}
        onClick={() => onToggleFolder(folder.path)}
        role="treeitem"
        aria-expanded={isOpen}
        tabIndex={0}
      >
        <Checkbox
          checked={all}
          indeterminate={some}
          onChange={() => onToggleFolderSelection(folder)}
          label={`Select folder ${folder.path}`}
        />
        <span className="grid size-6 place-items-center text-[var(--folder)]">
          {isOpen ? <FolderOpen className="size-4" /> : <Folder className="size-4" />}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--fg)]">
          {row.name}/
        </span>
        <span className="font-mono text-[10px] tabular text-[var(--faint)]">
          {folder.selected}/{folder.fileIndices.length} · {formatBytes(folder.size)}
        </span>
        <span className="text-[var(--muted)]">
          {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </span>
      </div>
    )
  }

  const file = row.file!
  const kind = fileKind(file.name)
  const previewable = canPreview(kind)
  const RowOpenIcon = kind === 'image' ? Eye : Play
  return (
    <div
      className="group flex h-[42px] items-center gap-2 rounded-[6px] px-2 hover:bg-[var(--hover)]"
      style={{ paddingLeft: indent + 30 }}
      onClick={() => onToggleFile(file)}
      role="treeitem"
      tabIndex={0}
    >
      <Checkbox
        checked={file.selected}
        onChange={() => onToggleFile(file)}
        label={`Select ${file.name}`}
      />
      <span className="grid size-6 place-items-center text-[var(--muted)]">
        <FileTypeIcon name={file.name} className="size-4" />
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--fg)]">{row.name}</span>
      <FileBadges file={file} />
      <span className="hidden w-20 text-right font-mono text-[10px] tabular text-[var(--faint)] sm:inline">
        {formatBytes(file.size)}
      </span>
      <span className="flex items-center opacity-0 transition-opacity group-hover:opacity-100">
        {previewable && (
          <IconButton
            label={`${previewLabel(kind)} ${row.name}`}
            size="sm"
            onClick={event => {
              event.stopPropagation()
              onOpen(file.index)
            }}
          >
            <RowOpenIcon className="size-3.5" />
          </IconButton>
        )}
        <IconButton
          label={`Rename ${row.name}`}
          size="sm"
          onClick={event => {
            event.stopPropagation()
            onRename(file.index, file.name)
          }}
        >
          <Pencil className="size-3.5" />
        </IconButton>
      </span>
      {!file.selected && <span className="w-[52px] shrink-0 sm:hidden" />}
    </div>
  )
}
