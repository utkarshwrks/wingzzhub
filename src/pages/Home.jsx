import { Link } from 'react-router-dom'
import NotesCard from '../components/NotesCard.jsx'
import { lastWeekTopper } from '../data/demo.js'
import { useAuth } from '../context/AuthContext.jsx'
import { useAccess } from '../hooks/useAccess.js'
import { usePayments } from '../hooks/usePayments.js'
import { feeSummary, rupees, formatDate } from '../lib/fees.js'

function Home() {
  const { student } = useAuth()
  const { myCourses } = useAccess()
  const { payments } = usePayments()
  const fees = feeSummary(student, payments)

  return (
    <>
      <div className="hero">
        <h1>Hello, {student?.full_name || 'Student'} 👋</h1>
        <p>Welcome back to WINGZHub. Keep learning, keep growing.</p>
      </div>

      <div className="topper-banner">
        <span className="trophy">🏆</span>
        <div>
          <strong>Last week&apos;s topper: {lastWeekTopper.name}</strong>
          <span>
            Scored {lastWeekTopper.score}/{lastWeekTopper.total} in the quiz of{' '}
            {lastWeekTopper.week}
          </span>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-label">My Courses</div>
          {myCourses.length === 0 ? (
            <div className="stat-note">No course assigned yet</div>
          ) : (
            myCourses.map((course) => (
              <div key={course.id} className="stat-note">
                {course.icon} {course.title}
              </div>
            ))
          )}
        </div>

        <div className="stat-card">
          <div className="stat-label">Fees</div>
          <div className="stat-value">
            <span className={fees.badge}>{fees.status}</span>
          </div>
          <div className="stat-note">
            Due: {rupees(fees.due)} · <Link to="/my-fees">View details</Link>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-label">Access Till</div>
          <div className="stat-value">{formatDate(student?.access_till)}</div>
          <div className="stat-note">Course access validity</div>
        </div>
      </div>

      <h2 className="section-title">Start Learning</h2>

      {myCourses.length === 0 && (
        <div className="empty-box">
          You are not enrolled in any course yet. Please contact WINGZ Academy.
        </div>
      )}

      <div className="card-grid">
        {myCourses.map((course) => (
          <Link key={course.id} to={course.path} className="card-link">
            <NotesCard
              icon={course.icon}
              title={course.title}
              description={course.description}
              level="Basic · Intermediate · Advanced"
            />
          </Link>
        ))}

        <Link to="/quiz" className="card-link">
          <NotesCard
            icon="📝"
            title="Weekly Quiz"
            description="Take this week's quiz and climb the leaderboard."
          />
        </Link>

        <Link to="/leaderboard" className="card-link">
          <NotesCard
            icon="🏆"
            title="Leaderboard"
            description="See who is leading this week."
          />
        </Link>
      </div>
    </>
  )
}

export default Home