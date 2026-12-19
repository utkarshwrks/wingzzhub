import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { enrichStudents } from '../lib/students.js'

export function useAdminData() {
  const [tick, setTick] = useState(0)
  const [raw, setRaw] = useState({
    students: [],
    payments: [],
    enrollments: [],
    loaded: false,
    error: null,
  })

  useEffect(() => {
    if (!supabase) return

    let active = true

    Promise.all([
      supabase.from('students').select('*').order('created_at', { ascending: false }),
      supabase.from('payments').select('*').order('paid_on', { ascending: false }),
      supabase.from('enrollments').select('*'),
      supabase.from('admins').select('user_id'),
    ]).then(([s, p, en, a]) => {
      if (!active) return

      const adminIds = new Set((a.data ?? []).map((row) => row.user_id))
      const failed = s.error || p.error || en.error || a.error

      setRaw({
        students: (s.data ?? []).filter((row) => !adminIds.has(row.id)),
        payments: p.data ?? [],
        enrollments: en.data ?? [],
        loaded: true,
        error: failed ? failed.message : null,
      })
    })

    return () => {
      active = false
    }
  }, [tick])

  const students = useMemo(
    () => enrichStudents(raw.students, raw.payments, raw.enrollments),
    [raw]
  )

  const reload = useCallback(() => setTick((t) => t + 1), [])

  return {
    students,
    payments: raw.payments,
    loading: !raw.loaded,
    error: raw.error,
    reload,
  }
}