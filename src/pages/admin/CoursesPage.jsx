import { useAdminData } from '../../hooks/useAdminData.js'
import CourseCards from '../../components/CourseCards.jsx'
import { rupees } from '../../lib/fees.js'
import { unassignedPaid } from '../../lib/students.js'

function CoursesPage() {
  const { students, loading, error } = useAdminData()

  if (loading) return <p className="page-sub">Loading...</p>
  if (error) return <div className="empty-box">Could not load data: {error}</div>

  const unassigned = students.reduce((sum, s) => sum + unassignedPaid(s), 0)

  return (
    <>
      <div className="page-header">
        <span className="page-icon">📈</span>
        <h1 className="page-title">Course Reports</h1>
      </div>
      <p className="page-sub">
        Students and fees of each course. Click a course to see its students.
      </p>

      {unassigned > 0 && (
        <div className="alert alert-err">
          {rupees(unassigned)} of payments are not linked to a course, so they
          are not counted in the course cards below. To link them, open the
          student, delete the payment and add it again with the course
          selected.
        </div>
      )}

      <div style={{ marginTop: '16px' }}>
        <CourseCards students={students} />
      </div>
    </>
  )
}

export default CoursesPage