import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../context/AuthContext.jsx'
import ChangePassword from './ChangePassword.jsx'
import DeviceGuard from './DeviceGuard.jsx'

function getAccessIssue(student) {
  if (!student) return 'no-profile'
  if (student.status === 'blocked') return 'blocked'
  if (student.status === 'expired') return 'expired'
  if (student.access_till) {
    const today = new Date().toLocaleDateString('en-CA')
    if (student.access_till < today) return 'expired'
  }
  return null
}

const messages = {
  blocked: {
    title: 'Access blocked',
    text: 'Your access is currently on hold. Please contact WINGZ Academy.',
  },
  expired: {
    title: 'Access expired',
    text: 'Your course validity has ended. Please contact WINGZ Academy to renew.',
  },
  'no-profile': {
    title: 'Profile not found',
    text: 'We could not find your student profile. Please contact WINGZ Academy.',
  },
}

function ProtectedRoute() {
  const { session, student, isAdmin, loading, signOut } = useAuth()

  if (loading) {
    return (
      <div className="login-page">
        <div className="login-card">
          <img src="/logo.png" alt="WINGZ Academy" className="login-logo" />
          <p className="login-sub">Loading...</p>
        </div>
      </div>
    )
  }

  if (!session) {
    return <Navigate to="/login" replace />
  }

  if (!isAdmin) {
    const issue = getAccessIssue(student)

    if (issue) {
      const info = messages[issue]
      return (
        <div className="login-page">
          <div className="login-card">
            <img src="/logo.png" alt="WINGZ Academy" className="login-logo" />
            <h1 className="login-title">{info.title}</h1>
            <p className="login-sub" style={{ marginTop: '10px' }}>
              {info.text}
            </p>
            <button className="btn btn-primary btn-block" onClick={signOut}>
              Logout
            </button>
          </div>
        </div>
      )
    }
  }

  if (student?.must_change_password) {
    return <ChangePassword />
  }

  if (isAdmin) {
    return <Outlet />
  }

  return (
    <DeviceGuard>
      <Outlet />
    </DeviceGuard>
  )
}

export default ProtectedRoute