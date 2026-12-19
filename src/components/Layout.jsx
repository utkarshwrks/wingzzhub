import { useState } from 'react'
import { Outlet } from 'react-router-dom'
import Navbar from './Navbar.jsx'
import Sidebar from './Sidebar.jsx'
import Footer from './Footer.jsx'

function Layout() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)

  const handleMenuClick = () => {
    if (window.innerWidth <= 860) {
      setMobileOpen(!mobileOpen)
    } else {
      setCollapsed(!collapsed)
    }
  }

  return (
    <>
      <Navbar onMenuClick={handleMenuClick} />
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