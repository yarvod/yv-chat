import { expect, it } from 'vitest'

import { countLabel } from '../app/presentation/plural'

it('picks the Russian form for a count', () => {
  const label = (count: number): string => countLabel(count, 'файл', 'файла', 'файлов')
  expect([0, 1, 3, 5, 12, 21, 24].map(label)).toEqual([
    '0 файлов', '1 файл', '3 файла', '5 файлов', '12 файлов', '21 файл', '24 файла',
  ])
})
