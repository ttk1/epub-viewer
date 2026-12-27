import { resolvePath, type Book } from './book.ts'
import { fitScale, pageSize, pairPages, twoPages } from './fixed.ts'
import { Input } from './input.ts'
import { keepBookStyles } from './look.ts'
import { DEFAULT_OPTIONS, type ViewerOptions } from './options.ts'
import { firstText, pageOf, paginate, prepare, scrolledPage, scrollToPage, type Pagination } from './reflow.ts'

/** A position in a book that survives re-layout (font size / window size changes). */
export interface BookLocation {
  /** Index into `book.sections`. Negative counts from the end, as in `Array.at()` (-1 = last section). */
  index: number
  /**
   * Position within the section: the share of it that comes before the page. 0 is the first page;
   * the last page of n is (n - 1) / n when read, and 1 is also taken for it when given.
   */
  progress: number
}

/** Where to go: a BookLocation, a TocItem href, or a position in the whole book (the `fraction` of the relocate event, 0 to 1). */
export type BookTarget = BookLocation | string | { fraction: number }

export interface RelocateDetail extends BookLocation {
  /** 0-based page number within the section. */
  page: number
  /** Number of pages in the section. A page of a fixed-layout book is a section of its own, of one page. */
  pages: number
  /** Estimated progress through the whole book, up to the end of the page: 1 on the last page. `goTo({ fraction })` leads back here. */
  fraction: number
  /** Pages progress to the left (vertical text, and books opened from the right such as manga): goLeft() is next(). For the direction of a slider or of buttons. */
  rtl: boolean
  /** The sections on the screen: one, or the two pages of a spread of a fixed-layout book (`index` is the first). */
  indices: number[]
}

export interface EpubViewerEventMap {
  /** The displayed page changed. */
  relocate: CustomEvent<RelocateDetail>
  /** next() was called on the last page of the book. */
  bookend: Event
  /** prev() was called on the first page of the book. */
  bookstart: Event
  /** A section document was loaded, before layout. Use it to inject styles or listeners. */
  sectionload: CustomEvent<{ index: number; doc: Document }>
  /** An external http(s): / mailto: link was clicked. Call preventDefault() to stop it from opening in a new tab. */
  link: CustomEvent<{ href: string }>
  /**
   * A click or tap on the page that neither follows a link nor turns the page: on the middle of the
   * page, or anywhere with the `click` option off. `x` is the position across the page(s), from
   * 0 (left edge) to 1. For showing and hiding controls, or page turns of your own.
   */
  tap: CustomEvent<{ x: number }>
  /**
   * A page turn by key, click, wheel or swipe, or a link in the book, failed (e.g. a broken section).
   * Calls from code reject instead. Also when the book tried to take its page elsewhere: that page is not shown.
   */
  error: CustomEvent<{ error: unknown }>
}

