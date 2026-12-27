import type { Metadata } from "next";
import Link from "next/link";

import { publicEnv } from "@/env";
import { AuthFrame } from "@/features/auth/auth-frame";
import { SignupForm } from "@/features/auth/signup-form";
import { REFERRAL_CODE_SHAPE } from "@/lib/referral";

export const metadata: Metadata = { title: "Create account" };

const MESSAGES: Record<string, string> = {
  referral:
    "That referral code is not valid. Check it, or clear the box to sign up without a code.",
};

export default async function SignupPage({
  searchParams,
}: {
  // `ref` comes from a sign-up link the academy shares: /signup?ref=CODE.
  searchParams: Promise<{ ref?: string; error?: string }>;
}) {
  const params = await searchParams;
  const ref = typeof params.ref === "string" ? params.ref.trim() : "";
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
      <SignupForm
        googleEnabled={publicEnv.NEXT_PUBLIC_GOOGLE_AUTH_ENABLED}
        referralCode={REFERRAL_CODE_SHAPE.test(ref) ? ref : ""}
        message={typeof params.error === "string" ? MESSAGES[params.error] : undefined}
      />
    </AuthFrame>
  );
}
