import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAdminData } from '../../hooks/useAdminData.js'
import { rupees, formatDate } from '../../lib/fees.js'
import { enrollmentLabel } from '../../lib/students.js'

const today = () => new Date().toLocaleDateString('en-CA')

const filters = [
  { value: 'all', label: 'All students' },
  { value: 'due', label: 'Fees due' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'partial', label: 'Partially paid' },
  { value: 'unpaid', label: 'Not paid' },
  { value: 'cleared', label: 'Cleared' },
]

function csvCell(value) {
  let text = String(value ?? '')
  if (/^[=+\-@]/.test(text)) text = "'" + text
  return '"' + text.replace(/"/g, '""') + '"'
}

function Fees() {
  const { students, loading, error } = useAdminData()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()

    return students.filter((s) => {
      if (q) {
        const text = [s.full_name, s.email, s.phone].join(' ').toLowerCase()
        if (!text.includes(q)) return false
      }

      switch (filter) {
        case 'due':
          return s.fees.due > 0
        case 'overdue':
          return s.fees.due > 0 && !!s.next_due_date && s.next_due_date < today()
        case 'partial':
          return s.fees.status === 'Partially Paid'
        case 'unpaid':
          return s.fees.status === 'Not Paid'
        case 'cleared':
          return s.fees.status === 'Cleared'
        default:
          return true
      }
    })
  }, [students, search, filter])

  if (loading) return <p className="page-sub">Loading fees...</p>
  if (error) return <div className="empty-box">Could not load data: {error}</div>

  const total = shown.reduce((sum, s) => sum + s.fees.total, 0)
  const collected = shown.reduce((sum, s) => sum + s.fees.paid, 0)
  const pending = shown.reduce((sum, s) => sum + s.fees.due, 0)

  const exportCsv = () => {
    const header = [
      'Name', 'Email', 'Phone', 'Courses', 'Total', 'Paid', 'Due', 'Status', 'Next due date',
    ]
    const rows = shown.map((s) => [
      s.full_name,
      s.email,
      s.phone ?? '',
      enrollmentLabel(s.enrollments),
      s.fees.total,
      s.fees.paid,
      s.fees.due,
      s.fees.status,
      s.next_due_date ?? '',
    ])

    const csv = [header, ...rows]
      .map((row) => row.map(csvCell).join(','))
      .join('\n')

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'wingz-fees.csv'
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <>
      <div className="page-header">
        <span className="page-icon">💰</span>
        <h1 className="page-title">Fees</h1>
      </div>
      <p className="page-sub">Fees of all students in one place.</p>

      <div className="stat-grid" style={{ marginTop: '16px' }}>
        <div className="stat-card">
          <div className="stat-label">Total Fees</div>
          <div className="stat-value">{rupees(total)}</div>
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

        <button className="btn btn-outline" onClick={exportCsv} disabled={shown.length === 0}>
          ⬇ Download CSV
        </button>
      </div>

      <div className="result-count">
        Showing {shown.length} of {students.length} students
      </div>

      {shown.length === 0 ? (
        <div className="empty-box">No student matches this filter.</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: '860px' }}>
            <thead>
              <tr>
                <th>Student</th>
                <th>Total</th>
                <th>Paid</th>
                <th>Due</th>
                <th>Status</th>
                <th>Next due date</th>
                <th>Last payment</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => {
                const overdue =
                  s.fees.due > 0 && !!s.next_due_date && s.next_due_date < today()
                return (
                  <tr key={s.id}>
                    <td>
                      <Link to={`/admin/students/${s.id}`} className="table-link">
                        {s.full_name}
                      </Link>
                      <span className="cell-sub">{s.email}</span>
                    </td>
                    <td>{rupees(s.fees.total)}</td>
                    <td>{rupees(s.fees.paid)}</td>
                    <td>{rupees(s.fees.due)}</td>
                    <td>
                      <span className={s.fees.badge}>{s.fees.status}</span>
                    </td>
                    <td>
                      {formatDate(s.next_due_date)}
                      {overdue && <span className="badge badge-red" style={{ marginLeft: '6px' }}>Overdue</span>}
                    </td>
                    <td>{s.payments[0] ? formatDate(s.payments[0].paid_on) : '-'}</td>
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

export default Fees