// Typed addEventListener / removeEventListener overloads.
export interface EpubViewer {
  addEventListener<K extends keyof EpubViewerEventMap>(
    type: K,
    listener: (event: EpubViewerEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void
  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void
  removeEventListener<K extends keyof EpubViewerEventMap>(
    type: K,
    listener: (event: EpubViewerEventMap[K]) => void,
    options?: boolean | EventListenerOptions,
  ): void
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void
}

/**
 * A place in a section: the element `fragment`, or the page that `reach` (0 to 1) of the section
 * falls on, or the one that starts at `progress` (0 to 1).
 */
interface Place {
  progress?: number
  reach?: number
  fragment?: string
}

/** A frame, or its slot, that fills the room it is given. */
const FILL = 'width:100%;height:100%'
const BLOCKED = 'The page could not be loaded into its frame: the Content-Security-Policy of the host page has to allow frames of blob: URLs'
/** The pagination of a fixed-layout page: it is a page as it is. */
const ONE_PAGE: Pagination = { writingMode: '', vertical: false, pageSize: 0, pages: 1 }

/**
 * Shows a book page by page, in iframes (scripts disabled). The text of a reflowable book is
 * split into pages (see reflow.ts); the pages of a fixed-layout book are shown as they are, scaled
 * to fit, one or two at a time (see fixed.ts). User input is handled in input.ts.
 *
 * This class keeps what is shown: the frames, the position, and the navigations between them.
 */
export class EpubViewer extends EventTarget {
  #book?: Book
  readonly #container: HTMLElement
  /** Holds the frame(s), centered. */
  readonly #stage: HTMLElement
  /** The frame of the section shown; in a fixed-layout book, one for each page of the spread. */
  #frames: HTMLIFrameElement[]
  /** The sections in the frames. */
  #shown: number[] = []
  readonly #options: ViewerOptions = { ...DEFAULT_OPTIONS }
  readonly #input: Input
  readonly #resizeObserver = new ResizeObserver(() => this.#relayout())

  // Reflowable text: the rules that split the document shown into pages are written into #style.
  #style?: HTMLStyleElement
  /** The writing mode that the book declares for the section. */
  #bookWritingMode = 'horizontal-tb'
  #pagination = ONE_PAGE
  /** The first section shown, or -1 while there is none (a book has just been opened and is loading). */
  #index = -1
  #page = 0
  /** The text that the page began with before the re-layouts since the last navigation. */
  #anchor?: Range
  /** Where in the section to go, while it is not split into pages yet: until the container, which is hidden, is shown (see #place). */
  #pending?: Place

  // Navigations (see #display) overlap, as they wait for files to load.
  /** The number of the navigation started last. */
  #navigation = 0
  /** The number of the navigation that changed the page last, or is doing so: those started before it give up. */
  #committed = 0
  /** The latest navigation is under way: page turns by the user are ignored meanwhile. */
  #busy = false
  /** Settled when that one has ended. */
  #latest: Promise<void> = Promise.resolve()
  /** The frame shown has been emptied, as the book took it elsewhere (see #loadFrame): there is nothing to lay out. */
  #emptied = false
  /** Settled by destroy(), for those who wait for frames that will not load any more. */
  #end!: () => void
  readonly #destroyed = new Promise<void>((resolve) => (this.#end = resolve))
  /** The state of the book whose page is on the screen, while the first page of another one is loading (see open()). */
  #before?: { book?: Book; index: number; shown: number[]; pending?: Place }

  /** `container` must have a size (e.g. width/height set by CSS); the viewer fills it. */
  constructor(container: HTMLElement, options: Partial<ViewerOptions> = {}) {
    super()
    this.#container = container
    this.#stage = container.ownerDocument.createElement('div')
    this.#stage.style.cssText = `position:relative;display:flex;justify-content:center;align-items:center;${FILL}`
    this.#frames = [this.#createFrame()]
    this.#styleFrame(this.#frame, FILL, FILL)
    container.style.touchAction = 'manipulation' // as for the page: see reflow.ts
    container.append(this.#stage)
    this.#input = new Input(container, this.#stage, {
      options: this.#options,
      next: () => this.next(),
      prev: () => this.prev(),
      goLeft: () => this.goLeft(),
      goRight: () => this.goRight(),
      shown: () => this.#index >= 0,
      pagesRect: () => this.#pagesRect(),
      followLink: (href, doc) => this.#followLink(href, doc),
      dispatchEvent: (event) => this.dispatchEvent(event),
    })
    this.setOptions(options)
    this.#resizeObserver.observe(container)
  }

  /** The book being shown. */
  get book(): Book | undefined {
    return this.#book
  }

  get options(): Readonly<ViewerOptions> {
    return this.#options
  }

  /** Current position, to be saved and passed to `open()` / `goTo()` later. */
  get location(): BookLocation | undefined {
    if (this.#index < 0) return undefined
    // There are no pages yet while the container is hidden: the place to go to once it is shown.
    const progress = this.#pending ? (this.#pending.progress ?? this.#pending.reach ?? 0) : this.#page / this.#pagination.pages
    return { index: this.#index, progress }
  }

  /** Shows `book` at `target`, or at the beginning. The Book shown before is not destroyed. */
  async open(book: Book, target?: BookTarget): Promise<void> {
    // e.g. a book of SVG documents only, which are not shown. The book shown before stays.
    if (!book.sections.length) throw new Error('The book has nothing to show: no XHTML or HTML documents in its spine')
    // Not when the book before this one has not come to the screen either: the page there is still
    // that of the one before it.
    if (this.#index >= 0) this.#before = { book: this.#book, index: this.#index, shown: this.#shown, pending: this.#pending }
    this.#book = book
    this.#index = -1
    this.#shown = []
    this.#pending = undefined
    this.#committed = ++this.#navigation // navigations of the book before give up
    this.#busy = false // they do not reset it themselves any more, not being the latest
    const start = { index: Math.max(0, book.sections.findIndex((s) => s.linear)), progress: 0 }
    try {
      await this.goTo(target ?? start)
      // A target that is not in this book, e.g. one saved for an older edition: don't leave the page
      // empty. (Unless another book has been opened meanwhile: that one is not ours to move.)
      // Another move in this book that is under way goes first: that is where the caller wants to be.
      while (this.#book === book && this.#index < 0 && this.#busy) await this.#latest.catch(() => {})
      if (this.#book === book && this.#index < 0) await this.goTo(start)
    } catch (error) {
      // Nothing of this book has come to the screen (e.g. its first section cannot be read): the
      // page of the book before is still there, and that book goes on. Left as it is, no page
      // could be turned any more.
      if (this.#book === book && this.#index < 0) {
        const { book: shownBook, index, shown, pending } = this.#before ?? { index: -1, shown: [] }
        ;[this.#book, this.#index, this.#shown, this.#pending, this.#before] = [shownBook, index, shown, pending, undefined]
        // Moves in the book that failed give up, too.
        this.#committed = ++this.#navigation
        this.#busy = false
        // Changes of the size and of the options have been passed over meanwhile.
        this.#relayout()
      }
      throw error
    }
  }

  /** Moves to `target`. Does nothing if that is not in the book. */
  async goTo(target: BookTarget): Promise<void> {
    if (typeof target === 'string') {
      const [path, fragment] = target.split('#')
      const href = path.normalize('NFC') // as in the sections: see resolvePath()
      const index = this.#book?.sections.findIndex((s) => s.href === href) ?? -1
      if (index >= 0) await this.#display(index, { fragment })
    } else if ('fraction' in target) {
      await this.#seek(target.fraction)
    } else {
      const index = target.index < 0 ? (this.#book?.sections.length ?? 0) + target.index : target.index
      await this.#display(index, { progress: target.progress })
    }
  }

  next(): Promise<void> {
    return this.#turn(1)
  }

  prev(): Promise<void> {
    return this.#turn(-1)
  }

  /** Page turn towards the left: the next page for a book read from right to left (vertical text, manga), the previous one otherwise. */
  goLeft(): Promise<void> {
    return this.#turn(this.#rtl ? 1 : -1)
  }

  goRight(): Promise<void> {
    return this.#turn(this.#rtl ? -1 : 1)
  }

  setOptions(options: Partial<ViewerOptions>): void {
    Object.assign(this.#options, options)
    this.#container.style.background = this.#options.theme.background
    this.#relayout()
  }

  destroy(): void {
    // Stops navigations under way, and makes later calls (setOptions, next, ...) do nothing.
    this.#committed = ++this.#navigation
    this.#book = undefined
    this.#index = -1
    this.#before = undefined
    this.#resizeObserver.disconnect()
    this.#input.destroy()
    this.#stage.remove()
    for (const property of ['touch-action', 'background']) this.#container.style.removeProperty(property) // set by the viewer
    this.#end()
  }

  // ---- What kind of book, and which way it goes

  /** The book is a fixed-layout one: every section is a page. */
  get #fixed(): boolean {
    return this.#book?.metadata.layout === 'pre-paginated'
  }

  /** Pages progress to the left. */
  get #rtl(): boolean {
    const { direction, writingMode } = this.#options
    const book = this.#book?.metadata.direction
    if (this.#fixed) return (direction === 'auto' ? book : direction) === 'rtl'
    // Vertical lines go to the left. So do the horizontal pages of a book that goes to the left (a
    // cover or a colophon among vertical text), unless horizontal text is what the reader asked for.
    return this.#pagination.writingMode === 'vertical-rl' || (writingMode === 'auto' && book === 'rtl')
  }

  /** Fixed layout: the pages (as indices of sections) shown together, in reading order. */
  #spreads(): number[][] {
    const { width, height } = this.#stage.getBoundingClientRect()
    return pairPages(this.#book!.sections, this.#rtl ? 'rtl' : 'ltr', twoPages(width, height, this.#options.spread))
  }

  /** The sections shown together with the one at `index`: in a fixed-layout book, the pages of its spread. */
  #shownWith(index: number): number[] {
    return (this.#fixed && this.#spreads().find((spread) => spread.includes(index))) || [index]
  }

  /** The section that a page turn past what is shown leads to, if there is one. */
  #neighbor(step: 1 | -1): number | undefined {
    const { sections } = this.#book!
    if (this.#fixed) {
      const spreads = this.#spreads()
      const [from, to] = [this.#index, this.#shown[this.#shown.length - 1]]
      return (step > 0 ? spreads.find((s) => s[0] > to) : spreads.findLast((s) => s[s.length - 1] < from))?.[0]
    }
    let index = this.#index + step
    while (sections[index] && !sections[index].linear) index += step
    return sections[index] ? index : undefined
  }

  // ---- Frames

  /** The frame of the section; in a fixed-layout book, of the first page. */
  get #frame(): HTMLIFrameElement {
    return this.#frames[0]
  }

  /**
   * A frame in its slot: the slot takes the room in the layout, so that the frame can be scaled
   * inside it. Out of sight until it is styled: a document is loaded there while the page before
   * it stays on the screen.
   */
  #createFrame(): HTMLIFrameElement {
    const iframe = this.#container.ownerDocument.createElement('iframe')
    iframe.title = this.#book?.metadata.title ?? '' // names the frame for screen readers
    // allow-same-origin: the viewer styles the document and listens to its events.
    // allow-scripts: WebKit does not fire our event listeners without it. The book's own
    // scripts are still blocked by the CSP that Book inserts into every document.
    iframe.sandbox.add('allow-same-origin', 'allow-scripts')
    const slot = this.#container.ownerDocument.createElement('div')
    slot.append(iframe)
    this.#stage.append(slot)
    this.#styleFrame(iframe, 'position:absolute;inset:0;visibility:hidden', FILL)
    return iframe
  }

  #styleFrame(iframe: HTMLIFrameElement, slot: string, frame: string): void {
    iframe.parentElement!.style.cssText = `flex:none;overflow:hidden;${slot}`
    iframe.style.cssText = `display:block;border:0;${frame}`
  }

  #loadFrame(iframe: HTMLIFrameElement, url: string): Promise<Document> {
    return new Promise((resolve, reject) => {
      let [loaded, left] = [false, false]
      const leave = () => {
        if (left) return
        left = true
        iframe.src = 'about:blank'
        if (this.#frames.includes(iframe)) this.#emptied = true
        this.dispatchEvent(new CustomEvent('error', { detail: { error: new Error('The book tried to leave its page') } }))
      }
      iframe.addEventListener('load', async () => {
        let doc: Document | null = null
        try {
          doc = iframe.contentDocument
        } catch {} // WebKit throws for a page that is not ours to read: the same as null
        if (loaded) {
          // A frame is loaded once. If it loads again, the book has taken it to another page by a
          // way that is not known (the known ones are closed in book.ts and input.ts): that page is not shown.
          if (doc?.URL !== 'about:blank') leave()
        } else if (!doc) {
          // An error page of the browser in the place of the document: see #blocked.
          reject(new Error(BLOCKED))
        } else if (doc.URL !== 'about:blank') {
          loaded = true
          // Also when that page does not finish loading (and so does not fire "load"): the document
          // of the book is left as soon as the other one comes. (Not when the frame is taken out of the
          // page, nor when the host page goes into the back/forward cache.)
          doc.defaultView!.addEventListener('pagehide', (e) => e.persisted || setTimeout(() => iframe.isConnected && leave()))
          await doc.fonts.ready
          resolve(doc)
        }
      })
      iframe.src = url
    })
  }

  /**
   * Rejects when the Content-Security-Policy of the host page stops a frame of the book, until
   * `stop` is called. Such a frame never loads, and the wait for it would not end: the site could
   * not tell its user. What the browsers do differs. All three tell the host document of a frame
   * stopped by frame-src (only the scheme of its URL, so not of which frame: any that is being
   * waited for is taken to be meant), and Firefox does nothing else. Chromium also loads a page
   * that cannot be read; so does WebKit for frame-ancestors, which it applies to the frames of the
   * book too, without telling the host (see #loadFrame).
   */
  #blocked(): { promise: Promise<never>; stop: () => void } {
    const host = this.#container.ownerDocument
    let onViolation!: (e: SecurityPolicyViolationEvent) => void
    const promise = new Promise<never>((_, reject) => {
      onViolation = (e) => e.effectiveDirective === 'frame-src' && e.blockedURI.startsWith('blob') && reject(new Error(BLOCKED))
    })
    host.addEventListener('securitypolicyviolation', onViolation)
    return { promise, stop: () => host.removeEventListener('securitypolicyviolation', onViolation) }
  }

  /** The area of the page(s), without the empty sides. */
  #pagesRect(): { left: number; right: number } {
    const rects = this.#frames.map((frame) => frame.parentElement!.getBoundingClientRect())
    return { left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)) }
  }

  // ---- Navigation

  async #turn(step: 1 | -1): Promise<void> {
    if (!this.#book || this.#busy || this.#index < 0 || this.#pending) return
    const page = this.#page + step
    if (page >= 0 && page < this.#pagination.pages) {
      // A navigation like any other: one asked for earlier, and still loading (a later one has failed), gives up.
      this.#committed = ++this.#navigation
      return this.#showPage(page)
    }
    const index = this.#neighbor(step)
    if (index !== undefined) return this.#display(index, { progress: step > 0 ? 0 : 1 })
    this.dispatchEvent(new Event(step > 0 ? 'bookend' : 'bookstart'))
  }

  /** Shows the page that `fraction` of the whole book falls on: the reverse of the fraction of the relocate event. */
  async #seek(fraction: number): Promise<void> {
    const sizes = this.#sizes()
    const part = Math.min(Math.max(fraction, 0), 1)
    // A page ends at (page + 1) / pages; the small amounts make up for rounding errors, which
    // would lead to the page after the one that reported the fraction.
    // The section that this much of the book (in bytes) ends in, and how far into it.
    const total = sizes.reduce((a, b) => a + b, 0)
    let rest = part * total
    let index = 0
    // (Sections that count for nothing are passed over: the start of the book is its first page in the reading order.)
    while (index < sizes.length - 1 && (rest > sizes[index] + total * 1e-9 || !sizes[index])) rest -= sizes[index++]
    await this.#display(index, { reach: sizes[index] ? rest / sizes[index] : 0 })
  }

