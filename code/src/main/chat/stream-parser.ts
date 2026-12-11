import { StringDecoder } from 'string_decoder'

/**
 * Line-buffered NDJSON parser. Call `feed()` with each stdout chunk; it
 * returns an array of fully-received JSON objects (one per complete line).
 *
 * Handles:
 *   - multi-byte UTF-8 characters split across chunks (uses StringDecoder)
 *   - half-lines buffered until newline
 *   - blank lines skipped
 *   - malformed lines skipped (no throw — caller gets nothing returned for them)
 */
export class StreamJsonParser {
  private parts: string[] = []
  private bytes = 0
  private decoder = new StringDecoder('utf8')

  constructor(private readonly maxLineBytes = 4 * 1024 * 1024) {}

  feed(chunk: Buffer | string): unknown[] {
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    const out: unknown[] = []
    let start = 0
    while (start < text.length) {
      const end = text.indexOf('\n', start)
      const part = text.slice(start, end < 0 ? undefined : end)
      this.bytes += Buffer.byteLength(part)
      if (this.bytes > this.maxLineBytes) {
        this.parts = []
        throw new RangeError('output_too_large')
      }
      if (part) this.parts.push(part)
      if (end < 0) break
      try { out.push(JSON.parse(this.parts.join(''))) } catch { /* skip malformed lines */ }
      this.bytes = 0
      this.parts = []
      start = end + 1
    }
    return out
  }

  end(): unknown[] {
    return this.feed(this.decoder.end() + '\n')
  }
}
