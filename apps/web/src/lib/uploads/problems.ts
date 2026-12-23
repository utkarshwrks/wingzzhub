/**
 * What to say when the server looked inside an uploaded file and found that
 * it is not what its name or type claims (error code `file_type_mismatch`),
 * for example a text file renamed to ".pdf". One wording for every uploader.
 */
export type UploadedKind = "resume" | "video" | "audio" | "pdf" | "file";

const NOT_REAL: Record<UploadedKind, string> = {
  resume: "This file is not a real PDF or DOCX. Choose a PDF or DOCX file.",
  video: "This file is not a real video. Choose an MP4 or WebM file.",
  audio: "This file is not a real audio file. Choose an MP3, M4A, AAC, WAV or OGG file.",
  pdf: "This file is not a real PDF. Choose a PDF file.",
  file: "This file is not what its name says it is. Choose a Word, PowerPoint, Excel, plain text, JPG or PNG file.",
};

export function notRealFileMessage(kind: UploadedKind): string {
  return NOT_REAL[kind];
}
