// Validate raster dimensions before handing compressed bytes to the WebView.
// Read container headers only. The file previewer already caps input at 10 MiB.
export function fitsImagePreview(bytes: Buffer, ext: string): boolean {
  const fits = (width: number, height: number) =>
    width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 16_000_000
  if (bytes.length < 12) return false
  switch (ext) {
    case 'png':
      return bytes.length >= 24 && bytes.toString('ascii', 1, 4) === 'PNG' &&
        fits(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
    case 'gif':
      return bytes.toString('ascii', 0, 3) === 'GIF' && fits(bytes.readUInt16LE(6), bytes.readUInt16LE(8))
    case 'bmp': {
      if (bytes.length < 26 || bytes.toString('ascii', 0, 2) !== 'BM') return false
      return bytes.readUInt32LE(14) === 12
        ? fits(bytes.readUInt16LE(18), bytes.readUInt16LE(20))
        : fits(bytes.readInt32LE(18), Math.abs(bytes.readInt32LE(22)))
    }
    case 'jpg':
    case 'jpeg': {
      if (bytes.readUInt16BE(0) !== 0xffd8) return false
      let pos = 2
      while (pos + 8 < bytes.length && bytes[pos] === 0xff) {
        while (bytes[pos] === 0xff) pos++
        const marker = bytes[pos++]
        if (pos + 7 > bytes.length || marker === 0xda || marker === 0xd9) break
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return fits(bytes.readUInt16BE(pos + 5), bytes.readUInt16BE(pos + 3))
        }
        const length = bytes.readUInt16BE(pos)
        if (length < 2) break
        pos += length
      }
      return false
    }
    case 'webp': {
      if (bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return false
      const type = bytes.toString('ascii', 12, 16)
      if (type === 'VP8X') return fits(1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3))
      if (type === 'VP8L') {
        const packed = bytes.readUInt32LE(21)
        return fits(1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff))
      }
      return type === 'VP8 ' && fits(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff)
    }
    case 'ico':
      return bytes.readUInt32LE(0) === 0x10000 && bytes.length <= 1024 * 1024
    case 'svg':
      return bytes.length <= 256 * 1024 && /<svg[\s>]/i.test(bytes.toString('utf8', 0, 4096))
    default:
      return false
  }
}
