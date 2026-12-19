import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext.jsx'

const REASON_KEY = 'wingz_logout_reason'

function Login() {
  const { session, loading, signIn } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [notice] = useState(() => sessionStorage.getItem(REASON_KEY))

  useEffect(() => {
    sessionStorage.removeItem(REASON_KEY)
  }, [])

  if (!loading && session) {
    return <Navigate to="/" replace />
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setSubmitting(true)

    const { error: signInError } = await signIn(
      email.trim().toLowerCase(),
      password
    )

    if (signInError) {
      setError(
        signInError.message === 'Invalid login credentials'
          ? 'Incorrect email or password.'
          : signInError.message
      )
    }

    setSubmitting(false)
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <img src="/logo.png" alt="WINGZ Academy" className="login-logo" />
        <h1 className="login-title">WINGZHub</h1>
        <p className="login-sub">Login to continue your learning</p>

        <form onSubmit={handleSubmit}>
          {notice && (
            <div className="alert alert-err" style={{ textAlign: 'left' }}>
              {notice}
            </div>
          )}

          {error && (
            <div className="alert alert-err" style={{ textAlign: 'left' }}>
              {error}
            </div>
          )}

          <div className="form-group">
            <label className="form-label" htmlFor="email">
              Email
            </label>
            <input
              id="email"
              className="form-input"
              type="email"
              placeholder="Enter your email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="password">
              Password
            </label>
            <input
              id="password"
              className="form-input"
              type={showPassword ? 'text' : 'password'}
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <label className="login-note" style={{ display: 'block' }}>
              <input
                type="checkbox"
                checked={showPassword}
                onChange={(e) => setShowPassword(e.target.checked)}
              />{' '}
              Show password
            </label>
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={submitting}
          >
            {submitting ? 'Logging in...' : 'Login'}
          </button>
        </form>

        <p className="login-note">
          Access is only for WINGZ Academy students. Forgot your password or
          not able to log in? Contact WINGZ Academy.
        </p>
      </div>
    </div>
  )
}

export default Login