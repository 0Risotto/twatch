import { Link } from 'react-router-dom'

import { Compass, Home } from 'lucide-react'

import { EmptyState } from '@/components/ui/EmptyState'

export function NotFoundPage() {
  return (
    <div className="grid min-h-[60vh] place-items-center">
      <EmptyState
        icon={<Compass className="size-6" />}
        title="Page not found"
        description="The page may have moved or the link is outdated."
        action={
          <Link to="/" className="btn btn-primary">
            <Home className="size-4" />
            Back home
          </Link>
        }
      />
    </div>
  )
}
