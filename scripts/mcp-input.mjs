export const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
export const SIZE_ERROR = 'MCP request exceeds 4 MiB of UTF-8 JSON. Import large media in the editor and reference its asset ID.';

// Once a line exceeds the limit, discard its arguments. Retain at most 8 KiB
// of the outer envelope so an id after params can still receive the error.
// Only use this for error correlation, never to execute a request.
function oversizedEnvelope() {
  const header = Buffer.alloc(8192);
  let depth = 0, quoted = false, escaped = false, length = 0;
  return {
    push(chunk) {
      for (const byte of chunk) {
        if (length === header.length) return;
        if (!quoted && byte <= 32) continue;
        if (quoted) {
          if (escaped) escaped = false;
          else if (byte === 92) escaped = true; // backslash
          else if (byte === 34) quoted = false;
        } else if (byte === 34) quoted = true;
        else if (byte === 123 || byte === 91) { // { or [
          if (depth++ === 1) header[length++] = byte;
          if (depth > 1) continue;
        } else if (byte === 125 || byte === 93) depth--; // } or ]
        if (depth <= 1) header[length++] = byte;
      }
    },
    id() {
      try {
        const id = JSON.parse(header.toString('utf8', 0, length))?.id;
        if (typeof id === 'string' || Number.isFinite(id)) return id;
      } catch { /* No usable JSON-RPC envelope. */ }
      return null;
    },
  };
}

// Split bytes before decoding so chunk boundaries, including those inside a
// UTF-8 character, cannot change the limit or swallow a following request.
export function readRequests(input, onLine, onOversized) {
  const buffer = Buffer.allocUnsafe(MAX_REQUEST_BYTES + 1);
  let bytes = 0, oversized;
  function append(part) {
    if (!part.length) return;
    if (oversized) return oversized.push(part);
    const total = bytes + part.length;
    if (total > MAX_REQUEST_BYTES && !(total === buffer.length && part.at(-1) === 13)) {
      oversized = oversizedEnvelope();
      oversized.push(buffer.subarray(0, bytes));
      oversized.push(part);
      return;
    }
    part.copy(buffer, bytes);
    bytes = total;
  }
  function finish() {
    if (oversized) onOversized(oversized.id());
    else if (bytes) {
      const line = buffer.toString('utf8', 0, bytes);
      if (line.trim()) onLine(line);
    }
    bytes = 0; oversized = undefined;
  }
  input.on('data', chunk => {
    let start = 0, end;
    while ((end = chunk.indexOf(10, start)) >= 0) {
      append(chunk.subarray(start, end));
      finish();
      start = end + 1;
    }
    append(chunk.subarray(start));
  });
  input.on('end', finish);
}
