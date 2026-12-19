import { useAuth } from '../context/AuthContext.jsx'
import { courses } from '../data/pages.js'
import { allLevels } from '../lib/levels.js'

export function useAccess() {
  const { enrollments, isAdmin } = useAuth()

  const hasCourse = (courseId) =>
    isAdmin || enrollments.some((e) => e.course === courseId)

  // Inside an enrolled course the student gets all three levels
  const levelsFor = (courseId) => (hasCourse(courseId) ? allLevels : [])

  const myCourses = courses.filter((course) => hasCourse(course.id))

  return { levelsFor, myCourses }
}