import type { Range } from './api'

export const ms = (value: number | null) => (value === null ? '–' : `${value} ms`)

/** Округляет вниз, чтобы период со сбоем не выглядел как 100% */
export const percent = (value: number | null) =>
  value === null ? '–' : `${Math.floor(value * 10) / 10}%`

const clock = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit' })
const dayAndHour = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: '2-digit' })

export const time = (at: string, range: Range) =>
  (range === 'week' ? dayAndHour : clock).format(new Date(at))
