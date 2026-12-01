import type { ReactNode } from "react";

// Shared by the Chat page and the Branch page (FRG-122). Moved here from Chat.tsx without changes.
// The look of the parts (paragraphs, lists, code) comes from the "chat-bubble" class in styles.css.

// ---- Simple markdown: paragraphs, lists, bold, code ----
// Built as React elements (not HTML), so nothing in a reply can run as code on the page.

// **bold** and `code` inside a line.
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={index}>{part.slice(1, -1)}</code>;
    return part;
  });
}

const BULLET = /^\s*[-*] (.*)$/;
const NUMBERED = /^\s*\d+[.)] (.*)$/;
const HEADING = /^#{1,6} (.*)$/;

export default function Markdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim().startsWith("```")) {
      // A code block, until the closing ``` (or the end while it is still streaming).
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) code.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={blocks.length}>
          <code>{code.join("\n")}</code>
        </pre>,
      );
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const numbered = NUMBERED.test(line);
      const pattern = numbered ? NUMBERED : BULLET;
      const items: ReactNode[] = [];
      while (i < lines.length && pattern.test(lines[i])) {
        items.push(<li key={items.length}>{inline(lines[i].match(pattern)![1])}</li>);
        i++;
      }
      blocks.push(numbered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    } else if (HEADING.test(line)) {
      blocks.push(
        <p key={blocks.length}>
          <strong>{inline(line.match(HEADING)![1])}</strong>
        </p>,
      );
      i++;
    } else if (line.trim() === "") {
      i++;
    } else {
      // A paragraph: lines until a blank line or another kind of block.
      const paragraph: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !lines[i].trim().startsWith("```") &&
        !BULLET.test(lines[i]) &&
        !NUMBERED.test(lines[i]) &&
        !HEADING.test(lines[i])
      ) {
        paragraph.push(lines[i++]);
      }
      blocks.push(
        <p key={blocks.length}>
          {paragraph.map((part, index) => (
            <span key={index}>
              {index > 0 && <br />}
              {inline(part)}
            </span>
          ))}
        </p>,
      );
    }
  }
  return <>{blocks}</>;
}
