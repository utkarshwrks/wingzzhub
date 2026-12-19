import { useState } from 'react'
import { Link } from 'react-router-dom'
import { callAdminFunction } from '../../lib/adminApi.js'
import { enrollmentLabel } from '../../lib/students.js'
import { rupees } from '../../lib/fees.js'
import EnrollmentPicker from '../../components/EnrollmentPicker.jsx'

function makePassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const values = new Uint32Array(10)
  crypto.getRandomValues(values)
  return Array.from(values, (v) => chars[v % chars.length]).join('')
}

const emptyForm = () => ({
  full_name: '',
  email: '',
  phone: '',
  password: makePassword(),
  access_till: '',
  next_due_date: '',
})

function AddStudent() {
  const [form, setForm] = useState(emptyForm)
  const [picked, setPicked] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState(null)
  const [copied, setCopied] = useState(false)

  const setField = (name, value) =>
    setForm((prev) => ({ ...prev, [name]: value }))

  const totalFee = Object.values(picked).reduce(
    (sum, fee) => sum + (Number(fee) || 0),
    0
  )

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')

    const entries = Object.entries(picked)

    if (!form.full_name.trim()) return setError('Please enter the student name.')
    if (!form.email.trim()) return setError('Please enter the email.')
    if (form.password.length < 8) {
      return setError('The password must be at least 8 characters.')
    }
    if (entries.length === 0) {
      return setError('Please select at least one course.')
    }

    for (const [, fee] of entries) {
      const number = Number(fee || 0)
      if (Number.isNaN(number) || number < 0) {
        return setError('Please enter a valid fee for each selected course.')
      }
    }

    const enrollments = entries.map(([course, fee]) => ({
      course,
      fee: Number(fee || 0),
    }))

    setBusy(true)
    const result = await callAdminFunction({
      action: 'create_student',
      full_name: form.full_name.trim(),
      email: form.email.trim().toLowerCase(),
      phone: form.phone.trim(),
      password: form.password,
      course: enrollmentLabel(enrollments),
      enrollments,
      access_till: form.access_till,
      next_due_date: form.next_due_date,
    })
    setBusy(false)

    if (!result.ok) return setError(result.error || 'Could not create the student.')

    setCreated({
      id: result.id,
      name: form.full_name.trim(),
      email: form.email.trim().toLowerCase(),
      password: form.password,
    })
  }

  const addAnother = () => {
    setCreated(null)
    setCopied(false)
    setPicked({})
    setForm(emptyForm())
  }

  if (created) {
    const message =
      'WINGZHub login\n' +
      'App: ' + window.location.origin + '\n' +
      'Email: ' + created.email + '\n' +
      'Password: ' + created.password

    const copy = async () => {
      try {
        await navigator.clipboard.writeText(message)
        setCopied(true)
      } catch {
        setCopied(false)
      }
    }

    return (
      <>
        <div className="page-header">
          <span className="page-icon">✅</span>
          <h1 className="page-title">Student added</h1>
        </div>
        <p className="page-sub">The login for {created.name} has been created.</p>

        <div className="form-card" style={{ marginTop: '16px' }}>
          <h2>Login details (send these to the student)</h2>
          <pre
            style={{
              background: 'var(--bg)',
              padding: '14px',
              borderRadius: '10px',
              whiteSpace: 'pre-wrap',
              fontFamily: 'inherit',
            }}
          >
            {message}
          </pre>
          <div className="alert alert-err">
            This password will not be shown again. Copy it now and send it to
            the student. If it is lost, you can set a new password from the
            student&apos;s page.
          </div>
          <div className="form-actions">
            <button className="btn btn-primary" onClick={copy}>
              {copied ? 'Copied ✓' : 'Copy details'}
            </button>
            <Link to={`/admin/students/${created.id}`}>
              <button className="btn btn-outline">Open student</button>
            </Link>
            <button className="btn btn-outline" onClick={addAnother}>
              Add another student
            </button>
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      <div className="breadcrumb">
        <Link to="/admin">Admin</Link> / Add Student
      </div>

      <div className="page-header">
        <span className="page-icon">➕</span>
        <h1 className="page-title">Add Student</h1>
      </div>
      <p className="page-sub">
        Fill in the details and choose the courses. The student&apos;s login is
        created automatically.
      </p>

      {error && <div className="alert alert-err">{error}</div>}

      <form className="form-card" onSubmit={handleSubmit} style={{ marginTop: '16px' }}>
        <div className="form-grid">
          <div className="form-group">
            <label className="form-label">Full name *</label>
            <input
              className="form-input"
              value={form.full_name}
              onChange={(e) => setField('full_name', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Email (login) *</label>
            <input
              className="form-input"
              type="email"
              value={form.email}
              onChange={(e) => setField('email', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Phone</label>
            <input
              className="form-input"
              value={form.phone}
              onChange={(e) => setField('phone', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Password *</label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                className="form-input"
                value={form.password}
                onChange={(e) => setField('password', e.target.value)}
              />
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setField('password', makePassword())}
              >
                New
              </button>
            </div>
            <div className="form-hint">
              At least 8 characters. The student must change it on the first login.
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Access till</label>
            <input
              className="form-input"
              type="date"
              value={form.access_till}
              onChange={(e) => setField('access_till', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Next due date</label>
            <input
              className="form-input"
              type="date"
              value={form.next_due_date}
              onChange={(e) => setField('next_due_date', e.target.value)}
            />
          </div>
        </div>

        <h2 style={{ margin: '18px 0 8px', fontSize: '1.05rem' }}>Courses *</h2>
        <p className="form-hint" style={{ marginBottom: '10px' }}>
          Tick the courses this student has taken and enter the fee for each
          course. Only these courses will show in the student&apos;s app, and
          all three levels open inside each course.
        </p>
        <EnrollmentPicker value={picked} onChange={setPicked} />

        <p style={{ marginTop: '14px' }}>
          <strong>Total fees: {rupees(totalFee)}</strong>
        </p>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Creating...' : 'Create student'}
          </button>
          <Link to="/admin/students">
            <button className="btn btn-outline" type="button">
              Cancel
            </button>
          </Link>
        </div>
      </form>
    </>
  )
}

export default AddStudent