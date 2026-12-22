import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];

export type CourseCard = Schemas["AdminCourseCard"];
export type CourseTree = Schemas["AdminCourseTree"];
export type ModuleNode = Schemas["AdminModuleNode"];
export type Lesson = Schemas["AdminLesson"];
export type LessonDetail = Schemas["AdminLessonDetail"];
export type Asset = Schemas["AdminAsset"];
export type Level = Lesson["level"];
export type AssetKind = Asset["kind"];
export type FileKind = Exclude<AssetKind, "link">;

export const LEVELS: { value: Level; label: string }[] = [
  { value: "basic", label: "Basic" },
  { value: "intermediate", label: "Intermediate" },
  { value: "advanced", label: "Advanced" },
];

export function levelLabel(level: Level | null | undefined): string {
  return LEVELS.find((l) => l.value === level)?.label ?? "All levels";
}

/** Cache keys of the content manager. */
export const contentKeys = {
  courses: ["admin", "courses"] as const,
  course: (courseId: string) => ["admin", "course", courseId] as const,
  lesson: (lessonId: string) => ["admin", "lesson", lessonId] as const,
};

/** A module's lessons of one level, in their saved order. */
export function lessonsOfLevel(module: ModuleNode, level: Level): Lesson[] {
  return module.lessons.filter((lesson) => lesson.level === level);
}
