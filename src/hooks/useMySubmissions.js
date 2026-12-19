import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { useAuth } from '../context/AuthContext.jsx'

export function useMySubmissions(kind) {
  const { session } = useAuth()
  const userId = session?.user?.id ?? null
  const [tick, setTick] = useState(0)
  const [state, setState] = useState({ key: null, items: [], error: null })
  const key = `${userId}|${kind}|${tick}`

  useEffect(() => {
    if (!userId) return

    let active = true

    supabase
      .from('submissions')
      .select('*')
      .eq('student_id', userId)
      .eq('kind', kind)
      .order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (active) {
          setState({ key, items: data ?? [], error: error?.message ?? null })
        }
      })

    return () => {
      active = false
    }
  }, [key, userId, kind])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  const ready = state.key === key

  return {
    items: ready ? state.items : [],
    loading: !ready,
    error: ready ? state.error : null,
    reload,
  }
}