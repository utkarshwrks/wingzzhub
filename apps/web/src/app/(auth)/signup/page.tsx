import type { Metadata } from "next";
import Link from "next/link";

import { publicEnv } from "@/env";
import { AuthFrame } from "@/features/auth/auth-frame";
import { SignupForm } from "@/features/auth/signup-form";

export const metadata: Metadata = { title: "Create account" };

export default function SignupPage() {
  return (
    <AuthFrame
      title="Create your account"
      subtitle="Free to join. Courses open when WINGZ Academy enrols you."
      footer={
        <p>
          Already have an account?{" "}
          <Link href="/login" className="text-accent font-semibold underline underline-offset-4">
            Sign in
          </Link>
        </p>
      }
    >
      <SignupForm googleEnabled={publicEnv.NEXT_PUBLIC_GOOGLE_AUTH_ENABLED} />
    </AuthFrame>
  );
}
