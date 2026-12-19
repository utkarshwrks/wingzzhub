export const allLevels = ['Basic', 'Intermediate', 'Advanced']

export function sortLevels(list) {
  return allLevels.filter((level) => (list ?? []).includes(level))
}

export const keysToEnrollments = (courseIds) =>
  courseIds.map((course) => ({ course }))