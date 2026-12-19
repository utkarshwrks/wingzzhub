import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { useAuth } from '../context/AuthContext.jsx'

export function usePayments() {
  const { student } = useAuth()
  const studentId = student?.id ?? null

  const [state, setState] = useState({
    studentId: null,
    payments: [],
    error: null,
  })

  useEffect(() => {
    if (!studentId || !supabase) return

    let active = true

    supabase
      .from('payments')
      .select('*')
      .eq('student_id', studentId)
      .order('paid_on', { ascending: false })
      .then(({ data, error }) => {
        if (active) setState({ studentId, payments: data ?? [], error })
      })

    return () => {
      active = false
    }
  }, [studentId])

  const ready = state.studentId === studentId

  return {
    payments: ready ? state.payments : [],
    loading: !!studentId && !ready,
    error: ready ? state.error : null,
  }
}