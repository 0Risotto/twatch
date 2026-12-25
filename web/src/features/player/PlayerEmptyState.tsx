import { Link } from 'react-router-dom'

import { MonitorPlay, Search } from 'lucide-react'

import { EmptyState } from '@/components/ui/EmptyState'

import { PageHeader } from '@/components/layout/PageHeader'

export function PlayerEmptyState() {
  return (
    <div className="space-y-5">
      <PageHeader
        title="Player"
        actions={
          <Link to="/downloads" className="btn btn-secondary h-9 px-3.5 text-xs">
            Downloads
          </Link>
        }
      />
      <EmptyState
        icon={<MonitorPlay className="size-6" />}
        title="Nothing playing"
        description="Select a file from a torrent or the library to start playback."
        action={
          <Link to="/search" className="btn btn-secondary">
            <Search className="size-4" />
            Search
          </Link>
        }
      />
    </div>
  )
}
