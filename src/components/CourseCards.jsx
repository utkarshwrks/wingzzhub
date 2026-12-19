import { Link } from 'react-router-dom'
import { courses } from '../data/pages.js'
import { rupees } from '../lib/fees.js'
import { courseFeeStats } from '../lib/students.js'

function CourseCards({ students }) {
  return (
    <div className="stat-grid">
      {courses.map((course) => {
        const inCourse = students.filter((s) =>
          s.enrollments.some((e) => e.course === course.id)
        )

        let total = 0
        let paid = 0
        let due = 0

        inCourse.forEach((s) => {
          const stats = courseFeeStats(s, course.id)
          total += stats.total
          paid += stats.paid
          due += stats.due
        })

        const active = inCourse.filter((s) => s.access === 'active').length

        return (
          <Link
            key={course.id}
            to={`/admin/courses/${course.id}`}
            className="card-link"
          >
            <div className="stat-card">
              <div className="stat-label">
                {course.icon} {course.title}
              </div>
              <div className="stat-value">{inCourse.length} students</div>
              <div className="stat-note">{active} active</div>
              <div className="stat-note">Total fees: {rupees(total)}</div>
              <div className="stat-note">Collected: {rupees(paid)}</div>
              <div className="stat-note">Pending: {rupees(due)}</div>
            </div>
          </Link>
        )
      })}
    </div>
  )
}

export default CourseCards