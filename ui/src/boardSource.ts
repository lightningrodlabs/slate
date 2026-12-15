import { type AppClient, type EntryHash, LazyHoloHashMap } from '@holochain/client';
import { type AsyncReadable, alwaysSubscribed, asyncDerived, joinAsync, pipe, sliceAndJoin, toPromise } from '@holochain-open-dev/stores';
import type { EntryRecord } from '@holochain-open-dev/utils';
import { type Commit, SynClient, SynStore, WorkspaceStore } from '@holochain-syn/core';
import type { BoardEphemeralState, BoardState } from './board';
import { type BoardList, BoardType } from './boardList';
import type { SearchableBoard } from './boardSearch';

const ZOME_NAME = 'syn'

/** Where Moss search reads the boards: active and archived, the set the in-app search shows. */
export interface BoardSource {
    allBoards(): Promise<Array<SearchableBoard<EntryHash>>>
}

/** The time of a tip commit in milliseconds. EntryRecord converts it from microseconds. */
function tipTime(tip: EntryRecord<Commit> | undefined): number | undefined {
    return tip?.action?.header?.timestamp
}

/** The board list of the main view in this window, and its role. */
let main: { boardList: BoardList, roleName: string } | undefined

/** Called by the main view, so search reuses the boards it has loaded. */
export function setMainBoardList(boardList: BoardList | undefined, roleName = '') {
    main = boardList ? { boardList, roleName } : undefined
}

function mainSource(boardList: BoardList): BoardSource {
    return {
        async allBoards() {
            const [active, archived] = await toPromise(joinAsync([boardList.activeBoardHashes, boardList.archivedBoardHashes]))
            const found = await toPromise(sliceAndJoin(boardList.boardData2, [...active, ...archived], { errors: 'filter_out' }))
            return Promise.all(Array.from(found.entries())
                .filter(([_, { latestState }]) => !!latestState)
                .map(async ([hash, { board, latestState }]) => {
                    let tip: EntryRecord<Commit> | undefined
                    try {
                        tip = await toPromise(board.workspace.tip)
                    } catch (e) {
                        console.warn('Could not read the tip of a board', e)
                    }
                    // An open board's session holds changes not yet committed.
                    return [hash, board.state() ?? latestState, tipTime(tip)] as SearchableBoard<EntryHash>
                }))
        },
    }
}

/** A source of its own, for a window without the main view. Its boards stay loaded between searches. */
function ownSource(appletClient: AppClient, roleName: string): BoardSource {
    const synStore = new SynStore(new SynClient(appletClient, roleName, ZOME_NAME), true)
    const hashes = alwaysSubscribed(asyncDerived(
        joinAsync([synStore.documentsByTag.get(BoardType.active), synStore.documentsByTag.get(BoardType.archived)]),
        ([active, archived]) => [...Array.from(active.keys()), ...Array.from(archived.keys())] as EntryHash[]))
    const boards = new LazyHoloHashMap<EntryHash, AsyncReadable<[BoardState, EntryRecord<Commit> | undefined]>>(documentHash => {
        const docStore = synStore.documents.get(documentHash)
        return alwaysSubscribed(pipe(docStore.allWorkspaces, workspaces => {
            const workspace = new WorkspaceStore<BoardState, BoardEphemeralState>(docStore, Array.from(workspaces.keys())[0])
            return joinAsync([workspace.latestState, workspace.tip])
        }))
    })
    return {
        async allBoards() {
            const found = await toPromise(sliceAndJoin(boards, await toPromise(hashes), { errors: 'filter_out' }))
            return Array.from(found.entries())
                .filter(([_, [state]]) => !!state)
                .map(([hash, [state, tip]]) => [hash, state, tipTime(tip)] as SearchableBoard<EntryHash>)
        },
    }
}

const ownSources = new WeakMap<AppClient, Map<string, BoardSource>>()

/** The board source for `roleName`: the main view's when there is one. */
export function boardSource(appletClient: AppClient, roleName: string): BoardSource {
    if (main && main.roleName === roleName) return mainSource(main.boardList)
    let byRole = ownSources.get(appletClient)
    if (!byRole) {
        byRole = new Map()
        ownSources.set(appletClient, byRole)
    }
    let source = byRole.get(roleName)
    if (!source) {
        source = ownSource(appletClient, roleName)
        byRole.set(roleName, source)
    }
    return source
}
