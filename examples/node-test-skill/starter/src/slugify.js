/**
 * Turns a title into a URL slug: lowercase ASCII letters and digits separated by single hyphens.
 * Accented letters lose their accents, and other characters become separators.
 */
export function slugify(title, { maxLength = 80 } = {}) {
  if (typeof title !== "string") throw new TypeError("title must be a string");
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, maxLength).replace(/-+$/, "");
}
