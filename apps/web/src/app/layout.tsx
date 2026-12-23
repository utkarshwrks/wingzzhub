import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { ToastProvider } from "@/components/ui/toast";

import { display, sans } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "WINGZHub", template: "%s · WINGZHub" },
  description:
    "WINGZ Academy's learning platform: spoken English, communication and placement preparation.",
  icons: { icon: "/favicon.png", apple: "/apple-icon.png" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbf6ee" },
    { media: "(prefers-color-scheme: dark)", color: "#131120" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The theme choice lives in a cookie so the first paint is already right.
  const saved = (await cookies()).get("wz_theme")?.value;
  const theme = saved === "dark" || saved === "light" ? saved : undefined;

  return (
    <html
      lang="en-IN"
      data-theme={theme}
      className={`${sans.variable} ${display.variable}`}
      suppressHydrationWarning
    >
      <body>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
