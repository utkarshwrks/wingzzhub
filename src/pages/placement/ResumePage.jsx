import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase.js'
import { useAuth } from '../../context/AuthContext.jsx'
import { useAccess } from '../../hooks/useAccess.js'
import { useMySubmissions } from '../../hooks/useMySubmissions.js'
import { formatDay } from '../../lib/dates.js'

const MAX_BYTES = 5 * 1024 * 1024
const allowed = ['pdf', 'doc', 'docx']

function ResumePage() {
  const { session } = useAuth()
  const userId = session?.user?.id
  const { levelsFor } = useAccess()
  const { items, loading, error, reload } = useMySubmissions('resume')
  const [file, setFile] = useState(null)
  const [inputKey, setInputKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  const enrolled = levelsFor('campus-placement').length > 0

  if (!enrolled) {
    return (
      <>
        <h1 className="page-title">Resume Preparation</h1>
        <div className="empty-box" style={{ marginTop: '16px' }}>
          You are not enrolled in Campus Placement. Please contact WINGZ
          Academy to join.
        </div>
      </>
    )
  }

  const fail = (text) => setMsg({ type: 'err', text })

  const upload = async (e) => {
    e.preventDefault()
    setMsg(null)

    if (!file) return fail('Please choose your resume file.')

    const ext = file.name.split('.').pop().toLowerCase()
    if (!allowed.includes(ext)) return fail('Only PDF, DOC or DOCX files are allowed.')
    if (file.size > MAX_BYTES) return fail('The file must be smaller than 5 MB.')

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
    const path = `${userId}/${Date.now()}-${safeName}`

    setBusy(true)

    const uploaded = await supabase.storage
      .from('resumes')
      .upload(path, file, { upsert: false })

    if (uploaded.error) {
      setBusy(false)
      return fail('Upload failed: ' + uploaded.error.message)
    }

    const saved = await supabase.from('submissions').insert({
      student_id: userId,
      kind: 'resume',
      file_path: path,
      file_name: file.name,
    })

    setBusy(false)

    if (saved.error) return fail('Could not save your submission: ' + saved.error.message)

    setFile(null)
    setInputKey((k) => k + 1)
    setMsg({ type: 'ok', text: 'Your resume has been submitted for review.' })
    reload()
  }

  const openOwn = async (path) => {
    const { data, error: urlError } = await supabase.storage
      .from('resumes')
      .createSignedUrl(path, 120)

    if (urlError || !data?.signedUrl) return fail('Could not open the file.')
    window.open(data.signedUrl, '_blank', 'noopener')
  }

  return (
    <>
      <div className="breadcrumb">
        <Link to="/">Home</Link> / <Link to="/campus-placement">Campus Placement</Link> / Resume
        Preparation
      </div>

      <div className="page-header">
        <span className="page-icon">📄</span>
        <h1 className="page-title">Resume Preparation</h1>
      </div>
      <p className="page-sub">
        Upload your resume and our trainers will review it and share feedback
        here.
      </p>

      <div className="info-box">
        <h3>Before you upload</h3>
        <p>
          Keep it to one page, use a simple clean layout, list your education,
          projects, skills and achievements, and save it as a PDF. Use a
          professional email address.
        </p>
      </div>

      {msg && (
        <div className={msg.type === 'ok' ? 'alert alert-ok' : 'alert alert-err'}>
          {msg.text}
        </div>
      )}

      <h2 className="section-title">Upload a resume</h2>
      <form className="form-card" onSubmit={upload}>
        <div className="form-group">
          <label className="form-label">Resume file (PDF, DOC or DOCX, up to 5 MB)</label>
          <input
            key={inputKey}
            className="form-input"
            type="file"
            accept=".pdf,.doc,.docx"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </div>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Uploading...' : 'Submit for review'}
          </button>
        </div>
      </form>

      <h2 className="section-title">My submissions</h2>

      {loading && <div className="empty-box">Loading...</div>}
      {!loading && error && <div className="empty-box">Could not load: {error}</div>}
      {!loading && !error && items.length === 0 && (
        <div className="empty-box">You have not submitted a resume yet.</div>
      )}

      {!loading && !error && items.length > 0 && (
        <div style={{ display: 'grid', gap: '12px' }}>
          {items.map((item) => (
            <div className="form-card" key={item.id} style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
                <strong>{item.file_name}</strong>
                <span className="badge badge-grey">{formatDay(item.created_at)}</span>
                <span className={item.status === 'reviewed' ? 'badge badge-green' : 'badge badge-yellow'}>
                  {item.status === 'reviewed' ? 'Reviewed' : 'Waiting for review'}
                </span>
                <button className="btn btn-outline btn-small" onClick={() => openOwn(item.file_path)}>
                  Open file
                </button>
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

export default ResumePage