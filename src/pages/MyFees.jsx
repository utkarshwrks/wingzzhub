import { useAuth } from '../context/AuthContext.jsx'
import { usePayments } from '../hooks/usePayments.js'
import { feeSummary, rupees, formatDate } from '../lib/fees.js'

function MyFees() {
  const { student } = useAuth()
  const { payments, loading, error } = usePayments()
  const fees = feeSummary(student, payments)

  return (
    <>
      <div className="page-header">
        <span className="page-icon">💳</span>
        <h1 className="page-title">My Fees & Status</h1>
      </div>
      <p className="page-sub">Your fee details and course status in one place.</p>

      <div className="stat-grid" style={{ marginTop: '20px' }}>
        <div className="stat-card">
          <div className="stat-label">Total Fees</div>
          <div className="stat-value">{rupees(fees.total)}</div>
          <div className="stat-note">{student?.course || 'Course not set'}</div>
        </div>

        <div className="stat-card">
          <div className="stat-label">Paid</div>
          <div className="stat-value">{rupees(fees.paid)}</div>
          <div className="stat-note">{fees.percent}% completed</div>
        </div>

        <div className="stat-card">
          <div className="stat-label">Due</div>
          <div className="stat-value">{rupees(fees.due)}</div>
          <div className="stat-note">
            {fees.due === 0
              ? 'No pending amount'
              : 'Next due date: ' + formatDate(student?.next_due_date)}
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-label">Status</div>
          <div className="stat-value">
            <span className={fees.badge}>{fees.status}</span>
          </div>
          <div className="stat-note">
            Access till {formatDate(student?.access_till)}
          </div>
        </div>
      </div>

      <div style={{ marginTop: '16px' }}>
        <div
          style={{
            height: '12px',
            background: 'var(--light-grey)',
            borderRadius: '999px',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: fees.percent + '%',
              height: '100%',
              background: 'var(--black)',
            }}
          />
        </div>
      </div>

      <h2 className="section-title">Payment History</h2>

      {error && (
        <div className="empty-box">Could not load payments. Please refresh the page.</div>
      )}

      {!error && loading && <div className="empty-box">Loading...</div>}

      {!error && !loading && payments.length === 0 && (
        <div className="empty-box">No payment records yet.</div>
      )}

      {!error && !loading && payments.length > 0 && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Amount</th>
                <th>Paid Via</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id}>
                  <td>{formatDate(p.paid_on)}</td>
                  <td>{rupees(p.amount)}</td>
                  <td>
                    <span className="badge badge-grey">{p.mode}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="info-box">
        <h3>How to pay</h3>
        <p>
          You can pay by UPI, bank transfer or cash. WINGZ Academy will add the
          payment details here. After paying, please send the screenshot or
          receipt to WINGZ Academy and your entry will be updated.
        </p>
      </div>
    </>
  )
}

export default MyFees