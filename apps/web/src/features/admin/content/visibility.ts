/**
 * What students can see. The server shows a lesson to an enrolled student
 * only when the lesson, its module and its course are all published, so a
 * published lesson inside a draft module (or course) stays hidden. These
 * helpers say that in words, so the admin is never told something is live
 * when it is not.
 */
export interface Visibility {
  visible: boolean;
  /** Short, for a badge. */
  label: string;
  /** One sentence that says why, and what to do. */
  reason: string;
}

export function courseVisibility(coursePublished: boolean): Visibility {
  return coursePublished
    ? {
        visible: true,
        label: "Published",
        reason: "Students can see this course. Enrolled students can open its published lessons.",
      }
    : {
        visible: false,
        label: "Draft",
        reason:
          "This course is a draft. Students cannot see it or anything inside it, even modules and lessons that are published.",
      };
}

export function moduleVisibility(state: { course: boolean; module: boolean }): Visibility {
  if (!state.module) {
    return {
      visible: false,
      label: "Draft",
      reason:
        "This module is a draft. Students cannot see it or its lessons, even lessons that are published.",
    };
  }
  if (!state.course) {
    return {
      visible: false,
      label: "Hidden: course is a draft",
      reason:
        "This module is published, but the course is a draft, so students cannot see it. Publish the course to show it.",
    };
  }
  return {
    visible: true,
    label: "Published",
    reason: "Enrolled students can see this module and its published lessons.",
  };
}

export function lessonVisibility(state: {
  course: boolean;
  module: boolean;
  lesson: boolean;
}): Visibility {
  if (!state.lesson) {
    return {
      visible: false,
      label: "Draft",
      reason: "This lesson is a draft. Students cannot see it until it is published.",
    };
  }
  if (!state.module && !state.course) {
    return {
      visible: false,
      label: "Hidden: module and course are drafts",
      reason:
        "This lesson is published, but its module and its course are drafts, so students cannot see it. Publish both to show it.",
    };
  }
  if (!state.module) {
    return {
      visible: false,
      label: "Hidden: module is a draft",
      reason:
        "This lesson is published, but its module is a draft, so students cannot see it. Publish the module to show it.",
    };
  }
  if (!state.course) {
    return {
      visible: false,
      label: "Hidden: course is a draft",
      reason:
        "This lesson is published, but the course is a draft, so students cannot see it. Publish the course to show it.",
    };
  }
  return {
    visible: true,
    label: "Visible to students",
    reason: "Students enrolled in this course can open this lesson.",
  };
}

/** How many lessons students can actually open in a course, out of all its lessons. */
export function visibleLessonCount(course: {
  is_published: boolean;
  modules: { is_published: boolean; lessons: { is_published: boolean }[] }[];
}): { visible: number; total: number } {
  let visible = 0;
  let total = 0;
  for (const courseModule of course.modules) {
    for (const lesson of courseModule.lessons) {
      total += 1;
      if (course.is_published && courseModule.is_published && lesson.is_published) visible += 1;
    }
  }
  return { visible, total };
}
