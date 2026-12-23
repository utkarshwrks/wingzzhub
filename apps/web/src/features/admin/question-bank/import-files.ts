import type { Schemas } from "../queries";

/** The API takes at most 1 MB in one request, and at most 50 files. */
export const MAX_IMPORT_BYTES = 1_000_000;
export const MAX_IMPORT_FILES = 50;
const MAX_FILE_NAME = 120;

/** The part of a chosen file this screen needs. A browser `File` fits. */
export interface FileLike {
  name: string;
  size: number;
  text: () => Promise<string>;
}

export interface ReadFile {
  name: string;
  size: number;
  /** The decoded file, or null when it cannot be imported. */
  content: Record<string, unknown> | null;
  /** Why this file cannot be imported, in plain words. */
  error: string | null;
}

export interface ReadFiles {
  files: ReadFile[];
  /** A reason none of the chosen files can be sent (too many, too large). */
  problem: string | null;
}

export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readOne(file: FileLike): Promise<ReadFile> {
  const base = { name: file.name, size: file.size, content: null };
  if (!/\.json$/i.test(file.name)) {
    return { ...base, error: "This is not a .json file." };
  }
  if (file.name.length > MAX_FILE_NAME) {
    return {
      ...base,
      error: `The file name is longer than ${MAX_FILE_NAME} characters. Rename the file.`,
    };
  }
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ...base, error: "This file could not be read." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (failure) {
    const detail = failure instanceof Error ? failure.message : "";
    return { ...base, error: `This file is not valid JSON${detail ? `: ${detail}` : "."}` };
  }
  if (!isObject(parsed)) {
    return { ...base, error: "The file must hold one JSON object, not a list or a single value." };
  }
  return { ...base, content: parsed, error: null };
}

/**
 * Reads the chosen files in the browser. Nothing is sent anywhere. Files that
 * are too large together are refused before any of them is read; a file that
 * is not JSON gets its own message and the others are still read.
 */
export async function readImportFiles(chosen: readonly FileLike[]): Promise<ReadFiles> {
  if (chosen.length === 0) return { files: [], problem: null };
  const listed = chosen.map((f) => ({ name: f.name, size: f.size, content: null, error: null }));
  if (chosen.length > MAX_IMPORT_FILES) {
    return {
      files: listed,
      problem: `You chose ${chosen.length} files. An import takes at most ${MAX_IMPORT_FILES} files at a time.`,
    };
  }
  const total = chosen.reduce((sum, f) => sum + f.size, 0);
  if (total > MAX_IMPORT_BYTES) {
    return {
      files: listed,
      problem: `These files are ${formatSize(total)} in all. An import takes at most 1 MB at a time. Choose fewer files and import the rest afterwards.`,
    };
  }
  const names = new Set<string>();
  const files: ReadFile[] = [];
  for (const file of chosen) {
    const read = await readOne(file);
    if (read.error === null && names.has(read.name)) {
      files.push({ ...read, content: null, error: "Another chosen file has the same name." });
    } else {
      files.push(read);
    }
    names.add(read.name);
  }
  return { files, problem: null };
}

/** True when every chosen file was read and can be sent. */
export function readyToSend(read: ReadFiles): boolean {
  return (
    read.problem === null && read.files.length > 0 && read.files.every((f) => f.content !== null)
  );
}

export function importBody(read: ReadFiles, dryRun: boolean): Schemas["ImportRequest"] {
  return {
    dry_run: dryRun,
    files: read.files.flatMap((f) => (f.content ? [{ name: f.name, content: f.content }] : [])),
  };
}

/** The size of the request as it will be sent. */
export function bodyBytes(body: unknown): number {
  return new TextEncoder().encode(JSON.stringify(body)).length;
}
