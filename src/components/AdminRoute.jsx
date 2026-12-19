import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../context/AuthContext.jsx'

function AdminRoute() {
  const { isAdmin, loading } = useAuth()

  if (loading) {
    return <p className="page-sub">Loading...</p>
  }

  if (!isAdmin) {
    return <Navigate to="/" replace />
  }

  return <Outlet />
}

export default AdminRoute