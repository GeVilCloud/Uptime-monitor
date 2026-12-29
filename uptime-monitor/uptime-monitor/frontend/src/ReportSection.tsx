import type { Range, Report } from './api'
import { ms, percent, time } from './format'
import { ResponseChart } from './ResponseChart'

export function ReportSection({ report, range }: { report: Report; range: Range }) {
  const { total, websites } = report
  const slowestFirst = websites
    .flatMap(({ id, name, median_ms }) => (median_ms === null ? [] : [{ id, name, median_ms }]))
    .sort((a, b) => b.median_ms - a.median_ms)
  const failing = websites.filter((site) => site.failed > 0).sort((a, b) => b.failed - a.failed)

  return (
    <section className="report">
      <h2>Report</h2>
      <ResponseChart points={total.points} range={range} />

      <div className="pair">
        <div className="card">
          <h3>Median response time by website</h3>
          <ul className="bars">
            {slowestFirst.map((site) => (
              <li key={site.id}>
                <span>{site.name}</span>
                <div>
                  <i style={{ width: `calc((100% - 70px) * ${site.median_ms / slowestFirst[0].median_ms})` }} />
                  <span>{ms(site.median_ms)}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div className="card">
          <h3>Failed checks</h3>
          {failing.length > 0 ? (
            <ul className="failures">
              {failing.map((site) => (
                <li key={site.id}>
                  <span>{site.name}</span>
                  <span>
                    {site.failed} of {site.checks}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No failed checks in this period.</p>
          )}
        </div>
      </div>

      <div className="card">
        <h3>Details by website</h3>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Website</th>
                <th>Uptime</th>
                <th>Checks</th>
                <th>Failed</th>
                <th>Average</th>
                <th>Median</th>
                <th>95th percentile</th>
                <th>Slowest</th>
              </tr>
            </thead>
            <tbody>
              {websites.map((site) => (
                <tr key={site.id}>
                  <td>{site.name}</td>
                  <td>{percent(site.uptime)}</td>
                  <td>{site.checks}</td>
                  <td>{site.failed}</td>
                  <td>{ms(site.average_ms)}</td>
                  <td>{ms(site.median_ms)}</td>
                  <td>{ms(site.p95_ms)}</td>
                  <td>{ms(site.slowest_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <details>
          <summary>Show numbers over time</summary>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Checks</th>
                  <th>Failed</th>
                  <th>Median</th>
                  <th>95th percentile</th>
                </tr>
              </thead>
              <tbody>
                {[...total.points].reverse().map((point) => (
                  <tr key={point.at}>
                    <td>{time(point.at, range)}</td>
                    <td>{point.checks}</td>
                    <td>{point.failed}</td>
                    <td>{ms(point.median_ms)}</td>
                    <td>{ms(point.p95_ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </section>
  )
}
