import { useState } from 'react'

const COOKIE = 'uptime_preferences'
const ONE_YEAR = 60 * 60 * 24 * 365

function read(): string[] {
  try {
    const raw = document.cookie
      .split('; ')
      .find((item) => item.startsWith(`${COOKIE}=`))
      ?.slice(COOKIE.length + 1)
    const saved: unknown = raw ? JSON.parse(decodeURIComponent(raw)) : []
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

function write(ids: string[]) {
  try {
    const value = encodeURIComponent(JSON.stringify(ids))
    document.cookie = `${COOKIE}=${value}; Max-Age=${ONE_YEAR}; Path=/; SameSite=Lax`
  } catch {
    // Куки запрещены: выбор проживёт до перезагрузки
  }
}

/** id приоритетных сайтов в том порядке, в котором их добавили. Хранятся в куки */
export function usePreferences() {
  const [ids, setIds] = useState(read)

  // Функция, а не готовый список: добавление сайта ждёт сервер,
  // и за это время выбор мог измениться
  function change(next: (current: string[]) => string[]) {
    setIds((current) => {
      const result = next(current)
      write(result)
      return result
    })
  }

  return {
    ids,
    add: (id: string) => change((list) => (list.includes(id) ? list : [...list, id])),
    remove: (id: string) => change((list) => list.filter((item) => item !== id)),
  }
}
