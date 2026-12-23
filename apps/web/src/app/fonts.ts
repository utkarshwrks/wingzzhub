import localFont from "next/font/local";

/**
 * The two type families, served from our own origin (the Content Security
 * Policy allows fonts from nowhere else). Both files are subsets: Latin with
 * the accents used in Indian names written in English, and the rupee sign.
 * Licences are beside the files (SIL Open Font License).
 *
 * `display: "swap"` shows the device's font at once and swaps when the file
 * arrives; the fallback is size-adjusted so the swap does not move the page.
 */

/** Everything you read or press. */
export const sans = localFont({
  src: "../assets/fonts/figtree.woff2",
  weight: "400 700",
  style: "normal",
  display: "swap",
  variable: "--font-figtree",
  fallback: ["ui-sans-serif", "system-ui", "Roboto", "Arial", "sans-serif"],
});

/** Page titles and large figures. */
export const display = localFont({
  src: "../assets/fonts/fraunces-display.woff2",
  weight: "400 700",
  style: "normal",
  display: "swap",
  variable: "--font-fraunces",
  adjustFontFallback: "Times New Roman",
  fallback: ["Georgia", "serif"],
});
