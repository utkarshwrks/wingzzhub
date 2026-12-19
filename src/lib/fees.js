export const rupees = (amount) =>
  '₹' + Number(amount || 0).toLocaleString('en-IN')

export function formatDate(dateString) {
  if (!dateString) return '-'
  return new Date(dateString + 'T00:00:00').toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

export function feeSummary(student, payments) {
  const total = Number(student?.total_fee || 0)
  const paid = payments.reduce((sum, p) => sum + Number(p.amount), 0)
  const due = Math.max(total - paid, 0)

  let status = 'Not Paid'
  let badge = 'badge badge-red'

  if (total === 0) {
    status = 'No fee set'
    badge = 'badge badge-grey'
  } else if (due === 0) {
    status = 'Cleared'
    badge = 'badge badge-green'
  } else if (paid > 0) {
    status = 'Partially Paid'
    badge = 'badge badge-yellow'
  }

  const percent = total > 0 ? Math.min(Math.round((paid / total) * 100), 100) : 0

  return { total, paid, due, status, badge, percent }
}