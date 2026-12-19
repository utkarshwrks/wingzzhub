import { courses } from '../data/pages.js'

// value is an object like { 'spoken-english': '5000', 'communication': '3000' }
function EnrollmentPicker({ value, onChange }) {
  const toggle = (id) => {
    const next = { ...value }
    if (id in next) delete next[id]
    else next[id] = ''
    onChange(next)
  }

  const setFee = (id, fee) => onChange({ ...value, [id]: fee })

  return (
    <div className="course-picker">
      {courses.map((course) => {
        const checked = course.id in value
        return (
          <div
            key={course.id}
            className={checked ? 'course-box selected' : 'course-box'}
          >
            <label className="course-box-head">
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggle(course.id)}
              />
              <span className="course-option-icon">{course.icon}</span>
              <span>
                <strong>{course.title}</strong>
                <span className="cell-sub">Basic · Intermediate · Advanced</span>
              </span>
            </label>

            {checked && (
              <div className="course-fee">
                <label className="form-label">Fee for this course (₹)</label>
                <input
                  className="form-input"
                  type="number"
                  min="0"
                  placeholder="e.g. 5000"
                  value={value[course.id]}
                  onChange={(e) => setFee(course.id, e.target.value)}
                />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export default EnrollmentPicker