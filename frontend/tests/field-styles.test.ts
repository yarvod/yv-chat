import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const appRoot = resolve(process.cwd(), 'app')
const css = readFileSync(join(appRoot, 'assets/main.css'), 'utf8')

function searchFields(): { file: string, tag: string }[] {
  return readdirSync(appRoot, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.vue'))
    .flatMap((file) => {
      const source = readFileSync(join(appRoot, file), 'utf8')
      return [...source.matchAll(/<input\b(?:"[^"]*"|[^">])*>/g)]
        .map(match => ({ file, tag: match[0] }))
        .filter(field => field.tag.includes('type="search"'))
    })
}

describe('text fields', () => {
  it('show focus with one frame of our own, not a second generic outline', () => {
    const generic = css.indexOf('\n:focus-visible {')
    const fields = css.indexOf('textarea:focus-visible { outline-color: transparent; }')
    expect(generic).toBeGreaterThan(-1)
    expect(fields).toBeGreaterThan(generic)
    // Checkboxes, radios and sliders have no frame, so they keep the outline.
    expect(css).toContain('input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"]):focus-visible')
  })

  it('keep the frame on the wrapper of a composite field', () => {
    for (const wrapper of ['.conversation-search', '.chat-search', '.people-picker__field']) {
      expect(css).toContain(`${wrapper} > input`)
      expect(css).toContain(`${wrapper}:has(> input:focus)`)
    }
  })

  it('do not look like a login to password managers when they are a search', () => {
    const fields = searchFields()
    expect(fields.length).toBeGreaterThanOrEqual(4)
    for (const { file, tag } of fields) {
      // Safari ignores autocomplete="off" and guesses from the wording around the field.
      expect(tag, file).toContain('autocomplete="off"')
      expect(tag, file).toMatch(/\b(?:name|id)="[^"]*search[^"]*"/)
      expect(tag, file).not.toMatch(/username|login|логин|имя|имени|пользовател/i)
    }
  })
})
