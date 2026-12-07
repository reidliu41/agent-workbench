// Image attachments can be encoded ahead of the actual question in CLI text.
// Keep their transport paths out of previews and normalize both saved messages
// and rendered terminal blocks in the same way.
export function cleanQuestionText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim()
    .replace(/^(?:<image\b(?=[^>]*\bpath=)[^>]*>\s*(?:<\/image>\s*)?)+/iu, "")
    .replace(/^(?:\[Image\s*#\d+\]\s*)+/iu, "")
    .trim();
}
