import { expect, test } from '@playwright/test'
import { createZip } from '../scripts/zip.js'
import { ZipReader } from '../src/zip.ts'

test('reads stored and deflated entries', async () => {
  const text = '縦書き'.repeat(1000)
  const zip = await ZipReader.open(new Blob([createZip([['mimetype', 'application/epub+zip', true], ['日本語/本文.txt', text]])]))
  expect(await (await zip.read('mimetype')).text()).toBe('application/epub+zip')
  expect(await (await zip.read('日本語/本文.txt', 'text/plain')).text()).toBe(text)
  expect(zip.size('日本語/本文.txt')).toBe(new TextEncoder().encode(text).length)
  expect(zip.has('missing')).toBe(false)
  await expect(zip.read('missing')).rejects.toThrow('Not found')
})

test('finds an entry whose name is written in another way than the reference to it', async () => {
  // Decomposed characters (from macOS), and "\" between folders (from old tools for Windows).
  const zip = await ZipReader.open(new Blob([createZip([['か\u3099.txt', 'decomposed'], ['a\\b.txt', 'backslash'], ['x/y.txt', 'exact'], ['x\\y.txt', 'other']])]))
  for (const [name, text] of [['\u304c.txt', 'decomposed'], ['a/b.txt', 'backslash'], ['x/y.txt', 'exact']]) {
    expect(zip.has(name)).toBe(true)
    expect(zip.size(name)).toBe(text.length)
    expect(await (await zip.read(name)).text()).toBe(text)
  }
})

test('rejects non-ZIP data', async () => {
  await expect(ZipReader.open(new Blob(['not a zip']))).rejects.toThrow('Not a ZIP file')
})

test('stops inflating an entry that turns out larger than the archive declares', async () => {
  const zip = createZip([['bomb.txt', 'a'.repeat(1_000_000)]])
  // The uncompressed size in the central directory (at offset 24 of the entry header), set far too small.
  zip.writeUInt32LE(100, zip.lastIndexOf(Buffer.from('PK\x01\x02', 'latin1')) + 24)
  const reader = await ZipReader.open(new Blob([zip]))
  await expect(reader.read('bomb.txt')).rejects.toThrow('larger than declared')
})