  /**
   * The sizes of the sections as they count for the progress through the book: nothing for those
   * outside of the reading order (linear="no"), and in a fixed-layout book, the same for every page.
   */
  #sizes(): number[] {
    return (this.#book?.sections ?? []).map((section) => (!section.linear ? 0 : this.#fixed ? 1 : section.size))
  }

  /** Shows a section, at a place in it. Does nothing if there is no such section. */
  async #display(index: number, place: Place): Promise<void> {
    const book = this.#book
    if (book?.sections[index]) await (this.#latest = this.#navigate(book, index, place, ++this.#navigation))
  }

  async #navigate(book: Book, index: number, place: Place, navigation: number): Promise<void> {
    if (navigation === this.#navigation) this.#busy = true
    try {
      // First, while nothing has changed yet: if this throws, the current page, or another
      // navigation that is under way, stays as it is.
      const indices = this.#shownWith(index)
      const shown = !this.#emptied && indices.join() === this.#shown.join() // an emptied frame is loaded anew
      const urls = shown ? [] : await Promise.all(indices.map((i) => book.getUrl(book.sections[i].href))).catch((error) => error as Error)
      // A navigation started after this one has changed the page already (or another book was
      // opened, or the viewer destroyed): the one asked for last wins, not the one ready last.
      if (navigation < this.#committed) return
      if (urls instanceof Error) throw urls
      this.#committed = navigation
      if (!shown) {
        // Loaded in frames of their own, out of sight, and put in the place of the page shown only
        // when ready: the screen does not go blank in between (in manga, at every page turn).
        const frames = urls.map(() => this.#createFrame())
        // Frames taken out of the page by destroy() never load: the wait ends with it.
        const blocked = this.#blocked()
        const docs = await Promise.race([Promise.all(frames.map((frame, i) => this.#loadFrame(frame, urls[i]))), this.#destroyed, blocked.promise])
          .catch((error: unknown) => {
            for (const frame of frames) frame.parentElement!.remove() // not left behind, out of sight: the page before stays
            throw error
          })
          .finally(blocked.stop)
        const superseded = this.#committed !== navigation // by a newer navigation, or by destroy()
        // The room for a spread, or the option for it, may have changed while the pages were loading.
        const outdated = !superseded && this.#shownWith(index).join() !== indices.join()
        for (const frame of superseded || outdated ? frames : this.#frames) frame.parentElement!.remove()
        if (superseded || !docs) return
        // Still the same navigation: as a new one, it would take the place of those asked for meanwhile.
        if (outdated) return await this.#navigate(book, index, place, navigation)
        this.#frames = frames
        this.#emptied = false
        this.#index = indices[0]
        this.#shown = indices
        this.#before = undefined
        // Kept until the page is shown (by #place): a listener of the sectionload event may open
        // another book, and if that fails, this one goes on at its place.
        this.#pending = place
        for (const [i, doc] of docs.entries()) if (this.#frames === frames && this.#book) this.#setup(doc, indices[i])
        // A listener of the sectionload event may have moved on by itself, or destroyed the viewer.
        if (this.#committed !== navigation) return
      }
      this.#place(place)
      // Likewise for the relocate event.
      if (this.#committed !== navigation) return
      // What the next page turn leads to is made ready ahead of time (its files are unpacked).
      const next = this.#neighbor(1)
      for (const i of next === undefined ? [] : this.#shownWith(next)) book.getUrl(book.sections[i].href).catch(() => {})
    } finally {
      // Only the latest one: a navigation that never finishes (a file that cannot be read to its
      // end) must not block page turns for good, once a later navigation has shown a page.
      if (navigation === this.#navigation) this.#busy = false
    }
  }

  /**
   * Lays out the section shown, and shows the page of it that `place` is on. Text in a hidden
   * container (it has no size) cannot be split into pages: the place is kept until it is shown.
   */
  #place(place: Place): void {
    const { width, height } = this.#stage.getBoundingClientRect()
    this.#layout()
    this.#pending = this.#fixed || (width && height) ? undefined : place
    if (this.#pending) return
    const { progress = 0, reach, fragment } = place
    const target = !this.#fixed && fragment ? this.#frame.contentDocument!.getElementById(fragment) : null
    const { pages } = this.#pagination
    // A page ends at (page + 1) / pages of the section; the small amount is for rounding errors.
    const page = reach === undefined ? Math.round(progress * pages) : Math.ceil(reach * pages - 1e-6) - 1
    this.#showPage(target ? pageOf(this.#frame.contentDocument!, this.#pagination, target) : page)
  }

  /** Prepares a document that has been loaded into a frame. */
  #setup(doc: Document, index: number): void {
    const style = doc.createElement('style')
    ;(doc.head ?? doc.documentElement).append(style)
    if (this.#fixed) {
      // A fixed-layout page is shown as it is. Only what a page larger than its declared size, and
      // double taps, would do is stopped (see reflow.ts for touch-action).
      style.textContent = 'html { overflow: hidden !important; touch-action: manipulation !important; }'
    } else {
      this.#style = style
      this.#bookWritingMode = '' // read at the first layout (see #layout)
      doc.addEventListener('scroll', this.#onScroll)
      prepare(doc)
    }
    this.#input.attach(doc)
    this.dispatchEvent(new CustomEvent('sectionload', { detail: { index, doc } }))
  }

  #followLink(link: string, doc: Document): void {
    const href = link.trim() // as browsers read it: white space around a URL is not part of it
    // Relative to the section that the link is in: of a spread, that may be the second page.
    const from = this.#shown[this.#frames.findIndex((frame) => frame.contentDocument === doc)] ?? this.#index
    const target = resolvePath(href, this.#book!.sections[from].href)
    if (target) {
      this.goTo(target).catch((error: unknown) => this.dispatchEvent(new CustomEvent('error', { detail: { error } })))
      return
    }
    // As the browser reads it ("http:\\host", "HTTP://", line breaks inside): what the app is given
    // to check is where the link leads. A URL that is not one leads nowhere.
    // (Not URL.canParse(), which Safari 16.4 does not have.)
    let url: URL | undefined
    try {
      url = new URL(href)
    } catch {}
    // Only web and mail links: a javascript: URL would run with the host page's origin.
    if (url && ['http:', 'https:', 'mailto:'].includes(url.protocol) && this.dispatchEvent(new CustomEvent('link', { detail: { href: url.href }, cancelable: true }))) {
      this.#container.ownerDocument.defaultView!.open(url.href, '_blank', 'noopener')
    }
  }

  // ---- Layout and pages

  /** Fits what is shown to the container and the options. */
  #layout(): void {
    if (this.#fixed) {
      // A frame keeps the size of its page, which is what the page is laid out for, and is scaled as a whole.
      const sizes = this.#frames.map((frame) => pageSize(frame.contentDocument!))
      const { width, height } = this.#stage.getBoundingClientRect()
      const scale = fitScale(sizes, width, height)
      this.#frames.forEach((frame, i) => {
        const [w, h] = sizes[i]
        // The second page of a spread goes a pixel over the first. Their sizes are seldom whole
        // pixels, and the background of the viewer would show between them as a hairline.
        const overlap = i ? `;margin-${this.#rtl ? 'right' : 'left'}:-1px` : ''
        this.#styleFrame(frame, `width:${w * scale}px;height:${h * scale}px${overlap}`, `width:${w}px;height:${h}px;transform:scale(${scale});transform-origin:0 0`)
      })
      this.#stage.style.flexDirection = this.#rtl ? 'row-reverse' : 'row' // the first page on the right for "rtl"
      this.#pagination = ONE_PAGE
      return
    }
    const doc = this.#frame.contentDocument
    if (!doc || !this.#style) return
    if (!this.#bookWritingMode) {
      // What the book says, without our rules. Firefox has no computed style for a document in a
      // hidden frame, and gives "": it is read again at the next layout, when the frame is shown.
      this.#style.textContent = ''
      this.#bookWritingMode = doc.defaultView!.getComputedStyle(doc.body ?? doc.documentElement).writingMode
      if (this.#bookWritingMode) keepBookStyles(doc)
    }
    const { maxWidth } = this.#options
    this.#styleFrame(this.#frame, `${FILL};max-width:${maxWidth > 0 ? `${maxWidth}px` : 'none'}`, FILL)
    this.#stage.style.flexDirection = ''
    const { width, height } = this.#frame.getBoundingClientRect()
    this.#pagination = paginate(doc, this.#style, width, height, this.#bookWritingMode, this.#options)
  }

  /** The container or the options have changed. */
  #relayout(): void {
    const { width, height } = this.#stage.getBoundingClientRect()
    // Nothing is shown yet. Or the container is hidden (it has no size): there is nothing to lay
    // out, and the position must not be lost; this is called again when it is shown.
    // Nor is there after the book has taken the frame elsewhere: the position is kept as well.
    if (this.#index < 0 || !width || !height || this.#emptied) return
    if (this.#pending) return this.#place(this.#pending) // shown while the container was hidden: laid out only now
    if (this.#fixed) {
      if (this.#shownWith(this.#index).join() === this.#shown.join()) {
        this.#layout() // scaled anew
        this.#setPage(0)
      } else {
        // The room for a spread has changed: the same page again, with or without its neighbor.
        this.#display(this.#index, {}).catch((error: unknown) => this.dispatchEvent(new CustomEvent('error', { detail: { error } })))
      }
      return
    }
    // The text at the start of the page is found again after the layout: the same share of the
    // section would be a different place. Kept through a series of re-layouts (font size up, up,
    // down, ...), so that they don't drift.
    const doc = this.#frame.contentDocument!
    // Back to the page first: while the container was hidden, the browser may have scrolled the document to its start.
    scrollToPage(doc, this.#pagination, this.#page)
    const anchor = this.#anchor ?? firstText(doc, this.#pagination, this.#page)
    const progress = this.#page / this.#pagination.pages
    const navigation = this.#committed
    this.#layout()
    this.#showPage(anchor ? pageOf(doc, this.#pagination, anchor) : Math.round(progress * this.#pagination.pages))
    // Unless a listener of the relocate event has moved on to another page.
    if (this.#committed === navigation) this.#anchor = anchor
  }

  #showPage(page: number): void {
    // `|| 0`: a page that is not a number (from a position that is not one) is the first page.
    const shown = Math.min(Math.max(page || 0, 0), this.#pagination.pages - 1)
    if (!this.#fixed) scrollToPage(this.#frame.contentDocument!, this.#pagination, shown)
    this.#setPage(shown)
  }

  /**
   * The browser scrolls the page by itself for find in page, for the focus moving to a link, and
   * for a selection dragged over the edge. Its position is left alone, as what it shows must stay
   * visible; the page number follows, so that the next page turn continues from there.
   */
  #onScroll = (e: Event): void => {
    const doc = e.currentTarget as Document
    // Not while the container is hidden: the browser then scrolls the document to its start, which is not a move.
    if (this.#index < 0 || doc !== this.#frame.contentDocument || !this.#stage.offsetWidth) return
    // Nor when the frame has another size than the pages: they are about to be laid out anew (see
    // #relayout). In a window that has grown, the browser cannot scroll as far any more, and has
    // gone back from the last page by itself.
    const { width, height } = this.#frame.getBoundingClientRect()
    if (Math.floor(this.#pagination.vertical ? height : width) !== this.#pagination.pageSize) return
    const page = scrolledPage(doc, this.#pagination)
    // Not a page that is not there: in a document with dir="rtl", the browser scrolls it to the left of its start.
    if (page !== this.#page && page >= 0 && page < this.#pagination.pages) this.#setPage(page)
  }

  #setPage(page: number): void {
    this.#anchor = undefined
    this.#page = page
    const sizes = this.#sizes()
    const { pages } = this.#pagination
    const total = sizes.reduce((a, b) => a + b, 0) || 1
    // The sections up to the last one on the screen, and of that one (a page of a fixed-layout book
    // is a section of one page) up to the end of the page.
    const last = this.#shown[this.#shown.length - 1]
    const before = sizes.slice(0, last).reduce((a, b) => a + b, 0)
    const fraction = (before + (sizes[last] * (page + 1)) / pages) / total
    const detail: RelocateDetail = { ...this.location!, page, pages, fraction, rtl: this.#rtl, indices: [...this.#shown] }
    this.dispatchEvent(new CustomEvent('relocate', { detail }))
  }
}
