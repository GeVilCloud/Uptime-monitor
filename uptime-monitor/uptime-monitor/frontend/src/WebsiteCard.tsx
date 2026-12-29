import { useState } from 'react'
import type { Website } from './api'
import { ms, percent } from './format'

const STATUS = { up: 'Up', down: 'Down', unknown: 'No data' }

export function WebsiteCard(props: {
  website: Website
  prioritized: boolean
  onToggle: () => void
  onDelete: () => void
}) {
  const { website, prioritized } = props
  const [confirming, setConfirming] = useState(false)

  return (
    <li className="card website">
      <div className="website-head">
        <h3>{website.name}</h3>
        <span className={`status ${website.status}`}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="8" />
            {website.status === 'up' && <path d="m4.6 8.3 2.3 2.3 4.5-5" />}
            {website.status === 'down' && <path d="m5.2 5.2 5.6 5.6m0-5.6-5.6 5.6" />}
          </svg>
          {STATUS[website.status]}
        </span>
      </div>
      <a href={website.url} target="_blank" rel="noreferrer">
        {website.url}
      </a>
      <Sparkline values={website.points.slice(-10).map((point) => point.median_ms)} />
      <div className="website-foot">
        <span>
          {percent(website.uptime)} uptime · {ms(website.median_ms)}
        </span>
        <span className="website-actions">
          {website.is_custom && (
            <button
              type="button"
              className="small"
              onBlur={() => setConfirming(false)}
              onClick={() => (confirming ? props.onDelete() : setConfirming(true))}
            >
              {confirming ? 'Sure?' : 'Delete'}
            </button>
          )}
          <button
            type="button"
            className="small"
            aria-pressed={prioritized}
            aria-label={`Prioritize ${website.name}`}
            title={prioritized ? 'Remove from your preferences' : 'Add to your preferences'}
            onClick={props.onToggle}
          >
            {prioritized ? 'Prioritized' : 'Prioritize'}
          </button>
        </span>
      </div>
    </li>
  )
}

function Sparkline({ values }: { values: (number | null)[] }) {
  const known = values.flatMap((value) => value ?? [])
  const min = Math.min(...known)
  const spread = Math.max(...known) - min || 1
  const dots = values.flatMap((value, i) =>
    value === null
      ? []
      : [{ x: 4 + (i / (values.length - 1)) * 68, y: 26 - ((value - min) / spread) * 20 }],
  )
  const last = dots[dots.length - 1]

  return (
    <svg className="sparkline" width="76" height="32" viewBox="0 0 76 32" aria-hidden="true">
      <polyline points={dots.map(({ x, y }) => `${x},${y}`).join(' ')} />
      {last && <circle cx={last.x} cy={last.y} r="3" />}
    </svg>
  )
}
