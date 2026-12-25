import { PageHeader } from '@/components/layout/PageHeader'

import { CatalogSearchExperience } from '@/features/catalog/CatalogSearchExperience'

export function SearchPage() {
  return (
    <div className="space-y-8">
      <PageHeader title="Search" />
      <CatalogSearchExperience autoFocus />
    </div>
  )
}
