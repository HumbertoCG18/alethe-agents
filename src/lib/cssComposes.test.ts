import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import { expect, it } from 'vitest'

const SRC = resolve(__dirname, '..')
const COMPOSES = /composes:\s*([\w\s-]+?)(?:\s+from\s+(['"])([^'"]+)\2)?\s*;/g

const cssOf = (path: string) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

// The build says nothing about a class that is not there: the element just loses its layout.
it('composes only classes that exist', () => {
  const missing: string[] = []
  const sheets = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.module.css'))
    .map((name) => join(SRC, name))
  for (const sheet of sheets) {
    const css = cssOf(sheet)
    for (const [, names, , from] of css.matchAll(COMPOSES)) {
      // Without the quoted paths, where `Field.module.css` would read as a class.
      const source = (from ? cssOf(resolve(dirname(sheet), from)) : css).replace(/(['"]).*?\1/g, '')
      for (const name of names.split(/\s+/)) {
        if (new RegExp(`\\.${name}(?![\\w-])`).test(source)) continue
        missing.push(`${relative(SRC, sheet)}: ${name}${from ? ` from ${from}` : ''}`)
      }
    }
  }
  expect(sheets.length).toBeGreaterThan(0)
  expect(missing).toEqual([])
})
