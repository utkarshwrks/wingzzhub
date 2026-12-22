import type { Metadata } from "next";
import Link from "next/link";

import { AuthFrame } from "@/features/auth/auth-frame";
import { ForgotForm } from "@/features/auth/forgot-form";

export const metadata: Metadata = { title: "Reset password" };

export default function ForgotPasswordPage() {
  return (
    <AuthFrame
      title="Reset your password"
      subtitle="Enter your email and we will send you a link."
      footer={
        <Link href="/login" className="text-accent font-semibold underline underline-offset-4">
          Back to sign in
        </Link>
      }
    >
      <ForgotForm />
    </AuthFrame>
  );
}
