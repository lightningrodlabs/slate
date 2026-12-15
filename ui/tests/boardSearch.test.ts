import { describe, expect, it } from 'vitest'
import { elementText, searchBoards, searchHits } from '../src/boardSearch'
import { boardLastModified } from '../src/boardTimes'

const text = (id: string, t: string, extra: any = {}) => ({ id, type: 'text', text: t, originalText: t, containerId: null, isDeleted: false, updated: 0, ...extra })
const frame = (id: string, name: string | null, extra: any = {}) => ({ id, type: 'frame', name, isDeleted: false, updated: 0, ...extra })
const rect = (id: string, extra: any = {}) => ({ id, type: 'rectangle', isDeleted: false, updated: 0, ...extra })

const board = (name: string, elements: Array<any> = []): any => ({
  name,
  props: { bgUrl: '', attachments: [] },
  boundTo: [],
  excalidrawElements: elements,
  excalidrawAppState: {},
  excalidrawFileHashes: {},
})

describe('elementText', () => {
  it('reads free text, bound labels and frame names, and skips deleted and other elements', () => {
    expect(elementText(text('a', 'hi'))).toEqual({ text: 'hi', label: 'Text' })
    expect(elementText(text('a', 'hi', { containerId: 'r' }))).toEqual({ text: 'hi', label: 'Label' })
    expect(elementText(frame('f', 'Plan'))).toEqual({ text: 'Plan', label: 'Frame' })
    expect(elementText(frame('f', null))).toEqual({ text: '', label: 'Frame' })
    expect(elementText(text('a', 'hi', { isDeleted: true }))).toBeUndefined()
    expect(elementText(rect('r'))).toBeUndefined()
  })

  it('prefers originalText over wrapped text', () => {
    expect(elementText(text('a', 'long\nline', { originalText: 'long line' }))!.text).toBe('long line')
  })
})

describe('searchBoards', () => {
  it('returns nothing for an empty filter', () => {
    expect(searchBoards([['a', board('Plan', [text('t', 'plan')])]], '  ', 5)).toEqual([])
  })

  it('finds name matches without matches and canvas text with labels', () => {
    const results = searchBoards([
      ['a', board('Groceries', [text('t1', 'Green apples'), text('t2', 'apple pie', { containerId: 'r' }), frame('f', 'Apple corner'), rect('r')])],
      ['b', board('Apple retro')],
    ], 'APPLE', 5)
    expect(results.map(r => [r.hash, r.inTitle, r.matchCount])).toEqual([['b', true, 0], ['a', false, 3]])
    expect(results[1].matches.map(m => m.label)).toEqual(['Text', 'Label', 'Frame'])
    expect(results[1].matches[0].snippet).toEqual({ before: 'Green ', match: 'apple', after: 's' })
  })

  it('leaves out deleted elements', () => {
    expect(searchBoards([['a', board('x', [text('t', 'gone', { isDeleted: true })])]], 'gone', 5)).toEqual([])
  })
})

describe('searchHits', () => {
  const dna = new Uint8Array([1]) as any
  const h = (n: number) => new Uint8Array([n]) as any
  const options = { limit: 10, maxMatchesPerHit: 5 }

  it('returns [] for an empty query', () => {
    expect(searchHits([[h(1), board('Plan')]], '', options, dna, 'icon')).toEqual([])
  })

  it('leaves out matches and matchCount when only the name matches, and the WAL has no context', () => {
    const [hit] = searchHits([[h(1), board('Plan'), 1000]], 'plan', options, dna, 'icon')
    expect(hit).toEqual({ wal: { hrl: [dna, h(1)] }, assetInfo: { icon_src: 'icon', name: 'Plan' }, lastModified: 1000 })
  })

  it('caps matches at maxMatchesPerHit and sets matchCount', () => {
    const b = board('x', [text('a', 'q1'), text('b', 'q2'), frame('c', 'q3')])
    const [hit] = searchHits([[h(1), b]], 'q', { ...options, maxMatchesPerHit: 2 }, dna, 'icon')
    expect(hit.matches!.map(m => m.snippet.after)).toEqual(['1', '2'])
    expect(hit.matchCount).toBe(3)
    const [all] = searchHits([[h(1), b]], 'q', options, dna, 'icon')
    expect(all.matches!.length).toBe(3)
    expect(all.matchCount).toBeUndefined()
  })

  it('gives a match the time its element was updated', () => {
    const [hit] = searchHits([[h(1), board('x', [text('a', 'zz', { updated: 4242 })])]], 'zz', options, dna, 'icon')
    expect(hit.matches![0].timestamp).toBe(4242)
    expect(hit.lastModified).toBe(4242)
  })

  it('sorts by lastModified, puts hits without a time last, then cuts to limit', () => {
    const boards: any = [
      [h(1), board('zz none')],
      [h(2), board('zz old'), 1000],
      [h(3), board('x', [text('t', 'zz')]), 3000],
      [h(4), board('zz mid'), 2000],
    ]
    const hits = searchHits(boards, 'zz', options, dna, 'icon')
    expect(hits.map(x => [x.assetInfo.name, x.lastModified])).toEqual([['x', 3000], ['zz mid', 2000], ['zz old', 1000], ['zz none', undefined]])
    expect(hits[3]).not.toHaveProperty('lastModified')
    expect(searchHits(boards, 'zz', { ...options, limit: 2 }, dna, 'icon').map(x => x.assetInfo.name)).toEqual(['x', 'zz mid'])
  })
})

describe('boardLastModified', () => {
  it('takes the latest of the tip time and element updates, deleted elements included', () => {
    const b = board('x', [text('a', '', { updated: 5000 }), rect('r', { updated: 7000, isDeleted: true })])
    expect(boardLastModified(b)).toBe(7000)
    expect(boardLastModified(b, 9000)).toBe(9000)
    expect(boardLastModified(board('x'))).toBeUndefined()
  })
})
