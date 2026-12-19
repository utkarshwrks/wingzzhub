import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase.js'
import { courses } from '../../data/pages.js'
import { allLevels } from '../../lib/levels.js'
import { formatDateTime, toLocalInput } from '../../lib/dates.js'

const courseTitle = (id) => courses.find((c) => c.id === id)?.title ?? id

function nextSunday(hour) {
  const d = new Date()
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7))
  d.setHours(hour, 0, 0, 0)
  return d
}

function Quizzes() {
  const navigate = useNavigate()
  const [tick, setTick] = useState(0)
  const [state, setState] = useState({ key: null, quizzes: [], questions: {}, attempts: {}, error: null })
  const [form, setForm] = useState({
    title: '',
    course: courses[0].id,
    level: 'Basic',
    starts_at: '',
    ends_at: '',
    duration_minutes: '20',
  })
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const key = String(tick)

  useEffect(() => {
    let active = true

    Promise.all([
      supabase.from('quizzes').select('*').order('starts_at', { ascending: false }),
      supabase.from('quiz_questions').select('quiz_id'),
      supabase.from('quiz_attempts').select('quiz_id').not('submitted_at', 'is', null),
    ]).then(([q, qs, at]) => {
      if (!active) return

      const questions = {}
      ;(qs.data ?? []).forEach((row) => {
        questions[row.quiz_id] = (questions[row.quiz_id] ?? 0) + 1
      })

      const attempts = {}
      ;(at.data ?? []).forEach((row) => {
        attempts[row.quiz_id] = (attempts[row.quiz_id] ?? 0) + 1
      })

      setState({
        key,
        quizzes: q.data ?? [],
        questions,
        attempts,
        error: q.error?.message ?? qs.error?.message ?? at.error?.message ?? null,
      })
    })

    return () => {
      active = false
    }
  }, [key])

  const loading = state.key !== key

  const fillSunday = () => {
    setForm((prev) => ({
      ...prev,
      starts_at: toLocalInput(nextSunday(18)),
      ends_at: toLocalInput(nextSunday(19)),
    }))
  }

  const create = async (e) => {
    e.preventDefault()
    setMsg(null)

    const start = new Date(form.starts_at)
    const end = new Date(form.ends_at)
    const minutes = Number(form.duration_minutes)

    if (!form.title.trim()) return setMsg('Please enter a quiz title.')
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return setMsg('Please choose the start and end time.')
    }
    if (end <= start) return setMsg('The end time must be after the start time.')
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) {
      return setMsg('Duration must be between 1 and 180 minutes.')
    }

    setBusy(true)
    const { data, error } = await supabase
      .from('quizzes')
      .insert({
        title: form.title.trim(),
        course: form.course,
        level: form.level,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        duration_minutes: minutes,
      })
      .select('id')
      .single()
    setBusy(false)

    if (error) return setMsg('Could not create the quiz: ' + error.message)
    navigate(`/admin/quizzes/${data.id}`)
  }

  return (
    <>
      <div className="page-header">
        <span className="page-icon">🧠</span>
        <h1 className="page-title">Quizzes</h1>
      </div>
      <p className="page-sub">
        Create the weekly quiz for each course and level. After creating it, add
        the questions and publish it.
      </p>

      <h2 className="section-title">Create a quiz</h2>
      {msg && <div className="alert alert-err">{msg}</div>}

      <form className="form-card" onSubmit={create}>
        <div className="form-grid">
          <div className="form-group">
            <label className="form-label">Title *</label>
            <input
              className="form-input"
              placeholder="e.g. Weekly Quiz 12"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Course *</label>
            <select
              className="form-input"
              value={form.course}
              onChange={(e) => setForm({ ...form, course: e.target.value })}
            >
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Level *</label>
            <select
              className="form-input"
              value={form.level}
              onChange={(e) => setForm({ ...form, level: e.target.value })}
            >
              {allLevels.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Opens at *</label>
            <input
              className="form-input"
              type="datetime-local"
              value={form.starts_at}
              onChange={(e) => setForm({ ...form, starts_at: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Closes at *</label>
            <input
              className="form-input"
              type="datetime-local"
              value={form.ends_at}
              onChange={(e) => setForm({ ...form, ends_at: e.target.value })}
            />
            <div className="form-hint">
              Students can start any time between opening and closing.
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Time per student (minutes) *</label>
            <input
              className="form-input"
              type="number"
              min="1"
              max="180"
              value={form.duration_minutes}
              onChange={(e) => setForm({ ...form, duration_minutes: e.target.value })}
            />
          </div>
        </div>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Creating...' : 'Create quiz'}
          </button>
          <button className="btn btn-outline" type="button" onClick={fillSunday}>
            Next Sunday 6 PM to 7 PM
          </button>
        </div>
      </form>

      <h2 className="section-title">All quizzes</h2>

      {loading && <div className="empty-box">Loading...</div>}
      {!loading && state.error && <div className="empty-box">Could not load: {state.error}</div>}
      {!loading && !state.error && state.quizzes.length === 0 && (
        <div className="empty-box">No quiz has been created yet.</div>
      )}

      {!loading && !state.error && state.quizzes.length > 0 && (
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: '820px' }}>
            <thead>
              <tr>
                <th>Quiz</th>
                <th>Course · Level</th>
                <th>Opens</th>
                <th>Closes</th>
                <th>Questions</th>
                <th>Submitted</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {state.quizzes.map((quiz) => (
                <tr key={quiz.id}>
                  <td>
                    <Link to={`/admin/quizzes/${quiz.id}`} className="table-link">
                      {quiz.title}
                    </Link>
                  </td>
                  <td>{courseTitle(quiz.course)} · {quiz.level}</td>
                  <td>{formatDateTime(quiz.starts_at)}</td>
                  <td>{formatDateTime(quiz.ends_at)}</td>
                  <td>{state.questions[quiz.id] ?? 0}</td>
                  <td>{state.attempts[quiz.id] ?? 0}</td>
                  <td>
                    <span className={quiz.published ? 'badge badge-green' : 'badge badge-grey'}>
                      {quiz.published ? 'Published' : 'Draft'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ display: 'none' }}>
        <button onClick={() => setTick((t) => t + 1)}>reload</button>
      </div>
    </>
  )
}

export default Quizzes