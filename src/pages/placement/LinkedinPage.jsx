import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase.js'
import { useAuth } from '../../context/AuthContext.jsx'
import { useAccess } from '../../hooks/useAccess.js'
import { useMySubmissions } from '../../hooks/useMySubmissions.js'
import { formatDay } from '../../lib/dates.js'

const linkedinPattern = /^https?:\/\/([a-z0-9-]+\.)?linkedin\.com(\/|$)/i

function LinkedinPage() {
  const { session } = useAuth()
  const userId = session?.user?.id
  const { levelsFor } = useAccess()
  const { items, loading, error, reload } = useMySubmissions('linkedin')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  const enrolled = levelsFor('campus-placement').length > 0

  if (!enrolled) {
    return (
      <>
        <h1 className="page-title">LinkedIn Building</h1>
        <div className="empty-box" style={{ marginTop: '16px' }}>
          You are not enrolled in Campus Placement. Please contact WINGZ
          Academy to join.
        </div>
      </>
    )
  }

  const fail = (text) => setMsg({ type: 'err', text })

  const submit = async (e) => {
    e.preventDefault()
    setMsg(null)

    const clean = url.trim()
    if (!linkedinPattern.test(clean)) {
      return fail('Please paste your LinkedIn profile link (it should contain linkedin.com).')
    }

    setBusy(true)
    const { error: saveError } = await supabase.from('submissions').insert({
      student_id: userId,
      kind: 'linkedin',
      url: clean,
    })
    setBusy(false)

    if (saveError) return fail('Could not save your submission: ' + saveError.message)

    setUrl('')
    setMsg({ type: 'ok', text: 'Your LinkedIn profile has been submitted for review.' })
    reload()
  }

  return (
    <>
      <div className="breadcrumb">
        <Link to="/">Home</Link> / <Link to="/campus-placement">Campus Placement</Link> / LinkedIn
        Building
      </div>

      <div className="page-header">
        <span className="page-icon">🔗</span>
        <h1 className="page-title">LinkedIn Building</h1>
      </div>
      <p className="page-sub">
        Share your LinkedIn profile link and our trainers will review it and
        share feedback here.
      </p>

      <div className="info-box">
        <h3>Before you submit</h3>
        <p>
          Use a clear professional photo, write a short headline and summary,
          add your education, skills and projects, and make sure your profile
          is public so the trainer can open it.
        </p>
      </div>

      {msg && (
        <div className={msg.type === 'ok' ? 'alert alert-ok' : 'alert alert-err'}>
          {msg.text}
        </div>
      )}

      <h2 className="section-title">Submit your profile</h2>
      <form className="form-card" onSubmit={submit}>
        <div className="form-group">
          <label className="form-label">LinkedIn profile link</label>
          <input
            className="form-input"
            placeholder="https://www.linkedin.com/in/your-name"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Submitting...' : 'Submit for review'}
          </button>
        </div>
      </form>

      <h2 className="section-title">My submissions</h2>

      {loading && <div className="empty-box">Loading...</div>}
      {!loading && error && <div className="empty-box">Could not load: {error}</div>}
      {!loading && !error && items.length === 0 && (
        <div className="empty-box">You have not submitted your LinkedIn profile yet.</div>
      )}

      {!loading && !error && items.length > 0 && (
        <div style={{ display: 'grid', gap: '12px' }}>
          {items.map((item) => (
            <div className="form-card" key={item.id} style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
                <a href={item.url} target="_blank" rel="noopener noreferrer" className="table-link">
                  {item.url}
                </a>
                <span className="badge badge-grey">{formatDay(item.created_at)}</span>
                <span className={item.status === 'reviewed' ? 'badge badge-green' : 'badge badge-yellow'}>
                  {item.status === 'reviewed' ? 'Reviewed' : 'Waiting for review'}
                </span>
              </div>

              {item.status === 'reviewed' && (
                <div className="info-box" style={{ marginTop: '12px' }}>
                  <h3>Trainer feedback</h3>
                  <p style={{ whiteSpace: 'pre-wrap' }}>{item.feedback}</p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  )
}

export default LinkedinPage