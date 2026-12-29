import { z } from 'zod'
import { part } from '../format.js'

const PAGE_CHARACTERS = 20_000

export const docsTools = ({ docs }) => [
  {
    name: 'search_docs',
    title: 'Search the Atveno docs',
    description:
      'Search the official Atveno documentation: network parameters, consensus (PoDW, TensynHash), mining, running a node, contract development and JSON-RPC methods. Returns the best matching sections with links. Search in English. Use read_doc for the whole page.',
    inputSchema: z.object({
      query: z.string().min(2).max(200).describe('Words to look for, in English'),
      limit: z.number().int().min(1).max(10).default(5).describe('How many sections to return'),
    }),
    async handler({ query, limit }) {
      const found = await docs.search(query, limit)
      if (!found.length) return `Nothing in the docs matches ${JSON.stringify(query)}. Try other words. Index: ${docs.url}/llms.txt`
      return found
        .map(({ page, heading, path, anchor, excerpt }) => {
          const title = heading ? `${page} > ${heading}` : page
          return `## ${title}\n${docs.url}${path}${anchor ? `#${anchor}` : ''}\n\n${excerpt}`
        })
        .join('\n\n')
    },
  },
  {
    name: 'read_doc',
    title: 'Read an Atveno docs page',
    description: 'Read one page of the official Atveno documentation as Markdown. Take the path from search_docs.',
    inputSchema: z.object({
      page: z.string().min(1).max(300).describe('A docs URL or path, such as "/en/build/contracts"'),
      language: z.enum(['en', 'zh']).optional().describe('Defaults to the language in the path, or English'),
      offset: z.number().int().min(0).default(0).describe('Where to continue in a long page'),
    }),
    async handler({ page, language, offset }) {
      const parts = page.replace(docs.url, '').split(/[?#]/)[0].split('/').filter(Boolean)
      const inPath = parts[0] === 'en' || parts[0] === 'zh' ? parts.shift() : undefined
      const path = parts.join('/')
      if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(path)) throw new Error(`${JSON.stringify(page)} is not a docs page. Use a path from search_docs.`)
      const chosen = language ?? inPath ?? 'en'
      const text = await docs.page(path, chosen)
      if (text === null) throw new Error(`The docs have no page at /${chosen}/${path}. Use search_docs to find it.`)
      return `Source: ${docs.url}/${chosen}/${path}\n\n${part(text, offset, PAGE_CHARACTERS)}`
    },
  },
]
