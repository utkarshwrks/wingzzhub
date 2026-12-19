import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase.js'
import { formatDateTime } from '../../lib/dates.js'

function ReviewCard({ item, person, onSaved }) {
  const [feedback, setFeedback] = useState(item.feedback ?? '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  const openResume = async () => {
    setMsg(null)
    const { data, error } = await supabase.storage
      .from('resumes')
      .createSignedUrl(item.file_path, 300)

    if (error || !data?.signedUrl) {
      return setMsg({ type: 'err', text: 'Could not open the file: ' + (error?.message ?? 'unknown error') })
    }
    window.open(data.signedUrl, '_blank', 'noopener')
  }

  const save = async () => {
    setMsg(null)

    if (!feedback.trim()) {
      return setMsg({ type: 'err', text: 'Please write some feedback first.' })
    }

    setBusy(true)
    const { error } = await supabase
      .from('submissions')
      .update({
        feedback: feedback.trim(),
        status: 'reviewed',
        reviewed_at: new Date().toISOString(),
      })
      .eq('id', item.id)
    setBusy(false)

    if (error) return setMsg({ type: 'err', text: 'Could not save: ' + error.message })
    onSaved()
  }

  return (
    <div className="form-card" style={{ marginBottom: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
        <strong>{person?.full_name ?? 'Unknown student'}</strong>
        <span className="badge badge-grey">{item.kind === 'resume' ? 'Resume' : 'LinkedIn'}</span>
        <span className={item.status === 'reviewed' ? 'badge badge-green' : 'badge badge-yellow'}>
          {item.status === 'reviewed' ? 'Reviewed' : 'Pending'}
        </span>
        <span className="cell-sub">{formatDateTime(item.created_at)}</span>
        {person && (
          <Link to={`/admin/students/${person.id}`} className="table-link">
            Open student
          </Link>
        )}
      </div>

      <div style={{ margin: '12px 0' }}>
        {item.kind === 'resume' ? (
          <button className="btn btn-outline btn-small" onClick={openResume}>
            Open resume ({item.file_name})
          </button>
        ) : (
          <a
            className="btn btn-outline btn-small"
            style={{ textDecoration: 'none', display: 'inline-block' }}
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open LinkedIn profile
          </a>
        )}
      </div>

      {msg && (
        <div className={msg.type === 'ok' ? 'alert alert-ok' : 'alert alert-err'}>{msg.text}</div>
      )}

      <div className="form-group">
        <label className="form-label">Feedback for the student</label>
        <textarea
          className="form-input"
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          placeholder="What is good, what to improve, and the next steps."
        />
      </div>

      <div className="form-actions" style={{ marginTop: 0 }}>
        <button className="btn btn-primary" onClick={save} disabled={busy}>
          {busy ? 'Saving...' : item.status === 'reviewed' ? 'Update feedback' : 'Save feedback & mark reviewed'}
        </button>
      </div>
    </div>
  )
}

function Reviews() {
  const [tick, setTick] = useState(0)
  const [state, setState] = useState({ key: null, items: [], people: {}, error: null })
  const [status, setStatus] = useState('pending')
  const [kind, setKind] = useState('all')
  const key = String(tick)

  useEffect(() => {
    let active = true

    Promise.all([
      supabase.from('submissions').select('*').order('created_at', { ascending: false }),
      supabase.from('students').select('id, full_name, email, phone'),
    ]).then(([s, p]) => {
      if (!active) return

      const people = Object.fromEntries((p.data ?? []).map((row) => [row.id, row]))
      setState({
        key,
        items: s.data ?? [],
        people,
        error: s.error?.message ?? p.error?.message ?? null,
      })
    })

    return () => {
      active = false
    }
  }, [key])

  const loading = state.key !== key

  const shown = useMemo(
    () =>
      state.items.filter(
        (item) =>
          (status === 'all' || item.status === status) &&
          (kind === 'all' || item.kind === kind)
      ),
    [state.items, status, kind]
  )

  const pendingCount = state.items.filter((i) => i.status === 'pending').length

  return (
    <>
      <div className="page-header">
        <span className="page-icon">📝</span>
        <h1 className="page-title">Resume & LinkedIn Reviews</h1>
      </div>
      <p className="page-sub">
        Review what students have submitted and share feedback. {pendingCount} waiting for review.
      </p>

      <div className="toolbar">
        <select className="form-input" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="pending">Pending</option>
          <option value="reviewed">Reviewed</option>
          <option value="all">All</option>
        </select>

        <select className="form-input" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="all">Resume and LinkedIn</option>
          <option value="resume">Resume only</option>
          <option value="linkedin">LinkedIn only</option>
        </select>
      </div>

      {loading && <div className="empty-box">Loading...</div>}
      {!loading && state.error && <div className="empty-box">Could not load: {state.error}</div>}
      {!loading && !state.error && shown.length === 0 && (
        <div className="empty-box">Nothing to show for this filter.</div>
      )}

      {!loading && !state.error && shown.length > 0 && (
        <div style={{ display: 'grid', gap: '14px' }}>
          {shown.map((item) => (
            <ReviewCard
              key={item.id}
              item={item}
              person={state.people[item.student_id]}
              onSaved={() => setTick((t) => t + 1)}
            />
          ))}
        </div>
      )}
    </>
  )
}

export default Reviews