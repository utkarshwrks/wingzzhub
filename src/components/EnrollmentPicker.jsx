import { courses } from '../data/pages.js'

function EnrollmentPicker({ value, onChange }) {
  const toggle = (id) => {
    onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id])
  }

  return (
    <div className="course-picker">
      {courses.map((course) => {
        const checked = value.includes(course.id)
        return (
          <label
            key={course.id}
            className={checked ? 'course-option selected' : 'course-option'}
          >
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
        )
      })}
    </div>
  )
}

export default EnrollmentPicker