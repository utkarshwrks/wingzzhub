import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext.jsx'

function Navbar({ onMenuClick }) {
  const { student, session, signOut } = useAuth()

  const name = student?.full_name || session?.user?.email || 'Student'
  const initial = name.charAt(0).toUpperCase()

  return (
    <header className="navbar">
      <div className="navbar-left">
        <button className="menu-btn" onClick={onMenuClick} aria-label="Open menu">
          ☰
        </button>
        <Link to="/" className="brand">
          <img src="/logo.png" alt="WINGZ Academy" className="brand-logo" />
          <span className="brand-name">WINGZHub</span>
        </Link>
      </div>

      <div className="navbar-right">
        <span className="user-name">{name}</span>
        <div className="user-avatar">{initial}</div>
        <button
          className="btn btn-outline"
          style={{ padding: '6px 12px', fontSize: '0.85rem' }}
          onClick={signOut}
        >
          Logout
        </button>
      </div>
    </header>
  )
}

export default Navbar