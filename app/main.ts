// Standalone reader app: EpubReader plus opening books from a file, drag & drop or ?url=.
import { EpubReader, type BookSource } from '../src/index.ts'

const reader = new EpubReader(document.getElementById('reader')!)
const input = document.getElementById('file') as HTMLInputElement
const placeholder = document.getElementById('placeholder')!
const notice = document.getElementById('notice')!

// "Open" button, added to the reader's toolbar. A button, not a <label> of the input: that cannot be reached with the keyboard.
const button = Object.assign(document.createElement('button'), { type: 'button', textContent: '開く' })
reader.toolbar.prepend(button)
for (const element of [button, placeholder]) element.addEventListener('click', () => input.click())

// The page itself takes the background of the theme. A phone shows the color of the page around
// it as well (behind the status bar and the bars of the browser): white, around a dark book.
const paint = () => {
  const { background, color } = reader.viewer.options.theme
  Object.assign(document.documentElement.style, { background, color })
}
reader.toolbar.addEventListener('change', paint) // a theme chosen in the menu: the reader has applied it by now
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint) // the theme that follows the OS, likewise
paint()

const url = new URLSearchParams(location.search).get('url')
let empty = !url // nothing to show, nor on its way
// Not under an open menu: it is over the reader, and would cover the menu.
const showPlaceholder = () => (placeholder.hidden = !empty || reader.menuOpen)
reader.toolbar.addEventListener('toggle', showPlaceholder, true) // toggle does not bubble
showPlaceholder()

/** Says what went wrong, until it is closed or a book is opened. */
function report(message: string, error: unknown): void {
  const detail = Object.assign(document.createElement('small'), { textContent: error instanceof Error ? error.message : String(error) })
  const text = document.createElement('p')
  text.append(message, detail)
  const close = Object.assign(document.createElement('button'), { type: 'button', textContent: '閉じる' })
  close.addEventListener('click', () => {
    notice.replaceChildren()
    ;(placeholder.hidden ? button : placeholder).focus() // not lost with the button that had it
  })
  notice.replaceChildren(text, close)
}

let latest = 0
async function open(source: BookSource): Promise<void> {
  const call = ++latest
  notice.replaceChildren()
  let failure: unknown
  const book = await reader.open(source).catch((e: unknown) => void (failure = e))
  // Another file has been chosen meanwhile: what became of this one is not of interest any more.
  if (call !== latest) return
  if (book) document.title = book.metadata.title
  else report('EPUB を開けませんでした', failure)
  empty = !reader.book
  showPlaceholder()
}

input.addEventListener('change', () => {
  const file = input.files?.[0]
  input.value = '' // so that choosing the same file again is a change, too
  if (file) void open(file)
})
function acceptDrops(doc: Document): void {
  doc.addEventListener('dragover', (e) => e.preventDefault())
  doc.addEventListener('drop', (e) => {
    e.preventDefault()
    const file = e.dataTransfer?.files[0]
    if (file) void open(file)
  })
}
// Most drops land on the page, which is a document of its own inside the reader's iframe:
// the empty one before a book is opened, then one per section.
acceptDrops(document)
acceptDrops(document.querySelector<HTMLIFrameElement>('#reader iframe')!.contentDocument!)
reader.viewer.addEventListener('sectionload', (e) => acceptDrops(e.detail.doc))
reader.viewer.addEventListener('error', (e) => report('ページを表示できませんでした', e.detail.error))

if (url) void open(url)
