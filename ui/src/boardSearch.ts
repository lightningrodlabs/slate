import { snippetAround } from '@theweave/api';
import type { SearchHit, SearchMatch, SearchOptions } from '@theweave/api';
import type { DnaHash, EntryHash } from '@holochain/client';
import type { BoardState } from './board';
import { boardLastModified } from './boardTimes';

// Search over boards, shared by the in-app search field and Moss's search.

/** A board's hash, its latest state, and the time of its tip commit in milliseconds. */
export type SearchableBoard<H> = [hash: H, state: BoardState, tipTime?: number]

export type BoardSearchResult<H> = {
    hash: H,
    state: BoardState,
    inTitle: boolean,
    matches: Array<SearchMatch>,
    matchCount: number,
    lastModified: number | undefined,
}

/** The user-written text of a canvas element and a label for it, or undefined if it has none. */
export function elementText(element: any): { text: string, label: string } | undefined {
    if (!element || element.isDeleted) return undefined
    if (element.type === 'text') {
        // originalText is what the user typed; text has line breaks added by wrapping.
        const text = element.originalText ?? element.text ?? ''
        return { text, label: element.containerId ? 'Label' : 'Text' }
    }
    if (element.type === 'frame' || element.type === 'magicframe') {
        return { text: element.name ?? '', label: 'Frame' }
    }
    return undefined
}

function boardMatches(state: BoardState, searchText: string, max: number) {
    const matches: Array<SearchMatch> = []
    let matchCount = 0
    for (const element of state.excalidrawElements ?? []) {
        const found = elementText(element)
        if (!found) continue
        const snippet = snippetAround(found.text, searchText)
        if (!snippet) continue
        matchCount++
        if (matches.length >= max) continue
        const match: SearchMatch = { snippet, label: found.label }
        const updated = (element as any).updated
        if (Number.isFinite(updated) && updated > 0) match.timestamp = updated
        matches.push(match)
    }
    return { matches, matchCount }
}

// Boards whose name or canvas text (text elements, labels inside shapes and
// arrows, frame names) contain `searchFilter`, ignoring case. Deleted elements
// are left out. The most recently changed come first and boards without a time
// last; for equal times name matches come first. `matches` holds at most
// `maxMatchesPerHit` entries; `matchCount` counts them all.
export function searchBoards<H>(boards: Iterable<SearchableBoard<H>>, searchFilter: string, maxMatchesPerHit: number): Array<BoardSearchResult<H>> {
    const searchText = searchFilter.trim()
    if (!searchText) return []
    const lower = searchText.toLowerCase()
    const found: Array<{ result: BoardSearchResult<H>, order: number }> = []
    for (const [hash, state, tipTime] of boards) {
        if (!state) continue
        const inTitle = (state.name ?? '').toLowerCase().includes(lower)
        const { matches, matchCount } = boardMatches(state, searchText, maxMatchesPerHit)
        if (!inTitle && matchCount == 0) continue
        const lastModified = boardLastModified(state, tipTime)
        found.push({
            result: { hash, state, inTitle, matches, matchCount, lastModified },
            order: found.length,
        })
    }
    return found
        .sort((a, b) =>
            (b.result.lastModified ?? 0) - (a.result.lastModified ?? 0)
            || Number(b.result.inTitle) - Number(a.result.inTitle)
            || a.order - b.order)
        .map((f) => f.result)
}

// The boards that match `searchFilter` as Moss search hits, one per board,
// cut to `options.limit` after sorting. The WAL has no context: Slate opens a
// WAL with a context as a different view.
export function searchHits(boards: Iterable<SearchableBoard<EntryHash>>, searchFilter: string, options: SearchOptions, dnaHash: DnaHash, iconSrc: string): Array<SearchHit> {
    return searchBoards(boards, searchFilter, Math.max(0, options.maxMatchesPerHit))
        .slice(0, Math.max(0, options.limit))
        .map(({ hash, state, matches, matchCount, lastModified }) => {
            const hit: SearchHit = {
                wal: { hrl: [dnaHash, hash] },
                assetInfo: { icon_src: iconSrc, name: state.name },
            }
            if (matches.length > 0) hit.matches = matches
            if (matchCount > matches.length) hit.matchCount = matchCount
            if (lastModified !== undefined) hit.lastModified = lastModified
            return hit
        })
}
