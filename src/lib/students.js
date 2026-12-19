import { feeSummary } from './fees.js'
import { courses } from '../data/pages.js'

const todayStr = () => new Date().toLocaleDateString('en-CA')

export function effectiveStatus(student) {
  if (student.status === 'blocked') return 'blocked'
  if (student.status === 'expired') return 'expired'
  if (student.access_till && student.access_till < todayStr()) return 'expired'
  return 'active'
}

export function daysLeft(dateString) {
  if (!dateString) return null
  const end = new Date(dateString + 'T00:00:00')
  const now = new Date(todayStr() + 'T00:00:00')
  return Math.round((end - now) / 86400000)
}

export function accessBadge(access) {
  if (access === 'blocked') return { label: 'Blocked', className: 'badge badge-red' }
  if (access === 'expired') return { label: 'Expired', className: 'badge badge-yellow' }
  return { label: 'Active', className: 'badge badge-green' }
}

// The course objects a student is enrolled in
export function enrolledCourses(enrollments) {
  return courses.filter((course) =>
    enrollments.some((e) => e.course === course.id)
  )
}

// "Spoken English, Verbal Ability"
export function enrollmentLabel(enrollments) {
  return enrolledCourses(enrollments)
    .map((course) => course.title)
    .join(', ')
}

export function feeLabel(total, paid) {
  const due = Math.max(total - paid, 0)
  if (total === 0) return { status: 'No fee set', badge: 'badge badge-grey' }
  if (due === 0) return { status: 'Cleared', badge: 'badge badge-green' }
  if (paid > 0) return { status: 'Partially Paid', badge: 'badge badge-yellow' }
  return { status: 'Not Paid', badge: 'badge badge-red' }
}

// Fee, paid and due of one student for one course.
// Old payments with no course are counted only when the student has a single course.
export function courseFeeStats(student, courseId) {
  const enrollment = student.enrollments.find((e) => e.course === courseId)
  if (!enrollment) return { total: 0, paid: 0, due: 0 }

  const single = student.enrollments.length === 1
  const total = Number(enrollment.fee || 0)
  const paid = student.payments
    .filter((p) => p.course === courseId || (!p.course && single))
    .reduce((sum, p) => sum + Number(p.amount), 0)

  return { total, paid, due: Math.max(total - paid, 0) }
}

// Payments of a multi-course student that are not linked to any course
export function unassignedPaid(student) {
  if (student.enrollments.length === 1) return 0
  return student.payments
    .filter((p) => !p.course)
    .reduce((sum, p) => sum + Number(p.amount), 0)
}

export function enrichStudents(students, payments, enrollments) {
  const paymentsBy = {}
  payments.forEach((p) => {
    if (!paymentsBy[p.student_id]) paymentsBy[p.student_id] = []
    paymentsBy[p.student_id].push(p)
  })

  const enrollmentsBy = {}
  enrollments.forEach((e) => {
    if (!enrollmentsBy[e.student_id]) enrollmentsBy[e.student_id] = []
    enrollmentsBy[e.student_id].push(e)
  })

  return students.map((s) => {
    const list = paymentsBy[s.id] ?? []
    return {
      ...s,
      payments: list,
      enrollments: enrollmentsBy[s.id] ?? [],
      fees: feeSummary(s, list),
      access: effectiveStatus(s),
      daysLeft: daysLeft(s.access_till),
    }
  })
}