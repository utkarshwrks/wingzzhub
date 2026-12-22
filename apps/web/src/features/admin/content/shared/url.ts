/** The same rule the API applies to links: plain https, a real host, no spaces, no sign-in part. */
export function isHttpsUrl(value: string): boolean {
  if (value.length < 12 || value.length > 2000 || /[\s<>"']/.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname.includes(".") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

/** The address if it is safe to put in a link, otherwise null (the text is shown without a link). */
export function safeExternalHref(value: string | null | undefined): string | null {
  return value && isHttpsUrl(value) ? value : null;
}

/** "youtube.com" from a link, for compact display. */
export function hostOf(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}
