// How the files of a book are read: documents made to read back as others, and mistakes that are common in real books.
import { expect, test, type Page } from '@playwright/test'
import { content, makeBook, xhtml } from './helpers.ts'

const XHTML = 'xmlns="http://www.w3.org/1999/xhtml"'
const PAGE = '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>'
const SPINE = '<itemref idref="a"/>'
const text = '<h1>Page</h1><p>text</p>'
const hack = '<script>top.document.body.dataset.hacked = "1"</script>'

/** Opens a book, and gives what the library has read of it. */
const open = (page: Page, bytes: number[]) =>
  page.evaluate(async (bytes) => {
    const { EpubViewer, openBook } = await import('/dist/src/index.js' as string)
    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; inset: 0'
    document.body.append(container)
    const book = await openBook(new Uint8Array(bytes))
    const viewer = new EpubViewer(container)
    await viewer.open(book)
    return { metadata: book.metadata, toc: book.toc, sections: book.sections.map((section: { href: string }) => section.href) }
  }, bytes)
const shownText = (page: Page) => content(page).evaluate(() => document.body?.textContent?.trim())

test.beforeEach(async ({ page }) => {
  await page.goto('/app/')
})

// The system identifier of a DOCTYPE can hold a quote, and is written out as it is by Chromium and
// WebKit: what came after it was read as markup, up to another root element, without the CSP.
for (const [name, inserted] of [
  ['a script', `<head>${hack}</head><body><p>x</p>`],
  ['an event handler', `<head><title>t</title></head><body><img src="x:" onerror="top.document.body.dataset.hacked = 1"/>`],
]) {
  test(`does not run ${name} in a document whose DOCTYPE makes it read back as another`, async ({ page }) => {
    const source = `<!DOCTYPE html SYSTEM '"><?x '><html ${XHTML}><head><title>t</title></head><body><![CDATA[?><html ${XHTML}>${inserted}<?z ]]><?y ?></body></html>`
    await open(page, makeBook([['a.xhtml', source]], PAGE, SPINE)).catch(() => {})
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => document.body.dataset.hacked)).toBeUndefined()
  })
}

test('the named characters of the XHTML DOCTYPE are shown', async ({ page }) => {
  const source = `<?xml version="1.0"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><html ${XHTML}><head><title>t</title></head><body><p>a&nbsp;b&mdash;c</p></body></html>`
  await open(page, makeBook([['a.xhtml', source]], PAGE, SPINE))
  expect(await shownText(page)).toBe('a\u00a0b\u2014c')
})

// The check that a document begins with the CSP must not take these for documents without it.
for (const [name, source] of [
  ['a <head> with attributes', `<html lang="ja"><head profile="p" id="h"><title>t</title></head><body>${text}</body></html>`],
  ['a comment before <head>', `<html><!-- made by a tool --><head><title>t</title></head><body>${text}</body></html>`],
]) {
  for (const type of ['text/html', 'application/xhtml+xml']) {
    test(`shows a document with ${name} (${type})`, async ({ page }) => {
      const file = type === 'text/html' ? source : source.replace('<html', `<html ${XHTML}`)
      await open(page, makeBook([['a.xhtml', file]], `<item id="a" href="a.xhtml" media-type="${type}"/>`, SPINE))
      expect(await shownText(page)).toContain('text')
    })
  }
}

for (const prefix of ['h', '本']) {
  test(`shows XHTML whose elements are written with a prefix (${prefix})`, async ({ page }) => {
    const source = '<h:html xmlns:h="http://www.w3.org/1999/xhtml"><h:head><h:title>t</h:title></h:head><h:body><h:p>text</h:p></h:body></h:html>'
    await open(page, makeBook([['a.xhtml', source.replaceAll('h:', `${prefix}:`).replace('xmlns:h=', `xmlns:${prefix}=`)]], PAGE, SPINE))
    expect(await shownText(page)).toBe('text')
  })
}

const ncx = (label: string) =>
  `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint><navLabel><text>${label}</text></navLabel><content src="a.xhtml"/></navPoint></navMap></ncx>`
const NCX_ITEM = '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'

test('reads the table of contents and the metadata where an "&" is not escaped', async ({ page }) => {
  // Read as HTML instead, the names of the elements are not the same, and all was lost.
  const book = await open(page, makeBook([['a.xhtml', xhtml(text)], ['toc.ncx', ncx('Q & A &amp; more')]], PAGE + NCX_ITEM, SPINE, 'rtl', 'a & b'))
  expect(book.toc).toEqual([{ label: 'Q & A & more', href: 'a.xhtml', children: [] }])
  expect(book.metadata).toMatchObject({ title: 'Test', identifier: 'a & b', direction: 'rtl' })
})

test('reads the named characters of HTML in the table of contents and the metadata', async ({ page }) => {
  // XML does not know them without a DOCTYPE.
  const nav = xhtml('<nav><ol><li><a href="caf&eacute;.xhtml">Caf&eacute; &amp; &unknown; & co</a></li></ol></nav>')
  const manifest = `<item id="a" href="caf&eacute;.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>`
  const book = await open(page, makeBook([['café.xhtml', xhtml(text)], ['nav.xhtml', nav]], manifest, SPINE, 'rtl', 'x&ndash;y'))
  expect(book.toc).toEqual([{ label: 'Café & &unknown; & co', href: 'café.xhtml', children: [] }])
  expect(book.metadata).toMatchObject({ identifier: 'x–y', direction: 'rtl' })
})

