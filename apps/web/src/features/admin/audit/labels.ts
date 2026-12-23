/**
 * Plain words for the action codes in the audit log. A code that is not
 * listed here (a new one, or one from a newer API) is shown as it is, so
 * nothing is ever hidden.
 */
export const ACTION_LABELS: Record<string, string> = {
  "auth.sign_in": "Signed in",
  "auth.password_changed": "Changed their password",
  "profile.updated": "Updated their profile",

  "student.created": "Added a student",
  "student.enrolled": "Enrolled a free account",
  "student.updated": "Edited a student",
  "student.blocked": "Blocked a student",
  "student.unblocked": "Unblocked a student",
  "student.password_reset": "Reset a student's password",
  "student.devices_reset": "Reset a student's devices",
  "student.device_removed": "Removed a student's device",

  "team.member_created": "Added a team member",
  "team.role_granted": "Gave a team role",
  "team.role_revoked": "Removed a team role",

  "payment.recorded": "Recorded a payment",
  "payment.voided": "Cancelled a payment",
  "payments.exported": "Downloaded the payments list",
  "fees.exported": "Downloaded the fees list",

  "submission.review_started": "Started a review",
  "submission.reviewed": "Sent review feedback",
  "submission.deleted": "Deleted a submission",

  "course.created": "Created a course",
  "course.updated": "Edited a course",
  "course.deleted": "Deleted a course",
  "course.reordered": "Reordered courses",
  "module.created": "Created a module",
  "module.updated": "Edited a module",
  "module.deleted": "Deleted a module",
  "module.reordered": "Reordered modules",
  "lesson.created": "Created a lesson",
  "lesson.updated": "Edited a lesson",
  "lesson.deleted": "Deleted a lesson",
  "lesson.reordered": "Reordered lessons",
  "asset.created": "Added a lesson file or link",
  "asset.updated": "Edited a lesson file or link",
  "asset.deleted": "Deleted a lesson file or link",
  "asset.reordered": "Reordered lesson files",
  "asset.attach_failed": "A lesson file could not be attached",
  "upload.started": "Started an upload",
  "upload.completed": "Finished an upload",
  "upload.rejected": "An upload was refused",
  "upload.discarded": "Discarded an upload",
  "uploads.cleanup": "Cleaned up unfinished uploads",

  "quiz.created": "Created a quiz",
  "quiz.updated": "Edited a quiz",
  "quiz.deleted": "Deleted a quiz",
  "quiz.published": "Published a quiz",
  "quiz.unpublished": "Unpublished a quiz",
  "quiz.question_added": "Added a quiz question",
  "quiz.question_updated": "Edited a quiz question",
  "quiz.question_deleted": "Deleted a quiz question",
  "quiz.questions_pasted": "Pasted quiz questions",
  "quiz.questions_reordered": "Reordered quiz questions",
  "quiz.rescored": "Re-scored a quiz",
  "quiz.attempt_reset": "Reset a quiz attempt",
  "quiz.previews_cleared": "Cleared quiz previews",
  "quiz.results_exported": "Downloaded quiz results",

  "library.created": "Added a library item",
  "library.updated": "Edited a library item",
  "library.deleted": "Deleted a library item",
  "library.reordered": "Reordered the library",

  "feature.updated": "Changed who can use a feature",
  "setting.updated": "Changed a setting",
};

/** The words for an action, or the code itself when it is not a known one. */
export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

const NAME_KEYS = ["title", "name", "full_name", "label", "filename", "feature", "key"] as const;

/**
 * The name of the thing an entry is about, when the entry itself carries one.
 * The log stores ids; a name is only shown when the API put it in the details.
 */
export function entityName(details: Record<string, unknown> | null | undefined): string | null {
  for (const key of NAME_KEYS) {
    const value = details?.[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 120);
  }
  return null;
}
