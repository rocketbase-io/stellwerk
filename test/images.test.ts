import { expect, it } from 'vitest'
import { isImagePath } from '../src/shared/images'

it('erkennt Bilddateien an der Endung', () => {
  expect(['a/b.PNG', 'x.webp', 'fav.ico'].every(isImagePath)).toBe(true)
  expect(['png', 'a.png/b', 'a.ts', 'constructor', 'x.constructor'].some(isImagePath)).toBe(false)
})
