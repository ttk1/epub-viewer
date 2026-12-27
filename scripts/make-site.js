// Puts together the demo site in site/ (published to GitHub Pages by .github/workflows/deploy.yml):
// the standalone app, the built JS, and two sample books. Run after `npm run build` and
// `npm run samples`. The paths are those of the repository, so the app is used as it is.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'

const INDEX = `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>epub-viewer デモ</title>
    <style>
      :root { color-scheme: light dark; } /* dark where the OS is: the colors are those of the browser */
      body { max-width: 34em; margin: 0 auto; padding: 12vh 20px 40px; font: 16px/1.7 system-ui, sans-serif; }
      h1 { margin: 0; font-size: 26px; line-height: 1.3; }
      p { margin: 8px 0 28px; }
      ul { margin: 0 0 28px; padding: 0; border-top: 1px solid rgb(128 128 128 / 0.35); list-style: none; }
      li { border-bottom: 1px solid rgb(128 128 128 / 0.35); }
      li a { display: block; padding: 16px 12px; color: inherit; font-weight: 600; text-decoration: none; }
      li a:hover { background: rgb(128 128 128 / 0.12); }
      li small { display: block; font-size: 14px; font-weight: 400; opacity: 0.8; }
      a:focus-visible { outline: 2px solid; outline-offset: 2px; }
    </style>
  </head>
  <body>
    <h1>epub-viewer</h1>
    <p>ブラウザで動く EPUB ビューアのデモです。</p>
    <ul>
      <li><a href="app/?url=../samples/novel.epub">縦書きの小説<small>ルビ、傍点、縦中横、目次、挿絵</small></a></li>
      <li><a href="app/?url=../samples/fixed.epub">漫画<small>固定レイアウト、右開きの見開き</small></a></li>
      <li><a href="app/">手元の EPUB を開く<small>ブラウザの中だけで読み、どこにも送信しません</small></a></li>
    </ul>
    <a href="https://github.com/ttk1/epub-viewer">使い方とソース（GitHub）</a>
  </body>
</html>
`

rmSync('site', { recursive: true, force: true })
mkdirSync('site/samples', { recursive: true })
cpSync('app', 'site/app', { recursive: true, filter: (path) => !path.endsWith('.ts') })
// Only what the browser loads: not the type declarations, nor the source maps.
for (const dir of ['app', 'src']) cpSync(`dist/${dir}`, `site/dist/${dir}`, { recursive: true, filter: (path) => !/\.(d\.ts|map)$/.test(path) })
// The samples that show what the viewer is for; not the one with broken and hostile content, which is for the tests.
for (const name of ['novel', 'fixed']) cpSync(`samples/${name}.epub`, `site/samples/${name}.epub`)
writeFileSync('site/index.html', INDEX)
console.log('Generated site/')
