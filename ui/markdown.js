import { marked } from "marked";
import DOMPurify from "dompurify";
export function markdown(s) {
  return DOMPurify.sanitize(marked.parse(s, { gfm: true, async: false }), {
    ALLOWED_TAGS: [
      "p",
      "br",
      "pre",
      "code",
      "strong",
      "em",
      "del",
      "ul",
      "ol",
      "li",
      "blockquote",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "h1",
      "h2",
      "h3",
      "h4",
      "hr",
      "a",
    ],
    ALLOWED_ATTR: ["title"],
    ALLOW_DATA_ATTR: false,
  });
}
