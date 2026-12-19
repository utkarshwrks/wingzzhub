import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase.js'
import { useAuth } from '../../context/AuthContext.jsx'
import { callAdminFunction } from '../../lib/adminApi.js'

function makePassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const values = new Uint32Array(10)
  crypto.getRandomValues(values)
  return Array.from(values, (v) => chars[v % chars.length]).join('')
}

function AdminTeam() {
  const { session } = useAuth()
  const myId = session?.user?.id

  const [tick, setTick] = useState(0)
  const [state, setState] = useState({ admins: [], loaded: false, error: null })
  const [form, setForm] = useState({ full_name: '', email: '', password: makePassword() })
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const [created, setCreated] = useState(null)

  useEffect(() => {
    let active = true

    Promise.all([
      supabase.from('admins').select('user_id'),
      supabase.from('students').select('id, full_name, email'),
    ]).then(([a, s]) => {
      if (!active) return

      const people = new Map((s.data ?? []).map((p) => [p.id, p]))
      const admins = (a.data ?? []).map((row) => ({
        id: row.user_id,
        full_name: people.get(row.user_id)?.full_name ?? '(no name)',
        email: people.get(row.user_id)?.email ?? '',
      }))

      setState({
        admins,
        loaded: true,
        error: a.error?.message ?? s.error?.message ?? null,
      })
    })

    return () => {
      active = false
    }
  }, [tick])

  const reload = () => setTick((t) => t + 1)

  const addAdmin = async (e) => {
    e.preventDefault()
    setMsg(null)
    setCreated(null)

    if (!form.full_name.trim()) return setMsg('Please enter the name.')
    if (!form.email.trim()) return setMsg('Please enter the email.')
    if (form.password.length < 8) {
      return setMsg('The password must be at least 8 characters.')
    }

    setBusy(true)
    const result = await callAdminFunction({
      action: 'create_admin',
      full_name: form.full_name.trim(),
      email: form.email.trim().toLowerCase(),
      password: form.password,
    })
    setBusy(false)

    if (!result.ok) return setMsg(result.error || 'Could not create the admin.')

    setCreated({ email: form.email.trim().toLowerCase(), password: form.password })
    setForm({ full_name: '', email: '', password: makePassword() })
    reload()
  }

  const removeAdmin = async (person) => {
    const go = window.confirm(
      'Remove ' + person.full_name + ' as an admin? They will lose admin access.'
    )
    if (!go) return

    setMsg(null)
    const { error } = await supabase.from('admins').delete().eq('user_id', person.id)

    if (error) return setMsg('Could not remove the admin: ' + error.message)
    reload()
  }

  const copyLogin = () => {
    const text =
      'WINGZHub admin login\n' +
      'App: ' + window.location.origin + '\n' +
      'Email: ' + created.email + '\n' +
      'Password: ' + created.password
    navigator.clipboard.writeText(text)
  }

  if (!state.loaded) return <p className="page-sub">Loading...</p>

  return (
    <>
      <div className="page-header">
        <span className="page-icon">👥</span>
        <h1 className="page-title">Admin Team</h1>
      </div>
      <p className="page-sub">
        Admins can see all students and fees and manage the app. Add only people
        you fully trust.
      </p>

      {state.error && <div className="alert alert-err">{state.error}</div>}
      {msg && <div className="alert alert-err">{msg}</div>}

      <h2 className="section-title">Current admins</h2>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {state.admins.map((person) => (
              <tr key={person.id}>
                <td>
                  {person.full_name}{' '}
                  {person.id === myId && <span className="badge badge-grey">You</span>}
                </td>
                <td>{person.email}</td>
                <td>
                  <button
                    className="btn btn-outline btn-small"
                    disabled={person.id === myId || state.admins.length <= 1}
                    onClick={() => removeAdmin(person)}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="section-title">Add a new admin</h2>

      {created && (
        <div className="alert alert-ok">
          Admin created. Send these login details to them:
          <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', marginTop: '8px' }}>
            {'Email: ' + created.email + '\nPassword: ' + created.password}
          </pre>
          <button className="btn btn-outline btn-small" onClick={copyLogin}>
            Copy login details
          </button>
        </div>
      )}

      <form className="form-card" onSubmit={addAdmin}>
        <div className="form-grid">
          <div className="form-group">
            <label className="form-label">Full name *</label>
            <input
              className="form-input"
              value={form.full_name}
              onChange={(e) => setForm({ ...form, full_name: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Email (login) *</label>
            <input
              className="form-input"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Password *</label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                className="form-input"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setForm({ ...form, password: makePassword() })}
              >
                New
              </button>
            </div>
          </div>
        </div>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Creating...' : 'Create admin'}
          </button>
        </div>
      </form>
    </>
  )
}

export default AdminTeam