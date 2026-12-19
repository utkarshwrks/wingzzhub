import { useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext.jsx'
import { useAccess } from '../hooks/useAccess.js'

const homeGroup = {
  id: 'home',
  heading: null,
  links: [{ to: '/', icon: '🏠', label: 'Home' }],
}

const adminGroup = {
  id: 'admin',
  heading: 'Admin Panel',
  icon: '🛠️',
  links: [
    { to: '/admin', icon: '📊', label: 'Dashboard' },
    { to: '/admin/students', icon: '🎓', label: 'Students' },
    { to: '/admin/students/new', icon: '➕', label: 'Add Student' },
    { to: '/admin/fees', icon: '💰', label: 'Fees' },
    { to: '/admin/courses', icon: '📈', label: 'Course Reports' },
    { to: '/admin/content', icon: '🗂️', label: 'Content Manager' },
    { to: '/admin/reviews', icon: '📝', label: 'Resume & LinkedIn Reviews' },
    { to: '/admin/quizzes', icon: '🧠', label: 'Quizzes' },
    { to: '/admin/library', icon: '📚', label: 'Library Manager' },
    { to: '/admin/team', icon: '👥', label: 'Admin Team' },
  ],
}

const libraryGroup = {
  id: 'library',
  heading: 'Library',
  icon: '📖',
  links: [
    { to: '/library/newsletter', icon: '📰', label: 'WINGZ Newsletter' },
    { to: '/library/articles', icon: '📄', label: 'Articles' },
    { to: '/library/youtube', icon: '▶️', label: 'YouTube Channels' },
    { to: '/library/novels', icon: '📕', label: 'Novels' },
  ],
}

const practiceGroup = {
  id: 'practice',
  heading: 'Practice',
  icon: '🏆',
  links: [
    { to: '/quiz', icon: '📝', label: 'Weekly Quiz' },
    { to: '/leaderboard', icon: '🏆', label: 'Leaderboard' },
  ],
}

const accountGroup = {
  id: 'account',
  heading: 'My Account',
  icon: '👤',
  links: [{ to: '/my-fees', icon: '💳', label: 'My Fees & Status' }],
}

function groupHasPath(group, pathname) {
  return group.links.some((link) =>
    link.to === '/'
      ? pathname === '/'
      : pathname === link.to || pathname.startsWith(link.to + '/')
  )
}

function Sidebar({ isOpen, onClose }) {
  const { pathname } = useLocation()
  const { isAdmin } = useAuth()
  const { myCourses } = useAccess()

  const courseGroups = myCourses.map((course) => ({
    id: course.id,
    heading: course.title,
    icon: course.icon,
    links: [
      { to: course.path, icon: '📚', label: 'All Topics' },
      ...course.topics.map((topic) => ({
        to: `${course.path}/${topic.slug}`,
        icon: topic.icon,
        label: topic.title,
      })),
    ],
  }))

  const visibleMenu = [
    homeGroup,
    ...(isAdmin ? [adminGroup] : []),
    ...courseGroups,
    libraryGroup,
    practiceGroup,
    accountGroup,
  ]

  const [openIds, setOpenIds] = useState(() =>
    visibleMenu
      .filter((g) => g.heading && groupHasPath(g, pathname))
      .map((g) => g.id)
  )

  const toggle = (id) => {
    setOpenIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    )
  }

  const renderLink = (link) => (
    <NavLink
      key={link.to}
      to={link.to}
      end
      onClick={onClose}
      className={({ isActive }) =>
        isActive ? 'sidebar-link active' : 'sidebar-link'
      }
    >
      <span className="sidebar-icon">{link.icon}</span>
      {link.label}
    </NavLink>
  )

  return (
    <>
      <div
        className={isOpen ? 'sidebar-overlay show' : 'sidebar-overlay'}
        onClick={onClose}
      />
      <aside className={isOpen ? 'sidebar open' : 'sidebar'}>
        {visibleMenu.map((group) => {
          if (!group.heading) {
            return (
              <div className="sidebar-group" key={group.id}>
                {group.links.map(renderLink)}
              </div>
            )
          }

          const isGroupOpen = openIds.includes(group.id)

          return (
            <div className="sidebar-group" key={group.id}>
              <button
                className={
                  groupHasPath(group, pathname)
                    ? 'sidebar-group-btn current'
                    : 'sidebar-group-btn'
                }
                onClick={() => toggle(group.id)}
              >
                <span className="sidebar-icon">{group.icon}</span>
                <span className="sidebar-group-title">{group.heading}</span>
                <span className="sidebar-arrow">{isGroupOpen ? '▾' : '▸'}</span>
              </button>
              {isGroupOpen && (
                <div className="sidebar-sublinks">{group.links.map(renderLink)}</div>
              )}
            </div>
          )
        })}
      </aside>
    </>
  )
}

export default Sidebar