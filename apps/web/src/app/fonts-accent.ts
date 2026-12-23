import localFont from "next/font/local";

/**
 * The italic of the display face, for one phrase of emphasis on the public
 * pages (landing, sign-in). Kept in its own module so that signed-in pages
 * never download it.
 */
export const displayItalic = localFont({
  src: "../assets/fonts/fraunces-display-italic.woff2",
  weight: "500",
  style: "italic",
  display: "swap",
  variable: "--font-fraunces-italic",
  preload: false,
  adjustFontFallback: "Times New Roman",
  fallback: ["Georgia", "serif"],
});
