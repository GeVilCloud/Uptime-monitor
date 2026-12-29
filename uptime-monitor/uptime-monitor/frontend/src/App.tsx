import { useEffect, useState } from 'react'
import { AddWebsite } from './AddWebsite'
import { removeWebsite, USE_MOCK, type Range, type Website } from './api'
import { ms, percent } from './format'
import { ReportSection } from './ReportSection'
import { usePreferences } from './usePreferences'
import { useReport } from './useReport'
import { WebsiteCard } from './WebsiteCard'

export function App() {
  const [range, setRange] = useState<Range>('hour')
  const [deleteFailed, setDeleteFailed] = useState(false)
  const { report, error, reload } = useReport(range)
  const preferences = usePreferences()

  const websites = report?.websites ?? []
  const preferred = preferences.ids.flatMap((id) => websites.find((s) => s.id === id) ?? [])
  const others = websites.filter((site) => !preferences.ids.includes(site.id))
  const down = websites.filter((site) => site.status === 'down')
  const preferredDown = preferred.filter((site) => site.status === 'down')

  useEffect(() => {
    document.title =
      preferredDown.length > 0 ? `(${preferredDown.length} down) Uptime Monitor` : 'Uptime Monitor'
  }, [preferredDown.length])

  async function remove(id: string) {
    setDeleteFailed(false)
    try {
      await removeWebsite(id)
      preferences.remove(id)
      reload()
    } catch {
      setDeleteFailed(true)
    }
  }

  const card = (site: Website) => {
    const prioritized = preferences.ids.includes(site.id)
    return (
      <WebsiteCard
        key={site.id}
        website={site}
        prioritized={prioritized}
        onToggle={() => (prioritized ? preferences.remove(site.id) : preferences.add(site.id))}
        onDelete={() => void remove(site.id)}
      />
    )
  }

  return (
    <main>
      <header>
        <h1>Uptime Monitor</h1>
        {USE_MOCK && <span className="muted">Demo data</span>}
        <label>
          Time range
          <select value={range} onChange={(event) => setRange(event.target.value as Range)}>
            <option value="hour">Last hour</option>
            <option value="day">Last 24 hours</option>
            <option value="week">Last 7 days</option>
          </select>
        </label>
      </header>

      <div role="alert">
        {error && <p className="banner">Cannot load data: {error}</p>}
        {deleteFailed && <p className="banner">Could not delete the website. Try again.</p>}
        {preferredDown.length > 0 && (
          <p className="banner">
            Down in your preferences: {preferredDown.map((site) => site.name).join(', ')}
          </p>
        )}
      </div>

      {!report ? (
        !error && <p className="muted">Loading…</p>
      ) : (
        <>
          <dl className="summary">
            <Stat
              label="Up now"
              value={`${websites.filter((s) => s.status === 'up').length} of ${websites.length}`}
              note={down.length > 0 ? `${down.length} down` : 'None down'}
            />
            <Stat label="Uptime" value={percent(report.total.uptime)} note="of checks succeeded" />
            <Stat
              label="Median response"
              value={ms(report.total.median_ms)}
              note="half were faster"
            />
            <Stat
              label="Failed checks"
              value={String(report.total.failed)}
              note={`of ${report.total.checks}`}
            />
          </dl>

          <section>
            <h2>Your preferences</h2>
            {preferred.length > 0 ? (
              <ul className="cards">{preferred.map(card)}</ul>
            ) : (
              <p className="card muted">
                Click Prioritize on a website, or add your own. It will show up here.
              </p>
            )}
          </section>

          <section>
            <h2>Websites</h2>
            <ul className="cards">{others.map(card)}</ul>
            <AddWebsite
              onAdded={(id) => {
                preferences.add(id)
                reload()
              }}
            />
          </section>

          <ReportSection report={report} range={range} />
        </>
      )}
    </main>
  )
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="card">
      <dt>{label}</dt>
      <dd>{value}</dd>
      <dd>{note}</dd>
    </div>
  )
}
