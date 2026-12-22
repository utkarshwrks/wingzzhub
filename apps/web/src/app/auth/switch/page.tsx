import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Button, buttonVariants } from "@/components/ui/button";
import { AuthFrame } from "@/features/auth/auth-frame";
import { continueWithEmailLinkAction } from "@/lib/auth/actions";
import { parseEmailLink } from "@/lib/auth/email-link";
import { maskEmail } from "@/lib/security";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Use this link?" };

/**
 * Shown when an emailed sign-in link is opened in a browser that is already
 * signed in. Nothing happens until the user presses the button, which posts a
 * form to a server action; another website cannot press it for them.
 */
export default async function SwitchAccountPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const params = new URLSearchParams();
  for (const name of ["token_hash", "type", "next"]) {
    const value = raw[name];
    if (typeof value === "string") params.set(name, value);
  }
  const link = parseEmailLink(params);
  if (!link) redirect("/login?error=link");

  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  // Nobody is signed in here: there is nothing to ask about.
  if (!data?.claims?.sub) redirect(`/auth/confirm?${params.toString()}`);
  const email = typeof data.claims.email === "string" ? data.claims.email : null;

  return (
    <AuthFrame title="Use this link?" subtitle="You are already signed in on this browser.">
      <div className="flex flex-col gap-4">
        <p>
          You are signed in as <strong className="break-all">{maskEmail(email)}</strong>.
        </p>
        <p className="text-muted">
          If you continue, you will be signed out and the account this link belongs to will be used
          instead. Only continue if you asked for this link yourself.
        </p>
        <form action={continueWithEmailLinkAction} className="flex flex-col gap-3">
          <input type="hidden" name="token_hash" value={link.tokenHash} />
          <input type="hidden" name="type" value={link.type} />
          <input type="hidden" name="next" value={link.next} />
          <Button type="submit" size="lg" block>
            Sign out and continue with this link
          </Button>
          <Link
            href="/"
            className={buttonVariants({ variant: "secondary", size: "lg", block: true })}
          >
            Cancel and stay signed in
          </Link>
        </form>
      </div>
    </AuthFrame>
  );
}
