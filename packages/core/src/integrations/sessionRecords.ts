import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

// Project imports only need one record at a time. Limit the read to the size at
// open so a busy CLI cannot extend a scan indefinitely.
export async function visitSessionRecords(path: string, visit: (record: unknown) => void): Promise<void> {
  function parse(line: string) {
    if (!line.trim()) return;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return; // Incomplete or malformed record in a live session.
    }
    visit(record);
  }

  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const bytes = Buffer.allocUnsafe(Math.min(size, 256 * 1024));
    let tail = "";
    let decoder: StringDecoder | undefined;
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(bytes, 0, Math.min(bytes.length, size - offset), offset);
      if (!bytesRead) break;
      offset += bytesRead;
      if (offset < size) decoder ??= new StringDecoder("utf8");
      const text = decoder ? decoder.write(bytes.subarray(0, bytesRead)) : bytes.toString("utf8", 0, bytesRead);
      let start = 0;
      for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", start)) {
        parse(tail + text.slice(start, end));
        tail = "";
        start = end + 1;
      }
      tail += text.slice(start);
    }
    if (decoder) tail += decoder.end();
    if (tail) parse(tail);
  } finally {
    await file.close();
  }
}
