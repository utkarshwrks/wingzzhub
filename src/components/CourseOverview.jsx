import { useState } from 'react'
import { Link } from 'react-router-dom'
import LevelTabs from './LevelTabs.jsx'
import NotesCard from './NotesCard.jsx'
import { courses } from '../data/pages.js'
import { useAccess } from '../hooks/useAccess.js'

function CourseOverview({ courseId }) {
  const course = courses.find((c) => c.id === courseId)
  const { levelsFor } = useAccess()
  const levels = levelsFor(courseId)
  const [level, setLevel] = useState(levels[0] ?? '')

  if (!course) return null

  if (levels.length === 0) {
    return (
      <>
        <h1 className="page-title">{course.title}</h1>
        <div className="empty-box" style={{ marginTop: '16px' }}>
          You are not enrolled in this course. Please contact WINGZ Academy to
          join.
        </div>
      </>
    )
  }

  return (
    <>
      <div className="breadcrumb">
        <Link to="/">Home</Link> / {course.title}
      </div>

      <div className="page-header">
        <span className="page-icon">{course.icon}</span>
        <h1 className="page-title">{course.title}</h1>
      </div>
      <p className="page-sub">{course.description}</p>

      <LevelTabs levels={levels} active={level} onChange={setLevel} />

      <h2 className="section-title">{level} level topics</h2>
      <div className="card-grid">
        {course.topics.map((topic) => (
          <Link
            key={topic.slug}
            to={`${course.path}/${topic.slug}?level=${level}`}
            className="card-link"
          >
            <NotesCard
              icon={topic.icon}
              title={topic.title}
              description={topic.description}
              level={level}
            />
          </Link>
        ))}
      </div>
    </>
  )
}

export default CourseOverview