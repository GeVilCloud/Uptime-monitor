import { mockAdd, mockRemove, mockReport } from './mock'

export type Range = 'hour' | 'day' | 'week'
export type Status = 'up' | 'down' | 'unknown'

/** Проверки за один короткий интервал. Без успешных проверок времена равны null */
export interface Point {
  /** Начало интервала, ISO 8601 */
  at: string
  checks: number
  failed: number
  median_ms: number | null
  p95_ms: number | null
}

interface Stats {
  /** Доля успешных проверок, 0–100. null: проверок не было */
  uptime: number | null
  checks: number
  failed: number
  median_ms: number | null
  /** От старых к новым */
  points: Point[]
}

export interface Website extends Stats {
  id: string
  name: string
  url: string
  /** Добавлен этим пользователем: видит и удаляет его только он */
  is_custom: boolean
  status: Status
  average_ms: number | null
  p95_ms: number | null
  slowest_ms: number | null
}

export interface Report {
  /** По всем сайтам вместе */
  total: Stats
  websites: Website[]
}

export interface NewWebsite {
  name: string
  url: string
  interval_seconds: number
}

export const USE_MOCK = import.meta.env.VITE_USE_MOCK !== 'false'

async function request(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, init)
  if (!response.ok) throw new Error(`Server returned ${response.status}.`)
  return response
}

/** GET /api/report?range=hour|day|week */
export async function getReport(range: Range, signal: AbortSignal): Promise<Report> {
  if (USE_MOCK) return mockReport(range)
  return (await request(`/api/report?range=${range}`, { signal })).json()
}

/** POST /api/websites возвращает id нового сайта. Владельца бэкенд узнаёт по своей куке */
export async function addWebsite(website: NewWebsite): Promise<{ id: string }> {
  if (USE_MOCK) return mockAdd(website)
  const response = await request('/api/websites', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(website),
  })
  return response.json()
}

/** DELETE /api/websites/{id} */
export async function removeWebsite(id: string): Promise<void> {
  if (USE_MOCK) return mockRemove(id)
  await request(`/api/websites/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
