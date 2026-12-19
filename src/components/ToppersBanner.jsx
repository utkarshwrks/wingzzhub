import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { courses } from '../data/pages.js'

const courseTitle = (id) => courses.find((c) => c.id === id)?.title ?? id

function ToppersBanner() {
  const [state, setState] = useState({ loaded: false, rows: [] })

  useEffect(() => {
    let active = true

    supabase.rpc('recent_toppers').then(({ data }) => {
      if (active) setState({ loaded: true, rows: data ?? [] })
    })

    return () => {
      active = false
    }
  }, [])

  if (!state.loaded || state.rows.length === 0) return null

  return (
    <div className="topper-banner">
      <span className="trophy">🏆</span>
      <div>
        <strong>Last week&apos;s toppers</strong>
        {state.rows.slice(0, 4).map((row) => (
          <span key={row.quiz_id}>
            {row.topper_name} ({row.topper_score}/{row.topper_total}) in{' '}
            {courseTitle(row.quiz_course)} · {row.quiz_level}
          </span>
        ))}
      </div>
    </div>
  )
}

export default ToppersBanner