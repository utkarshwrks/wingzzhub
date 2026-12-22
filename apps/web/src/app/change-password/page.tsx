import type { Metadata } from "next";

import { AuthFrame } from "@/features/auth/auth-frame";
import { ChangePasswordForm } from "@/features/auth/change-password-form";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Change password" };

export default async function ChangePasswordPage() {
  const me = await requireMe({ allowPasswordChange: true });
  return (
    <AuthFrame
      title={me.must_change_password ? "Choose your own password" : "Change password"}
      subtitle={
        me.must_change_password
          ? "You signed in with a temporary password. Set a new one to continue."
          : undefined
      }
    >
      <ChangePasswordForm />
    </AuthFrame>
  );
}
