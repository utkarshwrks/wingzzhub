import type { Metadata } from "next";

import { landing } from "@/content/landing";
import { LandingPage } from "@/features/landing/landing-page";

const TITLE = "WINGZHub · Find your voice. Expand your possibilities.";
const DESCRIPTION =
  "WINGZ Academy's learning platform for college students: spoken English, communication, verbal ability, campus placement and IELTS preparation, with quizzes, trainer reviews and one-to-one counselling.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  openGraph: {
    type: "website",
    siteName: "WINGZHub",
    title: TITLE,
    description: DESCRIPTION,
    locale: "en_IN",
  },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
};

/**
 * The public landing page. Signed-out visitors are shown it at "/" (see
 * `src/lib/routing.ts`); it is never linked or visited under its own name.
 * It asks the API for nothing and knows nothing about any person.
 */
export default function WelcomePage() {
  // The year comes from the server so the page needs no script for it.
  const year = Number(
    new Intl.DateTimeFormat("en-IN", { year: "numeric", timeZone: "Asia/Kolkata" }).format(
      new Date(),
    ),
  );
  return <LandingPage content={landing} year={year} />;
}
