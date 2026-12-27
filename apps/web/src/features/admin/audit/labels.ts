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
  "referral.applied": "Took a referral discount off a fee",
  "referral_code.created": "Created a referral code",
  "referral_code.updated": "Edited a referral code",
  "referral_code.deleted": "Deleted a referral code",
  "student.blocked": "Blocked a student",
  "student.unblocked": "Unblocked a student",
  "account.blocked": "Blocked an account",
  "account.unblocked": "Unblocked an account",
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

  "availability.added": "Added weekly counselling hours",
  "availability.updated": "Changed weekly counselling hours",
  "availability.deleted": "Removed weekly counselling hours",
  "availability_exception.added": "Added time off or extra hours",
  "availability_exception.updated": "Changed time off or extra hours",
  "availability_exception.deleted": "Removed time off or extra hours",
  "trainer_profile.updated": "Edited a trainer's counselling profile",
  "booking.cancelled_by_staff": "Cancelled a counselling session",
  "booking.outcome_set": "Marked a counselling session as completed or no-show",
  "bookings.exported": "Downloaded the bookings list",
  "outbox.send_requested": "Asked for waiting emails to be sent",

  "question_bank.question_created": "Added a question to the bank",
  "question_bank.question_updated": "Edited a question in the bank",
  "question_bank.questions_reviewed": "Reviewed questions",
  "question_bank.question_deleted": "Deleted a question from the bank",
  "question_bank.company_updated": "Edited a company guide",
  "question_bank.companies_reviewed": "Reviewed company guides",
  "question_bank.company_deleted": "Deleted a company guide",
  "question_bank.round_updated": "Edited a company round",
  "question_bank.rounds_reviewed": "Reviewed company rounds",
  "question_bank.round_deleted": "Deleted a company round",
  "question_bank.imported": "Imported questions and company guides",

  "feature.updated": "Changed who can use a feature",
  "setting.updated": "Changed a setting",
  "old_data.migrated": "Brought in data from the old app",

  "gd_topic.created": "Added a GD topic",
  "gd_topic.updated": "Edited a GD topic",
  "gd_topic.deleted": "Deleted a GD topic",
  "word.created": "Added a word",
  "word.pasted": "Added words from a pasted list",
  "word.updated": "Edited a word",
  "word.deleted": "Deleted a word",
  "practice_set.created": "Created a practice set",
  "practice_set.updated": "Edited a practice set",
  "practice_set.questions_saved": "Saved a practice set's questions",
  "practice_set.questions_pasted": "Added pasted questions to a practice set",
  "practice_set.published": "Published a practice set",
  "practice_set.unpublished": "Unpublished a practice set",
  "practice_set.deleted": "Deleted a practice set",
  "notice_board.saved": "Saved a week's notice board",
  "notice_board.published": "Published a week's notice board",
  "notice_board.unpublished": "Unpublished a week's notice board",
  "notice_board.deleted": "Deleted a week's notice board",
  "movie.created": "Added a film",
  "movie.updated": "Edited a film",
  "movie.reordered": "Changed the order of films",
  "movie.deleted": "Deleted a film",
  "job_opening.created": "Added an academy opening",
  "job_opening.updated": "Edited an academy opening",
  "job_opening.deleted": "Deleted an academy opening",
  "job_listing.hidden": "Hid a job listing from students",
  "job_listing.shown": "Showed a job listing to students again",
  "job_source.updated": "Switched a job source on or off",
  "job_sync.run_requested": "Ran a job sync by hand",
  "writing_prompt.created": "Added a writing prompt",
  "writing_prompt.updated": "Edited a writing prompt",
  "writing_prompt.deleted": "Deleted a writing prompt",
  "writing_prompt.picture_attached": "Attached a picture to a writing prompt",
  "writing_prompt.picture_removed": "Removed the picture from a writing prompt",
  "ai_index.run_requested": "Ran the search indexer",
  "ai_index.job_retried": "Retried a failed search index job",
  "mba_case_study.created": "Added a case study",
  "mba_case_study.updated": "Edited a case study",
  "mba_case_study.reordered": "Changed the order of case studies",
  "mba_case_study.deleted": "Deleted a case study",
  "mba_case_study.document_attached": "Attached a PDF to a case study",
  "mba_case_study.document_removed": "Removed the PDF from a case study",
  "mba_presentation_topic.created": "Added a presentation topic",
  "mba_presentation_topic.updated": "Edited a presentation topic",
  "mba_presentation_topic.reordered": "Changed the order of presentation topics",
  "mba_presentation_topic.deleted": "Deleted a presentation topic",
  "mba_presentation.created": "Added an effective presentation",
  "mba_presentation.updated": "Edited an effective presentation",
  "mba_presentation.reordered": "Changed the order of effective presentations",
  "mba_presentation.deleted": "Deleted an effective presentation",
  "mba_presentation.document_attached": "Attached a PDF to an effective presentation",
  "mba_presentation.document_removed": "Removed the PDF from an effective presentation",
};

/** Plain names for the kinds of thing an entry can be about. */
export const ENTITY_LABELS: Record<string, string> = {
  profile: "Person",
  payment: "Payment",
  submission: "Submission",
  course: "Course",
  module: "Module",
  lesson: "Lesson",
  lesson_asset: "Lesson file",
  quiz: "Quiz",
  library_item: "Library item",
  referral_code: "Referral code",
  gd_topic: "GD topic",
  word: "Word",
  practice_set: "Practice set",
  notice_board: "Notice board",
  movie: "Film",
  writing_prompt: "Writing prompt",
  job_opening: "Academy opening",
  job_listing: "Job listing",
  ai_index_job: "Search index job",
  mba_case_study: "Case study",
  mba_presentation_topic: "Presentation topic",
  mba_presentation: "Effective presentation",
  upload: "Upload",
  booking: "Counselling session",
  trainer_profile: "Trainer profile",
  trainer_availability: "Weekly hours",
  trainer_availability_exception: "Time off or extra hours",
  question: "Question",
  company: "Company",
  company_round: "Company round",
  feature: "Feature",
  setting: "Setting",
};

/** The name of a kind of thing; an unknown one is shown as words, never hidden. */
export function entityLabel(type: string): string {
  const known = ENTITY_LABELS[type];
  if (known) return known;
  const words = type.replace(/_/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : type;
}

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
