import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const zipEnd = Buffer.from('504b0506', 'hex')
const chunkSize = 1024 * 1024
let bundled

async function bundledIcons() {
  if (!process.env.MAGPIE_EXE || !globalThis.Bun?.Archive) return new Map()
  const executable = Bun.file(process.env.MAGPIE_EXE)
  for (let end = executable.size; end > 0; end -= chunkSize) {
    const start = Math.max(0, end - chunkSize)
    const block = Buffer.from(await executable.slice(start, end + 21).arrayBuffer())
    let offset = block.lastIndexOf(zipEnd, Math.min(block.length - 22, chunkSize - 1))
    while (offset >= 0 && offset + 22 <= block.length) {
      const footer = start + offset
      const directory = footer - block.readUInt32LE(offset + 12)
      const base = directory - block.readUInt32LE(offset + 16)
      if (base >= 0 && base < directory && directory < footer) {
        const prefix = await executable.slice(directory + 46, directory + 53).text()
        if (prefix === 'assets/') {
          const archive = new Bun.Archive(await executable.slice(base, footer + 22).arrayBuffer())
          return archive.files(['assets/icons/*.svg', 'assets/icons/*.png'])
        }
      }
      offset = offset ? block.lastIndexOf(zipEnd, offset - 1) : -1
    }
  }
  return new Map()
}

export async function nativeIcon(name, folder) {
  let bytes, type, mask = false
  const local = /^file:([a-f0-9]{16}\.(svg|png|ico|jpg|webp))$/i.exec(name)
  if (local) {
    bytes = await readFile(join(folder, 'icons', local[1]))
    type = local[2].toLowerCase()
  } else {
    if (!/^[a-z0-9_-]+$/i.test(name) || name === 'generic') return null
    bundled ??= bundledIcons().catch(() => new Map())
    const icons = await bundled
    const path = `assets/icons/${name}`
    type = icons.has(`${path}.png`) ? 'png' : 'svg'
    const icon = icons.get(`${path}.${type}`)
    if (!icon) return null
    bytes = Buffer.from(await icon.arrayBuffer())
    mask = type === 'svg' && !name.endsWith('-color')
  }
  const mime = { svg: 'svg+xml', jpg: 'jpeg', ico: 'x-icon' }[type] || type
  return { src: `data:image/${mime};base64,${bytes.toString('base64')}`, mask }
}
