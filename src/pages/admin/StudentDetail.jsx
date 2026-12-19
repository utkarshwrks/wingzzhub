import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase.js'
import { useAdminData } from '../../hooks/useAdminData.js'
import { rupees, formatDate } from '../../lib/fees.js'
import { accessBadge, enrollmentLabel } from '../../lib/students.js'
import { keysToEnrollments } from '../../lib/levels.js'
import EnrollmentPicker from '../../components/EnrollmentPicker.jsx'
import ResetPasswordCard from './ResetPasswordCard.jsx'
import DevicesCard from './DevicesCard.jsx'

const today = () => new Date().toLocaleDateString('en-CA')
const modes = ['Cash', 'UPI', 'Bank Transfer', 'Card', 'Other']

function StudentEditor({ student, reload }) {
  const currentCourses = student.enrollments.map((e) => e.course)

  const [form, setForm] = useState({
    full_name: student.full_name || '',
    phone: student.phone || '',
    status: student.status,
    access_till: student.access_till || '',
    total_fee: String(student.total_fee ?? 0),
    next_due_date: student.next_due_date || '',
  })
  const [picked, setPicked] = useState(currentCourses)
  const [pay, setPay] = useState({
    amount: '',
    mode: 'UPI',
    paid_on: today(),
    note: '',
  })
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)

  const setField = (name, value) =>
    setForm((prev) => ({ ...prev, [name]: value }))
  const setPayField = (name, value) =>
    setPay((prev) => ({ ...prev, [name]: value }))

  const ok = (text) => setMsg({ type: 'ok', text })
  const fail = (text) => setMsg({ type: 'err', text })

  const saveStudent = async (e) => {
    e.preventDefault()
    setMsg(null)

    if (!form.full_name.trim()) return fail('The name cannot be empty.')

    const fee = Number(form.total_fee)
    if (Number.isNaN(fee) || fee < 0) return fail('Please enter a valid total fee.')

    if (picked.length === 0) return fail('Please select at least one course.')

    const toAdd = picked.filter((c) => !currentCourses.includes(c))
    const toRemove = currentCourses.filter((c) => !picked.includes(c))

    if (toRemove.length > 0) {
      const go = window.confirm(
        'Removed courses will disappear from the student\u2019s app. Continue?'
      )
      if (!go) return
    }

    setBusy(true)

    const { error } = await supabase
      .from('students')
      .update({
        full_name: form.full_name.trim(),
        phone: form.phone.trim() || null,
        status: form.status,
        access_till: form.access_till || null,
        total_fee: fee,
        next_due_date: form.next_due_date || null,
        course: enrollmentLabel(keysToEnrollments(picked)),
      })
      .eq('id', student.id)

    if (error) {
      setBusy(false)
      return fail('Could not save: ' + error.message)
    }

    if (toAdd.length > 0) {
      const { error: addError } = await supabase
        .from('enrollments')
        .insert(toAdd.map((course) => ({ student_id: student.id, course })))

      if (addError) {
        setBusy(false)
        return fail('The courses could not be added: ' + addError.message)
      }
    }

    if (toRemove.length > 0) {
      const { error: removeError } = await supabase
        .from('enrollments')
        .delete()
        .eq('student_id', student.id)
        .in('course', toRemove)

      if (removeError) {
        setBusy(false)
        return fail('The courses could not be removed: ' + removeError.message)
      }
    }

    setBusy(false)
    ok('Student details saved.')
    reload()
  }

  const toggleBlock = async () => {
    setMsg(null)
    const blocking = student.status !== 'blocked'
    const question = blocking
      ? 'Block ' + student.full_name + '? They will not be able to open the app.'
      : 'Unblock ' + student.full_name + '?'

    if (!window.confirm(question)) return

    const newStatus = blocking ? 'blocked' : 'active'
    setBusy(true)
    const { error } = await supabase
      .from('students')
      .update({ status: newStatus })
      .eq('id', student.id)
    setBusy(false)

    if (error) return fail('Could not change the status: ' + error.message)
    setField('status', newStatus)
    ok(blocking ? 'The student has been blocked.' : 'The student has been unblocked.')
    reload()
  }

  const addPayment = async (e) => {
    e.preventDefault()
    setMsg(null)

    const amount = Number(pay.amount)
    if (!amount || amount <= 0) return fail('The amount must be greater than 0.')
    if (!pay.paid_on) return fail('Please choose the payment date.')

    if (student.fees.total > 0 && amount > student.fees.due) {
      const go = window.confirm(
        'This amount is more than the due amount (' +
          rupees(student.fees.due) +
          '). Add it anyway?'
      )
      if (!go) return
    }

    setBusy(true)
    const { error } = await supabase.from('payments').insert({
      student_id: student.id,
      amount,
      mode: pay.mode,
      paid_on: pay.paid_on,
      note: pay.note.trim() || null,
    })
    setBusy(false)

    if (error) return fail('Could not add the payment: ' + error.message)
    setPay({ amount: '', mode: pay.mode, paid_on: today(), note: '' })
    ok('Payment added.')
    reload()
  }

  const deletePayment = async (payment) => {
    const go = window.confirm(
      'Delete the payment of ' +
        rupees(payment.amount) +
        ' (' +
        formatDate(payment.paid_on) +
        ')?'
    )
    if (!go) return

    setMsg(null)
    const { error } = await supabase.from('payments').delete().eq('id', payment.id)

    if (error) return fail('Could not delete the payment: ' + error.message)
    ok('Payment deleted.')
    reload()
  }

  const badge = accessBadge(student.access)
  const isBlocked = student.status === 'blocked'

  return (
    <>
      <div className="breadcrumb">
        <Link to="/admin">Admin</Link> / <Link to="/admin/students">Students</Link> /{' '}
        {student.full_name}
      </div>

      <div className="page-header">
        <span className="page-icon">🎓</span>
        <h1 className="page-title">{student.full_name}</h1>
        <span className={badge.className}>{badge.label}</span>
      </div>
      <p className="page-sub">{student.email}</p>

      {msg && (
        <div className={msg.type === 'ok' ? 'alert alert-ok' : 'alert alert-err'}>
          {msg.text}
        </div>
      )}

      <div className="stat-grid" style={{ marginTop: '16px' }}>
        <div className="stat-card">
          <div className="stat-label">Total Fees</div>
          <div className="stat-value">{rupees(student.fees.total)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Paid</div>
          <div className="stat-value">{rupees(student.fees.paid)}</div>
          <div className="stat-note">{student.fees.percent}% completed</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Due</div>
          <div className="stat-value">{rupees(student.fees.due)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Fees Status</div>
          <div className="stat-value">
            <span className={student.fees.badge}>{student.fees.status}</span>
          </div>
        </div>
      </div>

      <h2 className="section-title">Student details</h2>
      <form className="form-card" onSubmit={saveStudent}>
        <div className="form-grid">
          <div className="form-group">
            <label className="form-label">Full name</label>
            <input
              className="form-input"
              value={form.full_name}
              onChange={(e) => setField('full_name', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Email (login)</label>
            <input className="form-input" value={student.email || ''} disabled />
          </div>

          <div className="form-group">
            <label className="form-label">Phone</label>
            <input
              className="form-input"
              value={form.phone}
              onChange={(e) => setField('phone', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Status</label>
            <select
              className="form-input"
              value={form.status}
              onChange={(e) => setField('status', e.target.value)}
            >
              <option value="active">Active</option>
              <option value="blocked">Blocked</option>
              <option value="expired">Expired</option>
            </select>
            <div className="form-hint">
              If the access date has passed, the student is treated as Expired
              even when the status is Active.
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Access till</label>
            <input
              className="form-input"
              type="date"
              value={form.access_till}
              onChange={(e) => setField('access_till', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Total fees (₹)</label>
            <input
              className="form-input"
              type="number"
              min="0"
              value={form.total_fee}
              onChange={(e) => setField('total_fee', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Next due date</label>
            <input
              className="form-input"
              type="date"
              value={form.next_due_date}
              onChange={(e) => setField('next_due_date', e.target.value)}
            />
          </div>
        </div>

        <h2 style={{ margin: '18px 0 8px', fontSize: '1.05rem' }}>Courses</h2>
        <p className="form-hint" style={{ marginBottom: '10px' }}>
          Only the ticked courses show in the student&apos;s app. All three
          levels open inside each course.
        </p>
        <EnrollmentPicker value={picked} onChange={setPicked} />

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Saving...' : 'Save changes'}
          </button>
          <button
            className={isBlocked ? 'btn btn-outline' : 'btn btn-danger'}
            type="button"
            onClick={toggleBlock}
            disabled={busy}
          >
            {isBlocked ? 'Unblock student' : 'Block student'}
          </button>
        </div>
      </form>

      <ResetPasswordCard student={student} />
            <DevicesCard student={student} />

      <h2 className="section-title">Add payment</h2>
      <form className="form-card" onSubmit={addPayment}>
        <div className="form-grid">
          <div className="form-group">
            <label className="form-label">Amount (₹)</label>
            <input
              className="form-input"
              type="number"
              min="1"
              placeholder="e.g. 2000"
              value={pay.amount}
              onChange={(e) => setPayField('amount', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Paid via</label>
            <select
              className="form-input"
              value={pay.mode}
              onChange={(e) => setPayField('mode', e.target.value)}
            >
              {modes.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Date</label>
            <input
              className="form-input"
              type="date"
              value={pay.paid_on}
              onChange={(e) => setPayField('paid_on', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Note (optional)</label>
            <input
              className="form-input"
              placeholder="e.g. 2nd installment"
              value={pay.note}
              onChange={(e) => setPayField('note', e.target.value)}
            />
          </div>
        </div>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            Add payment
          </button>
        </div>
      </form>

      <h2 className="section-title">Payment history</h2>
      {student.payments.length === 0 ? (
        <div className="empty-box">No payments have been made yet.</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Amount</th>
                <th>Paid via</th>
                <th>Note</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {student.payments.map((p) => (
                <tr key={p.id}>
                  <td>{formatDate(p.paid_on)}</td>
                  <td>{rupees(p.amount)}</td>
                  <td>
                    <span className="badge badge-grey">{p.mode}</span>
                  </td>
                  <td>{p.note || '-'}</td>
                  <td>
                    <button
                      className="btn btn-outline btn-small"
                      onClick={() => deletePayment(p)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function StudentDetail() {
  const { id } = useParams()
  const { students, loading, error, reload } = useAdminData()

  if (loading) return <p className="page-sub">Loading...</p>
  if (error) return <div className="empty-box">Could not load data: {error}</div>

  const student = students.find((s) => s.id === id)

  if (!student) {
    return (
      <>
        <h1 className="page-title">Student not found</h1>
        <p className="page-sub">
          <Link to="/admin/students">Back to the Students list</Link>
        </p>
      </>
    )
  }

  return <StudentEditor key={student.id} student={student} reload={reload} />
}

export default StudentDetail