import type { NewWebsite, Point, Range, Report, Website } from './api'

interface Site {
  id: string
  name: string
  url: string
  /** Обычное время ответа */
  ms: number
  is_custom: boolean
}

const BASE: Site[] = (
  [
    ['google', 'Google', 'https://www.google.com/', 116],
    ['youtube', 'YouTube', 'https://www.youtube.com/', 140],
    ['instagram', 'Instagram', 'https://www.instagram.com/', 122],
    ['tiktok', 'TikTok', 'https://www.tiktok.com/', 293],
    ['facebook', 'Facebook', 'https://www.facebook.com/', 116],
    ['discord', 'Discord', 'https://discord.com/', 74],
    ['steam', 'Steam', 'https://store.steampowered.com/', 272],
    ['x', 'X', 'https://x.com/', 168],
    ['reddit', 'Reddit', 'https://www.reddit.com/', 54],
    ['twitch', 'Twitch', 'https://www.twitch.tv/', 672],
    ['netflix', 'Netflix', 'https://www.netflix.com/', 542],
    ['github', 'GitHub', 'https://github.com/', 52],
  ] as const
).map(([id, name, url, ms]) => ({ id, name, url, ms, is_custom: false }))

const STORAGE = 'uptime_demo_sites'
const MINUTE = 60_000
const RANGES: Record<Range, { step: number; count: number }> = {
  hour: { step: 2 * MINUTE, count: 30 },
  day: { step: 60 * MINUTE, count: 24 },
  week: { step: 360 * MINUTE, count: 28 },
}
const CHECKS_PER_POINT = 4
const startedAt = Date.now()

let custom: Site[] = read()

function read(): Site[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE) ?? '[]')
  } catch {
    return []
  }
}

function save(next: Site[]) {
  custom = next
  try {
    localStorage.setItem(STORAGE, JSON.stringify(next))
  } catch {
    // Хранилище недоступно: сайты проживут до перезагрузки
  }
}

/** Постоянное «случайное» число 0–1, чтобы график не прыгал при каждом обновлении */
function noise(seed: string): number {
  let hash = 2166136261
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507)
  return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296
}

/** GitHub «падает» на 30 секунд через 20 секунд после открытия и потом раз в 3 минуты */
function isDown(id: string): boolean {
  const second = ((Date.now() - startedAt) / 1000) % 180
  return id === 'github' && second >= 20 && second < 50
}

/** Все проверки сайта: по каждому интервалу список времён ответа, null означает сбой */
function checksOf(site: Site, range: Range): (number | null)[][] {
  const { step, count } = RANGES[range]
  const last = Math.floor(Date.now() / step)
  return Array.from({ length: count }, (_, i) => {
    const failing = i === count - 1 && isDown(site.id)
    return Array.from({ length: CHECKS_PER_POINT }, (_, n) => {
      const seed = `${site.id}:${range}:${last - count + 1 + i}:${n}`
      const peak = noise(`peak:${seed}`) > 0.96 ? 0.5 : 0
      return failing ? null : Math.round(site.ms * (0.88 + noise(seed) * 0.26 + peak))
    })
  })
}

function summarize(checks: (number | null)[]) {
  const times = checks.flatMap((ms) => ms ?? []).sort((a, b) => a - b)
  const at = (share: number) => times[Math.ceil(times.length * share) - 1] ?? null
  return {
    checks: checks.length,
    failed: checks.length - times.length,
    uptime: checks.length ? (times.length / checks.length) * 100 : null,
    average_ms: times.length
      ? Math.round(times.reduce((sum, ms) => sum + ms, 0) / times.length)
      : null,
    median_ms: at(0.5),
    p95_ms: at(0.95),
    slowest_ms: at(1),
  }
}

function toPoints(buckets: (number | null)[][], range: Range): Point[] {
  const { step, count } = RANGES[range]
  const last = Math.floor(Date.now() / step)
  return buckets.map((bucket, i) => {
    const { checks, failed, median_ms, p95_ms } = summarize(bucket)
    const at = new Date((last - count + 1 + i) * step).toISOString()
    return { at, checks, failed, median_ms, p95_ms }
  })
}

const delay = () => new Promise((resolve) => setTimeout(resolve, 250))

/** ?mock=error в адресе показывает состояние ошибки */
export async function mockReport(range: Range): Promise<Report> {
  await delay()
  if (new URLSearchParams(location.search).get('mock') === 'error') {
    throw new Error('Demo error.')
  }

  const sites = [...BASE, ...custom]
  const checks = sites.map((site) => checksOf(site, range))
  const websites = sites.map(({ id, name, url, is_custom }, i): Website => ({
    id,
    name,
    url,
    is_custom,
    status: isDown(id) ? 'down' : 'up',
    ...summarize(checks[i].flat()),
    points: toPoints(checks[i], range),
  }))
  const together = Array.from({ length: RANGES[range].count }, (_, i) =>
    checks.flatMap((buckets) => buckets[i]),
  )
  return {
    total: { ...summarize(together.flat()), points: toPoints(together, range) },
    websites,
  }
}

export async function mockAdd({ name, url }: NewWebsite): Promise<{ id: string }> {
  await delay()
  const id = `custom-${Date.now().toString(36)}`
  save([...custom, { id, name, url, ms: 80 + Math.round(noise(url) * 200), is_custom: true }])
  return { id }
}

export async function mockRemove(id: string): Promise<void> {
  await delay()
  save(custom.filter((site) => site.id !== id))
}
