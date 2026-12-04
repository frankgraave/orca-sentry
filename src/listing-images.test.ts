// The images the orca.dev directory shows (#82): the manifest's cover and screenshots exist and meet
// the directory's sizes, from the manifest schema (`cover`, `screenshots`).
import { existsSync, readFileSync, statSync } from 'node:fs'
import { assert, test } from 'orca/testing'

const root = new URL('../', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('orca-plugin.json', root), 'utf8')) as {
  cover?: { path: string; alt: string }
  screenshots?: { path: string; alt: string; caption?: string }[]
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Width and height from a PNG's IHDR chunk, which always comes first. */
function pngSize(path: string): { width: number; height: number } {
  assert.ok(existsSync(new URL(path, root)), `${path} exists`)
  const bytes = readFileSync(new URL(path, root))
  assert.ok(bytes.subarray(0, 8).equals(PNG_SIGNATURE), `${path} is a PNG`)
  assert.equal(bytes.subarray(12, 16).toString('latin1'), 'IHDR', `${path} starts with its IHDR chunk`)
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}
const kb = (path: string) => statSync(new URL(path, root)).size / 1024

test('the cover is a 16:10 PNG of at least 800×500 and at most 1024 KB', () => {
  assert.ok(manifest.cover, 'orca-plugin.json has a cover')
  assert.ok(manifest.cover.alt.trim() !== '', 'the cover has alt text')
  const { width, height } = pngSize(manifest.cover.path)
  assert.ok(width >= 800 && height >= 500, `${manifest.cover.path} is ${width}×${height}`)
  assert.equal(width * 10, height * 16, `${manifest.cover.path} is 16:10`)
  assert.ok(kb(manifest.cover.path) <= 1024, `${manifest.cover.path} is ${Math.round(kb(manifest.cover.path))} KB`)
})

test('one to six screenshots, each a PNG of at least 1280×800 and at most 1536 KB, 8 MB in all', () => {
  const shots = manifest.screenshots ?? []
  assert.ok(shots.length >= 1 && shots.length <= 6, `${shots.length} screenshots`)
  for (const shot of shots) {
    const { width, height } = pngSize(shot.path)
    assert.ok(width >= 1280 && height >= 800, `${shot.path} is ${width}×${height}`)
    assert.ok(kb(shot.path) <= 1536, `${shot.path} is ${Math.round(kb(shot.path))} KB`)
    assert.ok(shot.alt.trim() !== '', `${shot.path} has alt text`)
  }
  const total = [manifest.cover?.path, ...shots.map((shot) => shot.path)].filter((path) => path !== undefined).reduce((sum, path) => sum + kb(path), 0)
  assert.ok(total <= 8 * 1024, `the images are ${Math.round(total)} KB in all`)
})
