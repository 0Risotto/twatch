import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { Link2 } from 'lucide-react'

import { isTorrentInput } from '@/lib/format'

import { useAppStore } from '@/store/app'
import { useUiStore } from '@/store/ui'

import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'

import { PreviewDialog, type PreviewTarget } from './PreviewDialog'

export function AddTorrentDialog() {
  const open = useUiStore(state => state.addTorrentOpen)
  const setOpen = useUiStore(state => state.setAddTorrentOpen)
  const addToast = useAppStore(state => state.addToast)
  const navigate = useNavigate()
  const [value, setValue] = useState('')
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setValue('')
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30)
    return () => window.clearTimeout(timer)
  }, [open])

  const submit = () => {
    const trimmed = value.trim()
    if (!trimmed) {
      addToast('info', 'Paste a magnet or type a title to search')
      return
    }
    setOpen(false)
    setValue('')
    if (!isTorrentInput(trimmed)) {
      addToast('info', `Searching for “${trimmed}”`)
      navigate(`/search?q=${encodeURIComponent(trimmed)}`)
      return
    }
    setPreviewTarget({ url: trimmed })
  }

  return (
    <>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Add torrent"
        description="Paste a magnet or .torrent URL to preview the files, or type a title to search the torrent index."
        maxWidth={620}
        className="bg-[var(--surface)] [backdrop-filter:none]"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form="add-torrent-form">
              Preview files
            </Button>
          </>
        }
      >
        <form
          id="add-torrent-form"
          onSubmit={event => {
            event.preventDefault()
            submit()
          }}
          className="space-y-4"
        >
          <div className="relative">
            <Link2 className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-[var(--muted)]" />
            <input
              ref={inputRef}
              value={value}
              onChange={event => setValue(event.target.value)}
              placeholder="magnet:?xt=... or https://example.com/file.torrent"
              aria-label="Magnet link, .torrent URL, or title"
              className="input h-14 pl-12 pr-4 font-mono text-sm"
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[var(--muted)]">
            <span className="flex items-center gap-2">
              <span className="kbd">↵</span> preview files
            </span>
            <span>Type a title to search the torrent index.</span>
          </div>
        </form>
      </Modal>

      <PreviewDialog
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
        onOpen={() => {
          setPreviewTarget(null)
          navigate('/torrent')
        }}
      />
    </>
  )
}
