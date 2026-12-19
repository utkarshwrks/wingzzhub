import { Link } from 'react-router-dom'
import { useAdminData } from '../../hooks/useAdminData.js'
import { rupees, formatDate } from '../../lib/fees.js'
import { accessBadge } from '../../lib/students.js'
import CourseCards from '../../components/CourseCards.jsx'

function AdminDashboard() {
  const { students, loading, error } = useAdminData()

  if (loading) return <p className="page-sub">Loading dashboard...</p>

  if (error) {
    return <div className="empty-box">Could not load data: {error}</div>
  }

  const count = (access) => students.filter((s) => s.access === access).length

  const totalFees = students.reduce((sum, s) => sum + s.fees.total, 0)
  const collected = students.reduce((sum, s) => sum + s.fees.paid, 0)
  const pending = students.reduce((sum, s) => sum + s.fees.due, 0)
  const withoutCourse = students.filter((s) => s.enrollments.length === 0)

  const pendingList = students
    .filter((s) => s.fees.due > 0)
    .sort((a, b) => b.fees.due - a.fees.due)
    .slice(0, 5)

  const expiringList = students
    .filter((s) => s.access === 'active' && s.daysLeft !== null && s.daysLeft <= 7)
    .sort((a, b) => a.daysLeft - b.daysLeft)

  return (
    <>
      <div className="page-header">
        <span className="page-icon">📊</span>
        <h1 className="page-title">Admin Dashboard</h1>
      </div>
      <p className="page-sub">Students and fees at a glance.</p>

      <div style={{ margin: '16px 0' }}>
        <Link to="/admin/students/new">
          <button className="btn btn-primary">➕ Add Student</button>
        </Link>{' '}
        <Link to="/admin/students">
          <button className="btn btn-outline">View all students</button>
        </Link>
      </div>

      {withoutCourse.length > 0 && (
        <div className="alert alert-err">
          {withoutCourse.length} student(s) have no course assigned and will see
          an empty app. Open them from the Students list and tick their courses.
        </div>
      )}

      <h2 className="section-title">Students</h2>
      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-label">Total Students</div>
          <div className="stat-value">{students.length}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Active</div>
          <div className="stat-value">{count('active')}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Blocked</div>
          <div className="stat-value">{count('blocked')}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Expired</div>
          <div className="stat-value">{count('expired')}</div>
        </div>
      </div>

      <h2 className="section-title">Fees</h2>
      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-label">Total Fees</div>
          <div className="stat-value">{rupees(totalFees)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Collected</div>
          <div className="stat-value">{rupees(collected)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Pending</div>
          <div className="stat-value">{rupees(pending)}</div>
        </div>
      </div>

      <h2 className="section-title">Courses</h2>
      <CourseCards students={students} />
      <h2 className="section-title">Fees pending (top 5)</h2>
      {pendingList.length === 0 ? (
        <div className="empty-box">No pending fees. 🎉</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Student</th>
                <th>Paid</th>
                <th>Due</th>
                <th>Next due date</th>
              </tr>
            </thead>
            <tbody>
              {pendingList.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link to={`/admin/students/${s.id}`} className="table-link">
                      {s.full_name}
                    </Link>
                  </td>
                  <td>{rupees(s.fees.paid)}</td>
                  <td>
                    <span className="badge badge-yellow">{rupees(s.fees.due)}</span>
                  </td>
                  <td>{formatDate(s.next_due_date)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="section-title">Access ending soon (next 7 days)</h2>
      {expiringList.length === 0 ? (
        <div className="empty-box">No student&apos;s access is ending soon.</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Student</th>
                <th>Access till</th>
                <th>Days left</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {expiringList.map((s) => {
                const badge = accessBadge(s.access)
                return (
                  <tr key={s.id}>
                    <td>
                      <Link to={`/admin/students/${s.id}`} className="table-link">
                        {s.full_name}
                      </Link>
                    </td>
                    <td>{formatDate(s.access_till)}</td>
                    <td>{s.daysLeft}</td>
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

export default AdminDashboard