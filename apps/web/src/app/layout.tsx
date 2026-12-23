import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { ToastProvider } from "@/components/ui/toast";

import "./globals.css";

export const metadata: Metadata = {
  title: { default: "WINGZHub", template: "%s · WINGZHub" },
  description: "The learning platform of WINGZ Academy.",
  icons: { icon: "/favicon.png", apple: "/apple-icon.png" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#18181b" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The theme choice lives in a cookie so the first paint is already right.
  const saved = (await cookies()).get("wz_theme")?.value;
  const theme = saved === "dark" || saved === "light" ? saved : undefined;

  return (
    <html lang="en-IN" data-theme={theme} suppressHydrationWarning>
      <body>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
