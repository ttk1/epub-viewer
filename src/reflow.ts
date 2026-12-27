/**
 * Reflowable text: a section is one document, split into pages with CSS multi-column layout. The
 * html element is the multi-column container; a page turn scrolls it by one page. For vertical
 * text the columns stack downwards, so the pages follow each other downwards as well.
 */
import { darkPageRules, lookRules } from './look.ts'
import type { ViewerOptions } from './options.ts'

/** How a document is split into pages. */
export interface Pagination {
  /** The writing mode used: the book's, or the one given by the options. */
  writingMode: string
  /** Pages follow each other downwards (vertical text) instead of to the right. */
  vertical: boolean
  /** The distance in px from one page to the next. */
  pageSize: number
  pages: number
}

/**
 * Changes what, in the way that some books are made, would not come out well in pages. Once for a
 * document, before it is laid out.
 */
export function prepare(doc: Document): void {
  // A section that begins with an image, e.g. <p><img/></p>: the margins above it, which are not
  // dropped at the start of a section, would push an image as high as the page to the next page,
  // and leave the first one empty.
  const above: HTMLElement[] = []
  let first: Element | null = doc.body
  while (first && !first.matches('img, svg')) {
    above.push(first as HTMLElement)
    const content: ChildNode | undefined = [...first.childNodes].find((node) => node.nodeType === Node.ELEMENT_NODE || node.textContent!.trim())
    first = content?.nodeType === Node.ELEMENT_NODE ? (content as Element) : null
  }
  if (first) for (const el of above.slice(1)) el.style.setProperty('margin-block-start', '0', 'important')
  // An SVG that is told to stretch to its box (the cover page that calibre makes): the box is
  // fitted to the page here, and does not have the shape of the image.
  for (const svg of doc.querySelectorAll('svg[preserveAspectRatio="none"]')) svg.removeAttribute('preserveAspectRatio')
}

/** Marks a table that is laid out as blocks, one for each row: see splitLongTables(). */
const BY_ROWS = 'data-epub-viewer-rows'
/** The size along the line that a table laid out by rows, and each of its cells, had as a table. */
const TABLE_SIZE = '--epub-viewer-table-size'
const TABLE_RULES = `
  [${BY_ROWS}], [${BY_ROWS}] > * { display: block !important; }
  [${BY_ROWS}] > tr, [${BY_ROWS}] > * > tr { display: table !important; }
  [${BY_ROWS}], [${BY_ROWS}] > tr > :is(td, th), [${BY_ROWS}] > * > tr > :is(td, th) { box-sizing: border-box !important; inline-size: var(${TABLE_SIZE}) !important; }`

/**
 * Lets a table that is longer than a page go on to the next pages. Firefox does not break a table
 * between columns: all of it was in one, and what did not fit on the page was not shown (the list
 * of illustrations of a Project Gutenberg book). Such a table is laid out as blocks, each row a
 * table of its own, with the cells as wide as they were. The lines between the rows of a table
 * with collapsed borders are doubled by it, and a table with cells over more than one row is left
 * as it is. So is a table within a table: its row in the outer one is not broken, and each table
 * laid out so makes what is in it deeper for the browser (500 tables, each in the one before, were
 * shown without this, and crashed Chromium with it). `room` is the length of a page, without its margins.
 */
function splitLongTables(doc: Document, vertical: boolean, room: number): void {
  // By the methods of Element itself, as in keepBookStyles().
  const { setAttribute, removeAttribute, closest } = Element.prototype
  // Tables are measured as the book has them: the pages are of another size at each layout.
  for (const table of doc.querySelectorAll(`[${BY_ROWS}]`)) removeAttribute.call(table, BY_ROWS)
  const sizes = (el: Element): [inline: number, block: number] => {
    const { width, height } = el.getBoundingClientRect()
    return vertical ? [height, width] : [width, height]
  }
  // All is read before anything is written. Where tables are broken between columns, the box
  // around the parts of one is no longer than a column.
  const long: [table: Element, sized: [HTMLElement, number][]][] = []
  for (const table of doc.querySelectorAll('table')) {
    if (!(table instanceof doc.defaultView!.HTMLTableElement) || (table.parentElement && closest.call(table.parentElement, 'table'))) continue
    if (sizes(table)[1] <= room) continue
    // Its own rows and cells, not those of the tables in it.
    const cells = [...table.rows].flatMap((row) => [...row.cells])
    if (cells.some((cell) => cell.rowSpan > 1)) continue
    long.push([table, [table, ...cells].map((el) => [el, sizes(el)[0]])])
  }
  for (const [table, sized] of long) {
    setAttribute.call(table, BY_ROWS, '')
    for (const [el, size] of sized) el.style.setProperty(TABLE_SIZE, `${size}px`)
  }
}

