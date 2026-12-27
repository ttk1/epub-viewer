// What the viewer keeps (the book, the place, the frames) when things happen at the same time: books
// and pages that load slowly or not at all, a container that is hidden, listeners that move on by themselves.
import { expect, test, type Page } from '@playwright/test'
import { makeBook, xhtml } from './helpers.ts'

/** Blocks of which each takes a page of its own, whatever the length of the lines. */
const pages = (n: number) => Array.from({ length: n }, (_, i) => `<p style="margin: 0; block-size: 340px; break-inside: avoid">block ${i}</p>`).join('')
const item = (id: string) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`
const ref = (id: string, attributes = '') => `<itemref idref="${id}" ${attributes}/>`
/** Two sections of text of many paragraphs, "one" and "two", and a third one that is missing from the archive. */
const long = (name: string) => xhtml(`<h1>${name}</h1>${`<p>${'The quick brown fox jumps over the lazy dog. '.repeat(8)}</p>`.repeat(30)}`)
const TEXT = makeBook([['a.xhtml', long('one')], ['b.xhtml', long('two')]], item('a') + item('b') + item('c'), ref('a') + ref('b') + ref('c'))
const OTHER = makeBook([['a.xhtml', long('other one')], ['b.xhtml', long('other two')]], item('a') + item('b'), ref('a') + ref('b'))
/** A fixed-layout book of pages of 100 × 150; `outside` are those with linear="no". */
function fixed(count: number, outside: number[] = []): number[] {
  const ids = Array.from({ length: count }, (_, i) => `p${i}`)
  return makeBook(
    ids.map((id): [string, string] => [`${id}.xhtml`, xhtml(`<h1>${id}</h1>`, '<meta name="viewport" content="width=100, height=150"/>')]),
    `<meta property="rendition:layout">pre-paginated</meta>${ids.map(item).join('')}`, // (found wherever it is)
    ids.map((id, i) => ref(id, outside.includes(i) ? 'linear="no"' : '')).join(''),
  )
}

/**
 * Runs `use` in the page, with a viewer of its own over the (empty) app. `load` opens a book;
 * `hold(book, index)` keeps the file of a section from being ready until the function it gives is
 * called (with an error, to make it fail); `rest` waits for what is under way.
 */
const run = <T>(page: Page, books: number[][], use: (tools: any) => Promise<T>) =>
  page.evaluate(
    async ([books, use]) => {
      const lib = await import('/dist/src/index.js' as string)
      const container = document.createElement('div')
      container.style.cssText = 'position: fixed; top: 0; left: 0; width: 600px; height: 600px; z-index: 2'
      document.body.append(container)
      const viewer = new lib.EpubViewer(container, { fontSize: 24, spread: 'never' })
      const opened = await Promise.all(books.map((bytes) => lib.openBook(new Uint8Array(bytes))))
      const hold = (book: any, index: number) => {
        const getUrl = book.getUrl.bind(book)
        const { href } = book.sections[index]
        let release!: (error?: Error) => void
        const wait = new Promise<void>((resolve, reject) => (release = (error) => (error ? reject(error) : resolve())))
        wait.catch(() => {})
        book.getUrl = (path: string) => (path === href ? wait.then(() => getUrl(path)) : getUrl(path))
        return release
      }
      const rest = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms))
      const frames = () => [...container.querySelectorAll('iframe')].map((frame) => frame.contentDocument!.querySelector('h1')?.textContent)
      return new Function(`return (${use})`)()({ lib, viewer, container, books: opened, files: books, hold, rest, frames })
    },
    [books, use.toString()] as const,
  )

test.beforeEach(async ({ page }) => {
  await page.goto('/app/')
})

test('the book on the screen goes on when two books opened one after the other are not shown', async ({ page }) => {
  const result = await run(page, [TEXT, OTHER, OTHER], async ({ viewer, books: [a, b, c], hold, rest, frames }) => {
    await viewer.open(a)
    await viewer.next()
    const before = viewer.location
    const [showB, showC] = [hold(b, 0), hold(c, 0)]
    const openings = [viewer.open(b), viewer.open(c)].map((opening) => opening.then(() => 'shown', () => 'failed'))
    showB()
    await rest()
    showC(new Error('broken'))
    const [, last] = await Promise.all(openings)
    const after = viewer.location
    await viewer.next()
    return { last, same: viewer.book === a, kept: after?.progress === before.progress, moved: viewer.location.progress > before.progress, frames: frames() }
  })
  expect(result).toEqual({ last: 'failed', same: true, kept: true, moved: true, frames: ['one'] })
})

test('a move in a book that could not be opened does not come to the screen later', async ({ page }) => {
  const result = await run(page, [TEXT, OTHER], async ({ viewer, books: [a, b], hold, rest, frames }) => {
    await viewer.open(a)
    const [first, second] = [hold(b, 0), hold(b, 1)]
    const opening = viewer.open(b).catch(() => {})
    const move = viewer.goTo({ index: 1, progress: 0 })
    first(new Error('broken'))
    await opening
    second()
    await move
    await rest()
    return { same: viewer.book === a, index: viewer.location.index, frames: frames() }
  })
  expect(result).toEqual({ same: true, index: 0, frames: ['one'] })
})

test('a page turn after a move that failed is not undone by a move asked for before both', async ({ page }) => {
  const result = await run(page, [TEXT], async ({ viewer, books: [book], hold, rest }) => {
    await viewer.open(book)
    const show = hold(book, 1)
    const slow = viewer.goTo({ index: 1, progress: 0 })
    await viewer.goTo({ index: 2, progress: 0 }).catch(() => {}) // missing from the archive
    await viewer.next()
    const turned = viewer.location
    show()
    await slow
    await rest()
    return [turned.progress > 0, viewer.location.index, viewer.location.progress === turned.progress]
  })
  expect(result).toEqual([true, 0, true])
})

test('shows single pages when the option for spreads is taken back while the spread is loading', async ({ page }) => {
  const result = await run(page, [fixed(6)], async ({ viewer, books: [book], rest, frames }) => {
    await viewer.open(book, { index: 2, progress: 0 })
    viewer.setOptions({ spread: 'always' })
    viewer.setOptions({ spread: 'never' })
    await rest()
    return frames()
  })
  expect(result).toEqual(['p2'])
})

test('a page loaded again for a spread does not take the place of a move asked for meanwhile', async ({ page }) => {
  const result = await run(page, [fixed(6)], async ({ viewer, books: [book], hold, rest, frames }) => {
    await viewer.open(book)
    const show = hold(book, 3)
    const first = viewer.goTo({ index: 1, progress: 0 })
    viewer.setOptions({ spread: 'always' })
    const second = viewer.goTo({ index: 3, progress: 0 })
    await first
    show()
    await second
    await rest()
    return frames()
  })
  expect(result).toEqual(['p3', 'p4'])
})

test('a book opened by a listener of sectionload that cannot be shown leaves the place of the one before', async ({ page }) => {
  const broken = makeBook([['b.xhtml', long('b')]], item('a') + item('b'), ref('a') + ref('b')) // its first section is missing
  const result = await run(page, [TEXT, broken], async ({ viewer, books: [a, b], rest }) => {
    viewer.addEventListener('sectionload', () => viewer.open(b).catch(() => {}), { once: true })
    await viewer.open(a, { index: 0, progress: 1 })
    await rest()
    return [viewer.book === a, viewer.location.index, viewer.location.progress > 0.5]
  })
  expect(result).toEqual([true, 0, true])
})

test('a book opened at a place that it does not have is shown when another move in it fails', async ({ page }) => {
  const result = await run(page, [OTHER, TEXT], async ({ viewer, books: [a, b], hold, rest, frames }) => {
    await viewer.open(a)
    const fail = hold(b, 2)
    const opening = viewer.open(b, 'missing.xhtml')
    const move = viewer.goTo({ index: 2, progress: 0 }).catch(() => {})
    await rest()
    fail(new Error('broken'))
    await Promise.all([opening, move])
    return [viewer.location?.index, frames()]
  })
  expect(result).toEqual([0, ['one']])
})

test('a move by a listener of relocate during a new layout stays at the next one', async ({ page }) => {
  const result = await run(page, [TEXT], async ({ viewer, books: [book], rest }) => {
    await viewer.open(book)
    viewer.addEventListener('relocate', () => viewer.goTo({ index: 0, progress: 0.5 }), { once: true })
    viewer.setOptions({ fontSize: 30 })
    await rest()
    viewer.setOptions({ fontSize: 28 })
    await rest()
    return viewer.location.progress
  })
  expect(Math.abs(result - 0.5)).toBeLessThan(0.15)
})

for (const [name, style, grown] of [['horizontal', '', ['width', '1100px']], ['vertical', '<style>html { writing-mode: vertical-rl }</style>', ['height', '1000px']]] as const) {
  test(`the last page of a section stays when the window grows (${name})`, async ({ page }) => {
    // The page before can fill the room, so that the browser cannot scroll as far as before.
    const book = makeBook([['a.xhtml', xhtml(pages(6), style)]], item('a'), ref('a'))
    await page.exposeFunction('grown', () => grown)
    const result = await run(page, [book], async ({ viewer, container, books: [book], rest }) => {
      await viewer.open(book, { index: 0, progress: 1 })
      const before = viewer.location.progress
      const [side, size] = await (window as any).grown()
      container.style[side] = size
      await rest()
      return [before, viewer.location.progress]
    })
    expect(result[0]).toBeCloseTo(5 / 6)
    expect(result[1]).toBeCloseTo(5 / 6)
  })
}

test('a book opened in a hidden container is shown at its place when another book fails while it appears', async ({ page }) => {
  const result = await run(page, [TEXT, OTHER], async ({ viewer, container, books: [a, b], hold, rest }) => {
    container.style.display = 'none'
    await viewer.open(a, { index: 1, progress: 0.5 })
    const hidden = viewer.location
    const show = hold(b, 0)
    const opening = viewer.open(b).catch(() => {})
    container.style.display = ''
    await rest()
    show(new Error('broken'))
    await opening
    const shown = viewer.location
    await viewer.next()
    return { hidden, index: shown.index, near: Math.abs(shown.progress - 0.5) < 0.2, moved: viewer.location.progress > shown.progress }
  })
  expect(result).toEqual({ hidden: { index: 1, progress: 0.5 }, index: 1, near: true, moved: true })
})

test('a listener of sectionload may move on, or destroy the viewer', async ({ page }) => {
  const result = await run(page, [TEXT], async ({ viewer, books: [book] }) => {
    viewer.addEventListener('sectionload', () => viewer.goTo({ index: 0, progress: 1 }), { once: true })
    await viewer.open(book)
    const moved = viewer.location.progress > 0
    viewer.addEventListener('sectionload', () => viewer.destroy(), { once: true })
    return [moved, await viewer.goTo({ index: 1, progress: 0 }).then(() => 'done', String)]
  })
  expect(result).toEqual([true, 'done'])
})

test('pages of a fixed-layout book outside of the reading order do not count for the progress', async ({ page }) => {
  const result = await run(page, [fixed(5, [0, 4])], async ({ viewer, books: [book] }) => {
    // The place after each move, not every relocate event: there can be another one for the same page.
    let place: [number, number] = [-1, 0]
    let ended = false
    viewer.addEventListener('relocate', (e: CustomEvent) => (place = [e.detail.index, e.detail.fraction]))
    viewer.addEventListener('bookend', () => (ended = true))
    await viewer.open(book)
    const turned: [number, number][] = []
    while (!ended) {
      turned.push(place)
      await viewer.next()
    }
    const found: number[] = []
    for (const fraction of [...turned.map(([, fraction]) => fraction), 0]) {
      await viewer.goTo({ fraction })
      found.push(place[0])
    }
    return { turned, found }
  })
  expect(result).toEqual({ turned: [[1, 1 / 3], [2, 2 / 3], [3, 1]], found: [1, 2, 3, 1] })
})

test('keys in a text field inside a component of the app do not turn pages', async ({ page }) => {
  await run(page, [TEXT], async ({ viewer, books: [book] }) => {
    await viewer.open(book)
    Object.assign(window, { viewer })
    const host = document.body.appendChild(document.createElement('div'))
    host.style.cssText = 'position: fixed; top: 0; left: 0; z-index: 1'
    const field = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('input'))
    field.value = 'ab'
    field.focus()
  })
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Space')
  expect(await page.evaluate(() => [(window as any).viewer.location.progress, document.querySelector<HTMLElement>('body > div:last-child')!.shadowRoot!.querySelector('input')!.value])).toEqual([0, 'a b'])
})

test('EpubReader keeps the book shown, and its saved position, when later ones fail', async ({ page }) => {
  const broken = makeBook([['b.xhtml', long('b')]], item('a') + item('b'), ref('a') + ref('b')) // its first section is missing
  const result = await run(page, [OTHER, broken], async ({ lib, viewer, container, files: [second, third], hold, rest }) => {
    viewer.destroy()
    const saved: Record<string, string> = {}
    const storage = { getItem: (key: string) => saved[key] ?? null, setItem: (key: string, value: string) => void (saved[key] = value) }
    const reader = new lib.EpubReader(container, { storage })
    const book = await reader.open('/samples/nepub.epub', { key: 'first' })
    // The second book is slow: it gets as far as the viewer, and the third one is opened meanwhile.
    const open = reader.viewer.open
    let release: (() => void) | undefined
    reader.viewer.open = (next: any, target: any) => {
      release ??= hold(next, 0)
      return open.call(reader.viewer, next, target)
    }
    const outcome = (opening: Promise<unknown>) => opening.then(() => 'shown', () => 'failed')
    const slow = outcome(reader.open(new Uint8Array(second), { key: 'second' }))
    while (!release) await rest(10)
    const last = outcome(reader.open(new Uint8Array(third), { key: 'third' }))
    await rest()
    release()
    const results = [await slow, await last]
    await reader.viewer.goTo({ index: 1, progress: 0 }) // its files can still be read
    return { results, same: reader.book === book, saved: JSON.parse(saved['epub-viewer:position:first']).index, keys: Object.keys(saved) }
  })
  expect(result).toEqual({ results: ['failed', 'failed'], same: true, saved: 1, keys: ['epub-viewer:position:first'] })
})

test('EpubReader gives the later book to both calls, also when the earlier one is shown first', async ({ page }) => {
  const result = await run(page, [OTHER], async ({ lib, viewer, container, files: [first], rest, frames }) => {
    viewer.destroy()
    const reader = new lib.EpubReader(container, { storage: null })
    let arrive!: () => void
    const wait = new Promise<void>((resolve) => (arrive = resolve))
    const fetched = window.fetch
    window.fetch = (...args) => wait.then(() => fetched(...args))
    const earlier = reader.open(new Uint8Array(first))
    const later = reader.open('/samples/nepub.epub')
    // The earlier one had not been read yet. Once more, with one that is on its way to the screen.
    const open = reader.viewer.open
    let started = false
    reader.viewer.open = (...args: unknown[]) => ((started = true), open.apply(reader.viewer, args))
    const shown = reader.open(new Uint8Array(first))
    while (!started) await rest(10)
    const last = reader.open('/samples/nepub.epub')
    while (!frames().includes('other one')) await rest(10)
    await rest()
    const between = reader.toolbar.querySelector('.title').textContent
    arrive()
    const books = await Promise.all([earlier, later, shown, last])
    await reader.book.getUrl(reader.book.sections[0].href) // not closed
    return { between, same: books.map((book) => book === reader.book), title: reader.toolbar.querySelector('.title').textContent === reader.book.metadata.title }
  })
  expect(result).toEqual({ between: 'Test', same: [true, true, true, true], title: true })
})

test('hiding the toolbar closes its menu, and the keys turn pages again', async ({ page }) => {
  await page.goto('/examples/') // (without the app: its reader takes the keys first)
  await run(page, [], async ({ lib, viewer, container }) => {
    viewer.destroy() // it would take the keys as well
    const reader = new lib.EpubReader(container, { storage: null })
    await reader.open('/samples/nepub.epub')
    Object.assign(window, { reader })
  })
  const menuOpen = () => page.evaluate(() => (window as any).reader.menuOpen)
  const turned = () => page.evaluate(() => (window as any).reader.viewer.location.index + (window as any).reader.viewer.location.progress > 0)
  await page.locator('.epub-reader .settings summary').last().click()
  await page.keyboard.press('ArrowLeft')
  expect([await menuOpen(), await turned()]).toEqual([true, false])
  await page.evaluate(() => ((window as any).reader.toolbar.hidden = true))
  expect(await menuOpen()).toBe(false)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(turned).toBe(true)
})
