import { useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { useAuth } from '../context/AuthContext.jsx'

function ChangePassword() {
  const { refreshProfile, signOut } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e) => {
    e.preventDefault()
    setError('')

    if (password.length < 8) return setError('Your password must be at least 8 characters.')
    if (password !== confirm) return setError('The two passwords do not match.')

    setBusy(true)

    const { error: updateError } = await supabase.auth.updateUser({ password })

    if (updateError) {
      setBusy(false)
      return setError(updateError.message)
    }

    const { error: flagError } = await supabase.rpc('mark_password_changed')
    setBusy(false)

    if (flagError) {
      return setError(
        'Your password was changed, but we could not finish. Please log out and log in again with your new password. (' +
          flagError.message +
          ')'
      )
    }

    await refreshProfile()
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <img src="/logo.png" alt="WINGZ Academy" className="login-logo" />
        <h1 className="login-title">Set your password</h1>
        <p className="login-sub">
          For your security, please choose your own password. Only you should
          know it. Do not share it with anyone.
        </p>

        <form onSubmit={submit}>
          {error && (
            <div className="alert alert-err" style={{ textAlign: 'left' }}>
              {error}
            </div>
          )}

          <div className="form-group">
            <label className="form-label" htmlFor="newpw">New password</label>
            <input
              id="newpw"
              className="form-input"
              type={show ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              required
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="confirmpw">Confirm new password</label>
            <input
              id="confirmpw"
              className="form-input"
              type={show ? 'text' : 'password'}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
            />
            <label className="login-note" style={{ display: 'block' }}>
              <input
                type="checkbox"
                checked={show}
                onChange={(e) => setShow(e.target.checked)}
              />{' '}
              Show password
            </label>
          </div>

          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Saving...' : 'Save password and continue'}
          </button>
        </form>

        <button
          className="btn btn-outline btn-block"
          style={{ marginTop: '10px' }}
          onClick={signOut}
        >
          Logout
        </button>
      </div>
    </div>
  )
}

export default ChangePassword