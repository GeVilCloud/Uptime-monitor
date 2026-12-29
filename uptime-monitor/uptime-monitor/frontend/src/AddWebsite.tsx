import { useState, type FormEvent } from 'react'
import { addWebsite } from './api'

export function AddWebsite({ onAdded }: { onAdded: (id: string) => void }) {
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const url = parseUrl(String(data.get('url')))
    const interval = Number(data.get('interval'))
    if (!url) return setError('Enter a URL like https://example.com.')
    if (!Number.isInteger(interval) || interval < 10) {
      return setError('Check every 10 seconds or more.')
    }

    setSaving(true)
    setError(null)
    try {
      const { id } = await addWebsite({
        name: String(data.get('name')).trim() || url.hostname.replace(/^www\./, ''),
        url: url.href,
        interval_seconds: interval,
      })
      form.reset()
      onAdded(id)
    } catch {
      setError('Could not add the website. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="card add" onSubmit={(event) => void submit(event)} noValidate>
      <label>
        Name
        <input name="name" placeholder="My site" maxLength={60} />
      </label>
      <label>
        URL
        <input name="url" inputMode="url" placeholder="https://example.com" />
      </label>
      <label>
        Check every (seconds)
        <input name="interval" type="number" min={10} defaultValue={30} />
      </label>
      <button type="submit" disabled={saving}>
        Add website
      </button>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : (
        <p>
          It goes straight to your preferences. Only you see the websites you add. They are linked
          to this browser by a cookie.
        </p>
      )}
    </form>
  )
}

function parseUrl(text: string): URL | null {
  const value = text.trim()
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`)
    return /^https?:$/.test(url.protocol) && url.hostname.includes('.') ? url : null
  } catch {
    return null
  }
}
