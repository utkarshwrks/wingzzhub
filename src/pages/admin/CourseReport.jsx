import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAdminData } from '../../hooks/useAdminData.js'
import { courses } from '../../data/pages.js'
import { rupees, formatDate } from '../../lib/fees.js'
import { accessBadge, courseFeeStats, feeLabel } from '../../lib/students.js'

const filters = [
  { value: 'all', label: 'All students' },
  { value: 'due', label: 'Fees due' },
  { value: 'cleared', label: 'Cleared' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Blocked or expired' },
]

function Report({ course }) {
  const { students, loading, error } = useAdminData()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')

  const rows = useMemo(
    () =>
      students
        .filter((s) => s.enrollments.some((e) => e.course === course.id))
        .map((s) => ({ student: s, stats: courseFeeStats(s, course.id) })),
    [students, course.id]
  )

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()

    return rows.filter(({ student, stats }) => {
      if (q) {
        const text = [student.full_name, student.email, student.phone].join(' ').toLowerCase()
        if (!text.includes(q)) return false
      }

      switch (filter) {
        case 'due':
          return stats.due > 0
        case 'cleared':
          return stats.total > 0 && stats.due === 0
        case 'active':
          return student.access === 'active'
        case 'inactive':
          return student.access !== 'active'
        default:
          return true
      }
    })
  }, [rows, search, filter])

  if (loading) return <p className="page-sub">Loading...</p>
  if (error) return <div className="empty-box">Could not load data: {error}</div>

  const total = rows.reduce((sum, r) => sum + r.stats.total, 0)
  const paid = rows.reduce((sum, r) => sum + r.stats.paid, 0)
  const due = rows.reduce((sum, r) => sum + r.stats.due, 0)
  const active = rows.filter((r) => r.student.access === 'active').length

  return (
    <>
      <div className="breadcrumb">
        <Link to="/admin">Admin</Link> / <Link to="/admin/courses">Course Reports</Link> /{' '}
        {course.title}
      </div>

      <div className="page-header">
        <span className="page-icon">{course.icon}</span>
        <h1 className="page-title">{course.title}</h1>
      </div>
      <p className="page-sub">All students of this course with their fees.</p>

      <div className="stat-grid" style={{ marginTop: '16px' }}>
        <div className="stat-card">
          <div className="stat-label">Students</div>
          <div className="stat-value">{rows.length}</div>
          <div className="stat-note">{active} active</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Total Fees</div>
          <div className="stat-value">{rupees(total)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Collected</div>
          <div className="stat-value">{rupees(paid)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Pending</div>
          <div className="stat-value">{rupees(due)}</div>
        </div>
      </div>

      <div className="toolbar">
        <input
          className="form-input toolbar-search"
          type="text"
          placeholder="Search by name, email or phone"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <select className="form-input" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {filters.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </div>

      <div className="result-count">
        Showing {shown.length} of {rows.length} students
      </div>

      {shown.length === 0 ? (
        <div className="empty-box">
          {rows.length === 0
            ? 'No student has taken this course yet.'
            : 'No student matches this search or filter.'}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: '860px' }}>
            <thead>
              <tr>
                <th>Student</th>
                <th>Course fee</th>
                <th>Paid</th>
                <th>Due</th>
                <th>Fees status</th>
                <th>Access till</th>
                <th>Account</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ student, stats }) => {
                const fee = feeLabel(stats.total, stats.paid)
                const badge = accessBadge(student.access)
                return (
                  <tr key={student.id}>
                    <td>
                      <Link to={`/admin/students/${student.id}`} className="table-link">
                        {student.full_name}
                      </Link>
                      <span className="cell-sub">{student.email}</span>
                    </td>
                    <td>{rupees(stats.total)}</td>
                    <td>{rupees(stats.paid)}</td>
                    <td>{rupees(stats.due)}</td>
                    <td>
                      <span className={fee.badge}>{fee.status}</span>
                    </td>
                    <td>{formatDate(student.access_till)}</td>
                    <td>
                      <span className={badge.className}>{badge.label}</span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function CourseReport() {
  const { id } = useParams()
  const course = courses.find((c) => c.id === id)

  if (!course) {
    return (
      <>
        <h1 className="page-title">Course not found</h1>
        <p className="page-sub">
          <Link to="/admin/courses">Back to Course Reports</Link>
        </p>
      </>
    )
  }

  return <Report key={course.id} course={course} />
}

export default CourseReport