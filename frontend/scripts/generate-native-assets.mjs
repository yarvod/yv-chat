import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

import sharp from 'sharp'

const root = resolve(import.meta.dirname, '..')
const icon = resolve(root, 'design/brand/yv-chat-icon-master.png')
const symbol = resolve(root, 'design/brand/yv-chat-symbol.svg')
const android = resolve(root, 'android/app/src/main/res')
const ios = resolve(root, 'ios/App/App/Assets.xcassets')
const midnight = '#07111f'

const androidDensities = {
  mdpi: { icon: 48, foreground: 108, splash: 288 },
  hdpi: { icon: 72, foreground: 162, splash: 432 },
  xhdpi: { icon: 96, foreground: 216, splash: 576 },
  xxhdpi: { icon: 144, foreground: 324, splash: 864 },
  xxxhdpi: { icon: 192, foreground: 432, splash: 1152 },
}

async function brandedIcon(size, output) {
  await sharp(icon).resize(size, size).png({ compressionLevel: 9 }).toFile(output)
}

async function transparentSymbol(size, output) {
  await sharp(symbol, { density: 1024 })
    .resize(Math.round(size * 0.62), Math.round(size * 0.62), { fit: 'contain' })
    .extend({
      top: Math.floor(size * 0.19),
      bottom: Math.ceil(size * 0.19),
      left: Math.floor(size * 0.19),
      right: Math.ceil(size * 0.19),
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toFile(output)
}

// Android 12+ draws the splash icon on a 288dp canvas and masks it with a 192dp circle.
async function splashMark(size, output) {
  const mark = await sharp(symbol, { density: 1024 })
    .resize(Math.round(size * 0.5), Math.round(size * 0.5), { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer()
  await sharp({
    create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite([{ input: mark, gravity: 'center' }]).png({ compressionLevel: 9 }).toFile(output)
}

async function splash(size, output) {
  const mark = await sharp(symbol, { density: 1024 })
    .resize(Math.round(size * 0.28), Math.round(size * 0.28), { fit: 'contain' })
    .png()
    .toBuffer()
  await sharp({
    create: { width: size, height: size, channels: 4, background: midnight },
  }).composite([{ input: mark, gravity: 'center' }]).png({ compressionLevel: 9 }).toFile(output)
}

for (const [density, sizes] of Object.entries(androidDensities)) {
  const directory = resolve(android, `mipmap-${density}`)
  await Promise.all([
    brandedIcon(sizes.icon, resolve(directory, 'ic_launcher.png')),
    brandedIcon(sizes.icon, resolve(directory, 'ic_launcher_round.png')),
    transparentSymbol(sizes.foreground, resolve(directory, 'ic_launcher_foreground.png')),
    mkdir(resolve(android, `drawable-${density}`), { recursive: true })
      .then(() => splashMark(sizes.splash, resolve(android, `drawable-${density}`, 'splash_mark.png'))),
  ])
}

await brandedIcon(
  1024,
  resolve(ios, 'AppIcon.appiconset/AppIcon-512@2x.png'),
)

await Promise.all([
  'splash-2732x2732.png',
  'splash-2732x2732-1.png',
  'splash-2732x2732-2.png',
].map(name => splash(2732, resolve(ios, 'Splash.imageset', name))))