test('finds the chapters from the table of contents where one name is in composed characters and the other is not', async ({ page }) => {
  const [composed, decomposed] = ['が', 'か\u3099']
  const nav = xhtml(`<nav><ol><li><a href="${composed}.xhtml#x">One</a></li></ol></nav>`)
  const manifest = `<item id="a" href="${decomposed}.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>`
  const book = await open(page, makeBook([[`${decomposed}.xhtml`, xhtml(text)], ['nav.xhtml', nav]], manifest, SPINE))
  expect([book.toc[0].href, book.sections[0]]).toEqual([`${composed}.xhtml#x`, `${composed}.xhtml`])
  expect(await shownText(page)).toContain('text')
})

test('reads a book whose archive has "\\" between the folders', async ({ page }) => {
  const container = `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS\\content.opf"/></rootfiles></container>`
  const opf = `<package xmlns="http://www.idpf.org/2007/opf"><metadata/><manifest><item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/></manifest><spine>${SPINE}</spine></package>`
  const book = await open(page, makeBook([['META-INF/container.xml', container], ['OPS\\content.opf', opf], ['OPS\\text\\a.xhtml', xhtml(text)]], '', ''))
  expect(book.sections).toEqual(['OPS/text/a.xhtml'])
  expect(await shownText(page)).toContain('text')
})

for (const [name, nav] of [['is missing from the archive', undefined], ['has no entries', xhtml('<nav><h1>Contents</h1></nav>')]] as const) {
  test(`reads the NCX where the navigation document ${name}`, async ({ page }) => {
    const manifest = `${PAGE}${NCX_ITEM}<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>`
    const files: [string, string][] = [['a.xhtml', xhtml(text)], ['toc.ncx', ncx('One')], ...(nav ? [['nav.xhtml', nav] as [string, string]] : [])]
    expect((await open(page, makeBook(files, manifest, SPINE))).toc).toEqual([{ label: 'One', href: 'a.xhtml', children: [] }])
  })
}

test('shows a chapter that the manifest gives another type than that of its file, without its scripts', async ({ page }) => {
  const book = await open(page, makeBook([['a.html', xhtml(text + hack)]], '<item id="a" href="a.html" media-type="text/x-oeb1-document"/>', SPINE))
  expect(book.sections).toEqual(['a.html'])
  expect(await shownText(page)).toContain('text')
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => document.body.dataset.hacked)).toBeUndefined()
})

test('reads documents in UTF-16', async ({ page }) => {
  // By a byte order mark: EPUB allows UTF-16 besides UTF-8.
  const source = `\uFEFF<?xml version="1.0" encoding="UTF-16"?><html ${XHTML}><head><title>t</title></head><body><p>縦書き</p></body></html>`
  const bytes = makeBook([['a.xhtml', Buffer.from(source, 'utf16le') as unknown as string]], PAGE, SPINE)
  await open(page, bytes)
  expect(await shownText(page)).toBe('縦書き')
})

test('rewrites the URLs in CSS that have parentheses or an apostrophe in quotes, and @import without a space', async ({ page }) => {
  const css = `<style>@import"b.css"; h1 { background-image: url("i (1).png") } p { background-image: url("it's.png") }</style>`
  const image = (id: string, href: string) => `<item id="${id}" href="${href}" media-type="image/png"/>`
  const manifest = `${PAGE}${image('i', 'i%20(1).png')}${image('j', "it's.png")}<item id="b" href="b.css" media-type="text/css"/>`
  await open(page, makeBook([['a.xhtml', xhtml(text, css)], ['i (1).png', 'x'], ["it's.png", 'x'], ['b.css', 'p { text-indent: 7px }']], manifest, SPINE))
  const style = await content(page).evaluate(() => [
    getComputedStyle(document.querySelector('h1')!).backgroundImage,
    getComputedStyle(document.querySelector('p')!).backgroundImage,
    getComputedStyle(document.querySelector('p')!).textIndent,
  ])
  expect(style).toEqual([expect.stringMatching(/^url\("blob:/), expect.stringMatching(/^url\("blob:/), '7px'])
})

test('upright numbers that are set with -epub-text-combine-horizontal', async ({ page }) => {
  const css = '<style>html { -epub-writing-mode: vertical-rl } span { -epub-text-combine-horizontal: all }</style>'
  await open(page, makeBook([['a.xhtml', xhtml('<p>平成<span>12</span>年</p>', css)]], PAGE, SPINE, 'rtl'))
  expect(await content(page).evaluate(() => getComputedStyle(document.querySelector('span')!).textCombineUpright)).toBe('all')
})

test('a fragment that is not well-formed does not keep a link from its file', async ({ page }) => {
  const nav = xhtml('<nav><ol><li><a href="%E7%AB%A0.xhtml#100%">One</a></li></ol></nav>')
  const manifest = `<item id="a" href="%E7%AB%A0.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>`
  expect((await open(page, makeBook([['章.xhtml', xhtml(text)], ['nav.xhtml', nav]], manifest, SPINE))).toc[0].href).toBe('章.xhtml#100%')
})
