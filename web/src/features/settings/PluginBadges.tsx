import { Badge } from '@/components/ui/Badge'

type PluginBadgeTone = 'neutral' | 'accent' | 'success' | 'warning'

export interface PluginBadgeGroup {
  items: readonly string[]
  tone: PluginBadgeTone
  className: string
}

export function PluginBadges({ groups }: { groups: readonly PluginBadgeGroup[] }) {
  return (
    <>
      {groups.flatMap((group, groupIndex) =>
        group.items.map(item => (
          <Badge
            key={`${group.tone}-${groupIndex}-${item}`}
            tone={group.tone}
            className={group.className}
          >
            {item}
          </Badge>
        )),
      )}
    </>
  )
}
