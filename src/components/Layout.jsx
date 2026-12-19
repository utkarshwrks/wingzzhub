import { useState } from 'react'
import { Outlet } from 'react-router-dom'
import Navbar from './Navbar.jsx'
import Sidebar from './Sidebar.jsx'
import Footer from './Footer.jsx'
import Watermark from './Watermark.jsx'
import { useAuth } from '../context/AuthContext.jsx'

function Layout() {
  const { student, isAdmin } = useAuth()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)

  const handleMenuClick = () => {
    if (window.innerWidth <= 860) {
      setMobileOpen(!mobileOpen)
    } else {
      setCollapsed(!collapsed)
    }
  }

  const watermarkText =
    !isAdmin && student
      ? `${student.full_name} · ${student.phone || student.email}`
      : null

  return (
    <>
      <Navbar onMenuClick={handleMenuClick} />
      {watermarkText && <Watermark text={watermarkText} />}
      <div className={collapsed ? 'app-body collapsed' : 'app-body'}>
        <Sidebar isOpen={mobileOpen} onClose={() => setMobileOpen(false)} />
        <div className="app-main">
          <main className="page-content">
            <Outlet />
          </main>
          <Footer />
        </div>
      </div>
    </>
  )
}

export default Layout