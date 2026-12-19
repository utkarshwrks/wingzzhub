import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAdminData } from '../../hooks/useAdminData.js'
import { courses } from '../../data/pages.js'
import { rupees, formatDate } from '../../lib/fees.js'
import { accessBadge, enrolledCourses } from '../../lib/students.js'

const filters = [
  { value: 'all', label: 'All students' },
  { value: 'active', label: 'Active' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'expired', label: 'Expired' },
  { value: 'due', label: 'Fees due' },
  { value: 'expiring', label: 'Expiring in 7 days' },
]

function Students() {
  const { students, loading, error } = useAdminData()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [course, setCourse] = useState('all')

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()

    return students.filter((s) => {
      if (q) {
        const text = [s.full_name, s.email, s.phone].join(' ').toLowerCase()
        if (!text.includes(q)) return false
      }

      if (course !== 'all' && !s.enrollments.some((e) => e.course === course)) {
        return false
      }

      switch (filter) {
        case 'active':
        case 'blocked':
        case 'expired':
          return s.access === filter
        case 'due':
          return s.fees.due > 0
        case 'expiring':
          return s.access === 'active' && s.daysLeft !== null && s.daysLeft <= 7
        default:
          return true
      }
    })
  }, [students, search, filter, course])

  if (loading) return <p className="page-sub">Loading students...</p>

  if (error) {
    return <div className="empty-box">Could not load data: {error}</div>
  }

  return (
    <>
      <div className="page-header">
        <span className="page-icon">🎓</span>
        <h1 className="page-title">Students</h1>
      </div>
      <p className="page-sub">All students, their courses, fees and access in one place.</p>

      <div className="toolbar">
        <input
          className="form-input toolbar-search"
          type="text"
          placeholder="Search by name, email or phone"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <select
          className="form-input"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          {filters.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>

        <select
          className="form-input"
          value={course}
          onChange={(e) => setCourse(e.target.value)}
        >
          <option value="all">All courses</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>

        <Link to="/admin/students/new">
          <button className="btn btn-primary">➕ Add Student</button>
        </Link>
      </div>

      <div className="result-count">
        Showing {shown.length} of {students.length} students
      </div>

      {shown.length === 0 ? (
        <div className="empty-box">
          {students.length === 0
            ? 'There are no students yet. Use "Add Student" to add the first one.'
            : 'No student matches this search or filter.'}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: '900px' }}>
            <thead>
              <tr>
                <th>Student</th>
                <th>Courses</th>
                <th>Fees (paid / total)</th>
                <th>Due</th>
                <th>Access till</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => {
                const badge = accessBadge(s.access)
                const taken = enrolledCourses(s.enrollments)
                return (
                  <tr key={s.id}>
                    <td>
                      <Link to={`/admin/students/${s.id}`} className="table-link">
                        {s.full_name}
                      </Link>
                      <span className="cell-sub">{s.email}</span>
                    </td>
                    <td>
                      {taken.length === 0 ? (
                        <span className="badge badge-red">No course</span>
                      ) : (
                        taken.map((c) => (
                          <span key={c.id} className="cell-sub" style={{ color: 'var(--black)' }}>
                            {c.icon} {c.title}
                          </span>
                        ))
                      )}
                    </td>
                    <td>
                      {rupees(s.fees.paid)} / {rupees(s.fees.total)}
                    </td>
                    <td>
                      <span className={s.fees.badge}>
                        {s.fees.due > 0 ? rupees(s.fees.due) : s.fees.status}
                      </span>
                    </td>
                    <td>
                      {formatDate(s.access_till)}
                      {s.daysLeft !== null && s.access === 'active' && s.daysLeft <= 7 && (
                        <span className="cell-sub">{s.daysLeft} days left</span>
                      )}
                    </td>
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

export default Students