const rules = new Intl.PluralRules('ru-RU')

/** «1 файл», «3 файла», «12 файлов»: the count with the matching Russian form. */
export function countLabel(count: number, one: string, few: string, many: string): string {
  const form = rules.select(count)
  return `${count} ${form === 'one' ? one : form === 'few' ? few : many}`
}
