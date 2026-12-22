"use client";

import { useEffect } from "react";

import { forgetUploads } from "@/lib/uploads/upload";

/**
 * Renders nothing. When the login page opens, whoever used this browser
 * before has left, so the notes of their unfinished uploads are removed and
 * the next account starts clean.
 */
export function ForgetUploads() {
  useEffect(() => {
    forgetUploads();
  }, []);
  return null;
}
