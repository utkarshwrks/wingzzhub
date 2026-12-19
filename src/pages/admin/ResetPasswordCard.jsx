import { useState } from 'react'
import { callAdminFunction } from '../../lib/adminApi.js'

function makePassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const values = new Uint32Array(10)
  crypto.getRandomValues(values)
  return Array.from(values, (v) => chars[v % chars.length]).join('')
}

function ResetPasswordCard({ student }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const [done, setDone] = useState(null)

  const reset = async (e) => {
    e.preventDefault()
    setMsg(null)
    setDone(null)

    if (password.length < 8) {
      return setMsg('The password must be at least 8 characters.')
    }

    const go = window.confirm(
      'Change the password for ' +
        student.full_name +
        '? The old password will stop working.'
    )
    if (!go) return

    setBusy(true)
    const result = await callAdminFunction({
      action: 'reset_password',
      user_id: student.id,
      password,
    })
    setBusy(false)

    if (!result.ok) return setMsg(result.error || 'Could not change the password.')

    setDone(password)
    setPassword('')
  }

  const copy = () => {
    const text =
      'WINGZHub login\n' +
      'App: ' + window.location.origin + '\n' +
      'Email: ' + student.email + '\n' +
      'Password: ' + done
    navigator.clipboard.writeText(text)
  }

  return (
    <>
      <h2 className="section-title">Reset password</h2>
      <form className="form-card" onSubmit={reset}>
        {msg && <div className="alert alert-err">{msg}</div>}

        {done && (
          <div className="alert alert-ok">
            New password set: <strong>{done}</strong>{' '}
            <button type="button" className="btn btn-outline btn-small" onClick={copy}>
              Copy login details
            </button>
          </div>
        )}

        <div className="form-group" style={{ maxWidth: '420px' }}>
          <label className="form-label">New password</label>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              className="form-input"
              value={password}
              placeholder="At least 8 characters"
              onChange={(e) => setPassword(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setPassword(makePassword())}
            >
              New
            </button>
          </div>
        </div>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Updating...' : 'Set new password'}
          </button>
        </div>
      </form>
    </>
  )
}

export default ResetPasswordCard