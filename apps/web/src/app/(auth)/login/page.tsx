import type { Metadata } from "next";
import Link from "next/link";

import { publicEnv } from "@/env";
import { AuthFrame } from "@/features/auth/auth-frame";
import { ForgetUploads } from "@/features/auth/forget-uploads";
import { LoginForm } from "@/features/auth/login-form";
import { safeNextPath } from "@/lib/security";

export const metadata: Metadata = { title: "Sign in" };

const MESSAGES: Record<string, string> = {
  link: "That link has expired or was already used. Please try again.",
  google: "Google sign-in is not available right now. Use your email and password.",
  blocked: "Your access is on hold. Please contact WINGZ Academy.",
  devices: "This account is already used on 2 devices. Ask WINGZ Academy to reset your devices.",
  session: "You have been signed out. Please sign in again.",
  device:
    "Your account was opened on another device, so you were signed out here. Sign in to use this device.",
  failed: "We could not sign you in. Please try again.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string; notice?: string }>;
}) {
  const params = await searchParams;
  const next = safeNextPath(params.next, "");
  return (
    <AuthFrame
      title="Sign in"
      subtitle="Welcome back to WINGZHub."
      footer={
        <p>
          New here?{" "}
          <Link href="/signup" className="text-accent font-semibold underline underline-offset-4">
            Create a free account
          </Link>
        </p>
      }
    >
      <ForgetUploads />
      <LoginForm
        next={next || undefined}
        message={params.error ? MESSAGES[params.error] : undefined}
        notice={
          params.notice === "password_changed"
            ? "Password changed. Sign in with your new password."
            : undefined
        }
        googleEnabled={publicEnv.NEXT_PUBLIC_GOOGLE_AUTH_ENABLED}
      />
    </AuthFrame>
  );
}