/**
 * Lays out `doc` in pages of `width` × `height`, by the rules written into `style` (a style
 * element in `doc`). `bookWritingMode` is the writing mode that the book itself declares.
 */
export function paginate(
  doc: Document,
  style: HTMLStyleElement,
  width: number,
  height: number,
  bookWritingMode: string,
  options: ViewerOptions,
): Pagination {
  const { fontSize, lineHeight, margin: m, spread } = options
  const [w, h] = [Math.floor(width), Math.floor(height)]
  const writingMode =
    options.writingMode === 'auto' ? bookWritingMode : options.writingMode === 'vertical' ? 'vertical-rl' : 'horizontal-tb'
  const vertical = writingMode.startsWith('vertical')
  const pageSize = vertical ? h : w
  // Columns per page: two for a spread of horizontal text, when asked for or when there is room
  // for 20em each. With n columns of width c, a page is n × (c + 2m) wide, so that pages still
  // start at multiples of the page size.
  const double = spread === 'auto' ? w - 4 * m >= 40 * fontSize : spread === 'always'
  const columns = !vertical && double ? 2 : 1
  const columnWidth = (pageSize - 2 * m * columns) / columns
  // Padding m + column gap 2m makes every page start exactly at a multiple of the page size.
  style.textContent = `
    /* Defaults only; the book's own CSS wins. A line longer than a page would run into the
       next page, so break runs without break opportunities (e.g. "……" × 100) where they
       overflow, and wrap preformatted text. */
    html { line-height: 1.6; overflow-wrap: break-word; }
    pre { white-space: pre-wrap; }
    /* On the blocks of text only: the book's line heights of smaller parts stay (e.g. of upright
       numbers in a vertical line, which would otherwise push the lines apart). */
    ${lineHeight ? `html, body, p, div, li, dd, dt, blockquote, td, th { line-height: ${lineHeight} !important; }` : ''}
    html {
      writing-mode: ${writingMode} !important;
      box-sizing: border-box !important;
      width: ${w}px !important;
      height: ${h}px !important;
      margin: 0 !important;
      padding: ${m}px !important;
      column-width: ${columnWidth}px !important;
      column-gap: ${2 * m}px !important;
      column-fill: auto !important;
      overflow: hidden !important;
      scroll-behavior: auto !important; /* page turns are jumps; a smooth one would be read as many */
      /* Quick taps on the side of the page turn pages; they must not zoom in as double taps.
         Panning and pinch zoom stay as they are. */
      touch-action: manipulation !important;
      font-size: ${fontSize}px !important;
    }
    body {
      writing-mode: ${writingMode} !important;
      margin: 0 !important;
    }
    ${lookRules(options)}
    img, svg, video {
      /* No larger than a page, nor than the room that is left by what they are in (e.g. a <figure>, which has margins). */
      max-width: ${vertical ? `${w - 2 * m}px` : `min(100%, ${columnWidth}px)`} !important;
      max-height: ${vertical ? `min(100%, ${h - 2 * m}px)` : `${h - 2 * m}px`} !important;
      object-fit: contain;
      break-inside: avoid;
    }
    ${TABLE_RULES}`
  splitLongTables(doc, vertical, (vertical ? w : h) - 2 * m)
  const scroller = doc.scrollingElement!
  const scrollSize = vertical ? scroller.scrollHeight : scroller.scrollWidth
  // Where the content ends. WebKit also counts a column that only holds the margin after the last
  // element as something to scroll to: an empty page at the end of the section.
  const range = doc.createRange()
  range.selectNodeContents(doc.body ?? doc.documentElement)
  const rect = range.getBoundingClientRect()
  const end = vertical ? rect.bottom + scroller.scrollTop : rect.right + scroller.scrollLeft
  const pages = Math.max(1, Math.ceil((Math.min(scrollSize, end) - m) / pageSize))
  // What can be scrolled ends with the last column: without the padding after it, and in a spread
  // without the second column where there is none. The last page could not be scrolled to as a
  // whole, and was shown shifted. A mark at the end of the last page gives it the room.
  const [along, across] = vertical ? ['top', 'left'] : ['left', 'top']
  style.textContent += `${darkPageRules(doc)}
    html::after {
      content: '' !important; display: block !important; position: absolute !important;
      ${along}: ${pages * pageSize - 1}px !important; ${across}: 0 !important;
      width: 1px !important; height: 1px !important;
    }`
  return { writingMode, vertical, pageSize, pages }
}

