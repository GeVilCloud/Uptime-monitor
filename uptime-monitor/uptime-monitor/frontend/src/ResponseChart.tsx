import { useState, type PointerEvent } from 'react'
import type { Point, Range } from './api'
import { ms, time } from './format'

const SERIES = [
  { key: 'median_ms', className: 'median', label: 'Median' },
  { key: 'p95_ms', className: 'p95', label: '95th' },
] as const

export function ResponseChart({ points, range }: { points: Point[]; range: Range }) {
  const [hover, setHover] = useState<number | null>(null)

  const highest = Math.max(1, ...points.map((point) => point.p95_ms ?? 0))
  const step = niceStep(highest / 4)
  const top = step * Math.ceil(highest / step)
  const x = (i: number) => (i / Math.max(1, points.length - 1)) * 100
  const y = (value: number) => 100 - (value / top) * 100
  const active = hover === null ? undefined : points[hover]

  function track(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    const i = Math.round(((event.clientX - box.left) / box.width) * (points.length - 1))
    setHover(Math.min(points.length - 1, Math.max(0, i)))
  }

  return (
    <div className="card">
      <h3>Response time in ms, all websites</h3>
      <p className="legend">
        <span className="median">Median</span>
        <span className="p95">95th percentile (95% were faster)</span>
      </p>
      <div
        className="plot"
        role="img"
        aria-label="Response time over time. The same numbers are in the table under Show numbers over time."
        onPointerMove={track}
        onPointerDown={track}
        onPointerLeave={() => setHover(null)}
      >
        {Array.from({ length: Math.round(top / step) + 1 }, (_, n) => (
          <span key={n} className="grid" style={{ top: `${y(n * step)}%` }}>
            {n * step}
          </span>
        ))}
        {points.map(
          (point, i) =>
            i % 3 === 0 && (
              <span
                key={point.at}
                className={`tick ${i % 12 === 0 ? 'major' : i % 6 === 0 ? '' : 'minor'}`}
                style={{ left: `${x(i)}%` }}
              >
                {time(point.at, range)}
              </span>
            ),
        )}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          {SERIES.map(({ key, className }) => (
            <path
              key={key}
              className={className}
              vectorEffect="non-scaling-stroke"
              d={points
                .map((point, i) => {
                  const value = point[key]
                  if (value === null) return ''
                  const start = i === 0 || points[i - 1][key] === null
                  return `${start ? 'M' : 'L'}${x(i)} ${y(value)}`
                })
                .join('')}
            />
          ))}
        </svg>
        {SERIES.map(({ key, className, label }) => {
          const i = points.findLastIndex((point) => point[key] !== null)
          const value = points[i]?.[key]
          return (
            value != null && (
              <span
                key={key}
                className={`end ${className}`}
                style={{ left: `${x(i)}%`, top: `${y(value)}%` }}
              >
                {label}
              </span>
            )
          )
        })}
        {active && hover !== null && (
          <>
            <i className="cursor" style={{ left: `${x(hover)}%` }} />
            <span
              className="tip"
              style={{ left: `${x(hover)}%`, transform: `translateX(-${x(hover)}%)` }}
            >
              {time(active.at, range)}: median {ms(active.median_ms)}, 95th {ms(active.p95_ms)}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

function niceStep(rough: number): number {
  const power = 10 ** Math.floor(Math.log10(rough))
  const factor = [1, 2, 5, 10].find((n) => n * power >= rough) ?? 10
  return Math.max(1, factor * power)
}
