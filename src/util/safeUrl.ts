/** Only absolute HTTP/HTTPS URLs may appear in rendered links. */
export function isAllowedUrl(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href); // no base URL: relative/fragment/protocol-relative URLs throw
  } catch {
    return false;
  }
  return url.protocol === "http:" || url.protocol === "https:";
}
