import { useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import LevelTabs from './LevelTabs.jsx'
import { allTopics } from '../data/pages.js'
import { useAccess } from '../hooks/useAccess.js'

function TopicContent({ topic }) {
  const { levelsFor } = useAccess()
  const levels = levelsFor(topic.courseId)
  const [params] = useSearchParams()
  const wanted = params.get('level')
  const [level, setLevel] = useState(
    levels.includes(wanted) ? wanted : (levels[0] ?? '')
  )

  if (levels.length === 0) {
    return (
      <>
        <h1 className="page-title">{topic.title}</h1>
        <div className="empty-box" style={{ marginTop: '16px' }}>
          You are not enrolled in {topic.courseTitle}. Please contact WINGZ
          Academy to join.
        </div>
      </>
    )
  }

  return (
    <>
      <div className="breadcrumb">
        <Link to="/">Home</Link> /{' '}
        <Link to={topic.coursePath}>{topic.courseTitle}</Link> / {topic.title}
      </div>

      <div className="page-header">
        <span className="page-icon">{topic.icon}</span>
        <h1 className="page-title">{topic.title}</h1>
      </div>
      <p className="page-sub">{topic.description}</p>

      <LevelTabs levels={levels} active={level} onChange={setLevel} />

      <div className="empty-box">
        <div style={{ fontSize: '2rem' }}>🚧</div>
        <strong>
          {topic.title} - {level}
        </strong>
        <p>Content coming soon. Notes will be added here.</p>
      </div>
    </>
  )
}

function TopicPage() {
  const { pathname } = useLocation()
  const topic = allTopics.find((t) => t.path === pathname)

  if (!topic) {
    return (
      <>
        <h1 className="page-title">Page not found</h1>
        <p className="page-sub">
          <Link to="/">Back to Home</Link>
        </p>
      </>
    )
  }

  return <TopicContent key={pathname} topic={topic} />
}

export default TopicPage