/** Scrolls to a page (0-based). */
export function scrollToPage(doc: Document, { vertical, pageSize }: Pagination, page: number): void {
  // Instant, whatever the book says (scroll-behavior: smooth): each step of a smooth scroll would be taken for a page of its own.
  doc.scrollingElement!.scrollTo({ left: vertical ? 0 : page * pageSize, top: vertical ? page * pageSize : 0, behavior: 'instant' })
}

/** The page nearest to where the document is scrolled to: the browser may scroll it to a place between pages. */
export function scrolledPage(doc: Document, { vertical, pageSize }: Pagination): number {
  const scroller = doc.scrollingElement!
  return Math.round((vertical ? scroller.scrollTop : scroller.scrollLeft) / pageSize)
}

/** The page that an element or a piece of text is on. */
export function pageOf(doc: Document, { vertical, pageSize }: Pagination, target: Element | Range): number {
  const rect = target.getBoundingClientRect()
  const scroller = doc.scrollingElement!
  return Math.floor((vertical ? rect.top + scroller.scrollTop : rect.left + scroller.scrollLeft) / pageSize)
}

/**
 * The first character of `page`: what the reader is at, to be found again after a re-layout. The
 * page may not be where the document is scrolled to: when the window has grown, the last pages of
 * the layout before, which is measured here, can no longer be scrolled to.
 */
export function firstText(doc: Document, { vertical, pageSize }: Pagination, page: number): Range | undefined {
  const scroller = doc.scrollingElement!
  /** Where the page starts, in the coordinates of the boxes. */
  const pageStart = page * pageSize - (vertical ? scroller.scrollTop : scroller.scrollLeft)
  const range = doc.createRange()
  // Pages follow each other along the scroll axis, so text on earlier pages ends before the start
  // of this one.
  // Text that is not rendered (e.g. collapsed white space) has an empty box.
  const reaches = (node: Text, end: number): boolean => {
    range.setStart(node, 0)
    range.setEnd(node, end)
    const rect = range.getBoundingClientRect()
    return (rect.width > 0 || rect.height > 0) && (vertical ? rect.bottom : rect.right) > pageStart
  }
  const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT)
  for (let node; (node = walker.nextNode() as Text | null); ) {
    if (!reaches(node, node.length)) continue
    // Binary search for the first character that reaches the page (a paragraph may begin on an earlier page).
    let [low, high] = [0, node.length - 1]
    while (low < high) {
      const middle = (low + high) >> 1
      if (reaches(node, middle + 1)) high = middle
      else low = middle + 1
    }
    range.setStart(node, low)
    range.setEnd(node, low + 1)
    // Text that begins on a later page: the current one has none (e.g. a page with only an image).
    const rect = range.getBoundingClientRect()
    return (vertical ? rect.top : rect.left) < pageStart + pageSize ? range : undefined
  }
  return undefined
}
