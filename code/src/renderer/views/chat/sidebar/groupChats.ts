import type { ChatMeta } from '../../../../shared/chat'

export type GroupKey = 'today' | 'yesterday' | 'last7' | 'older'

export interface ChatGroup {
  key: GroupKey
  chats: ChatMeta[]
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function groupChats(chats: ChatMeta[], now: number = Date.now()): ChatGroup[] {
  const todayStart = startOfDay(now)
  const yesterdayStart = todayStart - MS_PER_DAY
  const last7Start = todayStart - 7 * MS_PER_DAY

  const buckets: Record<GroupKey, ChatMeta[]> = {
    today: [],
    yesterday: [],
    last7: [],
    older: [],
  }

  for (const c of chats) {
    if (c.updatedAt >= todayStart) buckets.today.push(c)
    else if (c.updatedAt >= yesterdayStart) buckets.yesterday.push(c)
    else if (c.updatedAt >= last7Start) buckets.last7.push(c)
    else buckets.older.push(c)
  }

  const order: GroupKey[] = ['today', 'yesterday', 'last7', 'older']
  return order
    .filter(key => buckets[key].length > 0)
    .map(key => ({
      key,
      chats: buckets[key].sort((a, b) => b.updatedAt - a.updatedAt),
    }))
}
