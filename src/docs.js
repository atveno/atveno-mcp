import { fetchText } from './fetch.js'

const MAX_AGE_MS = 60 * 60 * 1000
const MAX_PAGES = 400

// Splits llms-full.txt into the sections that search works on. Every page starts with "# Title (/en/path)".
// The file also holds the translations; only the English pages are searched.
export function parseSections(text) {
  const sections = []
  let page
  let section
  let inCode = false
  const open = (heading, anchor) => {
    section = { page: page.title, path: page.path, heading, anchor, lines: [] }
    sections.push(section)
  }
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inCode = !inCode
    const start = !inCode && line.match(/^# (.+) \((\/[^\s)]*)\)$/)
    const heading = !inCode && page && line.match(/^#{2,4} (.+?)(?: \[#([^\]]+)\])?$/)
    if (start) {
      page = { title: start[1], path: start[2] }
      open('', '')
    } else if (heading) {
      open(heading[1], heading[2] ?? '')
    } else if (section) {
      section.lines.push(line)
    }
  }
  return sections
    .map(({ lines, ...rest }) => ({ ...rest, text: lines.join('\n').trim() }))
    .filter(({ path, text, heading }) => path.startsWith('/en') && (text || heading))
}

const words = (text) => text.toLowerCase().match(/[a-z0-9_]+/g) ?? []

// "transactions" and "transaction" should find each other.
const stem = (word) => (word.length > 4 ? word.replace(/(ies|es|s|ing|ed)$/, (end) => (end === 'ies' ? 'y' : '')) : word)

// BM25 over the sections, with titles and headings counted several times.
export function createIndex(sections) {
  const documents = sections.map((section) => {
    const counts = new Map()
    const add = (text, times) => {
      for (const word of words(text)) counts.set(stem(word), (counts.get(stem(word)) ?? 0) + times)
    }
    add(section.page, 4)
    add(section.heading, 5)
    add(section.path.replace(/[/-]/g, ' '), 2)
    add(section.text, 1)
    return { section, counts, length: [...counts.values()].reduce((sum, count) => sum + count, 0) }
  })
  const average = documents.reduce((sum, { length }) => sum + length, 0) / (documents.length || 1)

  return function search(query, limit) {
    const terms = [...new Set(words(query).map(stem))]
    const scored = documents.map((document) => ({ section: document.section, score: 0, document }))
    for (const term of terms) {
      const matching = documents.filter(({ counts }) => counts.has(term)).length
      if (!matching) continue
      const rarity = Math.log(1 + (documents.length - matching + 0.5) / (matching + 0.5))
      for (const entry of scored) {
        const count = entry.document.counts.get(term) ?? 0
        const norm = count + 1.2 * (0.25 + (0.75 * entry.document.length) / average)
        entry.score += (rarity * count * 2.2) / norm
      }
    }
    return scored
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ section }) => ({ ...section, excerpt: excerpt(section.text, terms) }))
  }
}

// The part of a section around the first line that contains a search term.
function excerpt(text, terms, length = 500) {
  if (text.length <= length) return text
  const lines = text.split('\n')
  let best = 0
  let most = 0
  lines.forEach((line, index) => {
    const found = new Set(words(line).map(stem).filter((word) => terms.includes(word))).size
    if (found > most) [best, most] = [index, found]
  })
  const start = lines.slice(0, best).join('\n').length + (best ? 1 : 0)
  return `${start ? '… ' : ''}${text.slice(start, start + length).trimEnd()} …`
}

export function createDocs({ url }) {
  const cache = new Map()

  async function cached(path) {
    const hit = cache.get(path)
    if (hit && Date.now() - hit.time < MAX_AGE_MS) return hit.value
    const { status, text } = await fetchText('The docs site', url + path)
    if (status !== 200 && status !== 404) throw new Error(`The docs site answered with HTTP ${status}. Try again later.`)
    const value = status === 404 ? null : text
    if (cache.size >= MAX_PAGES) cache.delete(cache.keys().next().value)
    cache.set(path, { time: Date.now(), value })
    return value
  }

  let index
  async function search(query, limit) {
    const text = await cached('/llms-full.txt')
    if (!text) throw new Error('The docs index is not available right now. Try again later.')
    if (index?.text !== text) index = { text, search: createIndex(parseSections(text)) }
    return index.search(query, limit)
  }

  const page = (path, language) => cached(`/${language}/llms.mdx/${path}/content.md`)

  return { search, page, url }
}
