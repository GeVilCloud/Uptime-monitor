import { useEffect, useState } from 'react'
import { getReport, USE_MOCK, type Range, type Report } from './api'

const POLL_MS = USE_MOCK ? 5_000 : 30_000

/** Опрашивает API. При ошибке оставляет последние данные */
export function useReport(range: Range) {
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined

    async function poll() {
      try {
        const next = await getReport(range, controller.signal)
        if (controller.signal.aborted) return
        setReport(next)
        setError(null)
      } catch (cause) {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : 'Unknown error.')
      }
      timer = window.setTimeout(poll, POLL_MS)
    }

    void poll()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [range, attempt])

  return { report, error, reload: () => setAttempt((n) => n + 1) }
}
