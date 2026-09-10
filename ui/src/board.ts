import type { DocumentStore, SessionStore, WorkspaceStore, SynStore } from "@holochain-syn/core";
import { FileStorageClient } from "@holochain-open-dev/file-storage";
import { get, type Readable } from "svelte/store";
import { type AgentPubKey, type EntryHash, type EntryHashB64, encodeHashToBase64 } from "@holochain/client";
import { BoardType } from "./boardList";
import type { AppState, BinaryFiles, ExcalidrawElement } from "./excalidrawTypes";
import { dataURItoBlob, type WALUrl } from "./util";
import { mergeElementsIntoDoc, type SyncableElement } from "./elementSync";

export type BoardProps = {
  bgUrl: string,
  attachments: Array<WALUrl>
}

export type BoardEphemeralState = { [key: string]: string };

export interface BoardState {
  name: string;
  props: BoardProps;
  boundTo: Array<WALUrl>
  excalidrawElements: ExcalidrawElement[];
  excalidrawAppState: Partial<AppState>;
  excalidrawFileHashes: { [id: string]: EntryHashB64 };
}

export type BoardDelta =
  | {
      type: "set-name";
      name: string;
    }
  | {
      type: "set-state";
      state: BoardState;
    }
  | {
      type: "set-props";
      props: BoardProps;
    }
  | {
      // Elements from the local scene that are new or newer than the doc's copy.
      // The grammar re-checks versions, so sending the full scene is also safe.
      type: "set-excalidraw";
      excalidrawElements: readonly ExcalidrawElement[];
    }
  | {
      type: "set-excalidraw-files";
      fileHashes: { [id: string]: EntryHashB64 };
    };;

export const boardGrammar = {
  initialState(init: Partial<BoardState>|undefined = undefined)  {
    const state: BoardState = {
      name: "untitled",
      props: {bgUrl:"", attachments:[]},
      boundTo: [],
      excalidrawElements: [],
      excalidrawAppState: {},
      excalidrawFileHashes: {}
    }
    if (init) {
      Object.assign(state, init);
    }
    return state
  },

  applyDelta(
    delta: BoardDelta,
    state: BoardState,
    _ephemeralState: any,
    _author: AgentPubKey
  ) {
    switch (delta.type) {
      case "set-state":
        if (delta.state.name !== undefined) state.name = delta.state.name
        if (delta.state.props !== undefined) state.props = delta.state.props
        if (delta.state.boundTo !== undefined) state.boundTo = delta.state.boundTo
        break;
      case "set-name":
        state.name = delta.name
        break;
      case "set-props":
        state.props = delta.props
        break;
      case "set-excalidraw": {
        // Version-gated, property-level merge (see elementSync.ts). Elements are
        // never removed: Excalidraw deletes by setting `isDeleted`, and z-order is
        // carried by each element's fractional `index`, so the list is append-only.
        const result = mergeElementsIntoDoc(
          state.excalidrawElements as unknown as SyncableElement[],
          delta.excalidrawElements as unknown as readonly SyncableElement[],
        )
        if (result.added || result.updated) {
          console.log("Merged excalidraw elements:", result)
        }
        break;
      }
      case "set-excalidraw-files":
        // Merge per file id so two peers uploading different files concurrently
        // both keep their entries.
        if (!state.excalidrawFileHashes) state.excalidrawFileHashes = {}
        for (const [id, hash] of Object.entries(delta.fileHashes)) {
          if (state.excalidrawFileHashes[id] !== hash) state.excalidrawFileHashes[id] = hash
        }
        break;
    }
  },
};

export type BoardStateData = {
  hash: EntryHash,
  state: BoardState,
}

export class Board {
  public session: SessionStore<BoardState,BoardEphemeralState> | undefined
  public hashB64: EntryHashB64

  constructor(
    public document: DocumentStore<BoardState, BoardEphemeralState>,
    public workspace: WorkspaceStore<BoardState,BoardEphemeralState>,
    public fileStorageClient: FileStorageClient
  ) {
    this.hashB64 = encodeHashToBase64(this.document.documentHash)
    this.fileStorageClient = fileStorageClient
  }

  public static async Create(synStore: SynStore, init: Partial<BoardState>|undefined = undefined) {
    const initState = boardGrammar.initialState(init)

    const documentStore = await synStore.createDocument(initState,{})

    await synStore.client.tagDocument(documentStore.documentHash, BoardType.active)

    const workspaceStore = await documentStore.createWorkspace(
      `${new Date}`,
      undefined
      );

    const fileStorageClient = new FileStorageClient(synStore.client.client, 'slate');

    const me = new Board(documentStore, workspaceStore, fileStorageClient);
    await me.join()

    if (initState !== undefined) {
      let changes : BoardDelta[] = [{
        type: "set-state",
        state: initState
      }]
      if (changes.length > 0) {
        me.requestChanges(changes)
        await me.session.commitChanges()
      }
    }

    return me
  }

  get hash() : EntryHash {
    return this.document.documentHash
  }

  async join() {
    // FIXME: pre-existing typo. syn's field is `heartbeatInterval`; `hearbeatInterval`
    // has never been read, so the session has always used syn's default heartbeat.
    // Left as-is to preserve behaviour; syn 0.700.1's joinSession deep-merges
    // commitStrategy against defaultConfig(), so SnapshotEveryNCommits: 20 still applies.
    // Note also that newPeersDiscoveryInterval is used as-is from 0.700.0 onwards
    // (it was internally multiplied by 10 up to 0.600.x), so the 30 s below is now
    // a 30 s poll rather than a 300 s one.
    if (!this.session) this.session = await this.workspace.joinSession({
      hearbeatInterval: 5 * 1000,
      newPeersDiscoveryInterval: 30 * 1000,
      outOfSessionTimeout: 60 * 1000,
      commitStrategy: { CommitEveryNDeltas: 20, CommitEveryNMs: 1000 * 30 },
    })
    console.log("JOINED", this.session)
  }

  async leave() {
    if (this.session) {
      this.session.leaveSession()
      this.session = undefined
      console.log("LEFT SESSION")
    }
  }

  state(): BoardState | undefined {
    if (!this.session) {
      return undefined
    } else {
      return get(this.session.state)
    }
  }

  readableState(): Readable<BoardState> | undefined {
    if (!this.session) {
      return undefined
    } else {
      return this.session.state
    }
  }

  async requestChanges(deltas: Array<BoardDelta>) {
    if (!this.session) return
    this.session.change((state, _eph) => {
      for (const delta of deltas) {
        boardGrammar.applyDelta(delta, state, _eph, undefined)
      }
    })
  }

  // File ids whose upload is in flight, so a throttled save does not re-upload them.
  private uploadingFiles = new Set<string>()

  /** Upload any scene files the document does not know about yet. */
  async updateFiles(files: BinaryFiles) {
    const known = this.state()?.excalidrawFileHashes ?? {}
    const pending = Object.values(files).filter(f => !known[f.id] && !this.uploadingFiles.has(f.id))
    if (pending.length === 0) return
    const fileHashes: { [id: string]: EntryHashB64 } = {}
    for (const fileData of pending) {
      this.uploadingFiles.add(fileData.id)
      try {
        const file = new File([dataURItoBlob(fileData.dataURL)], fileData.id, {
          lastModified: fileData.created,
          type: fileData.mimeType
        });
        const hash = await this.fileStorageClient.uploadFile(file)
        fileHashes[fileData.id] = encodeHashToBase64(hash)
      } catch (e) {
        console.error("Failed to upload excalidraw file", fileData.id, e)
      } finally {
        this.uploadingFiles.delete(fileData.id)
      }
    }
    if (Object.keys(fileHashes).length > 0 && this.session) {
      this.session.change((state, _eph) => {
        boardGrammar.applyDelta({ type: 'set-excalidraw-files', fileHashes }, state, _eph, undefined)
      })
    }
  }

  sessionParticipants() {
    return this.workspace.sessionParticipants
  }

  participants()  {
    if (!this.session) {
      return undefined
    } else {
      return this.session._participants
    }
  }

  async commitChanges() {
    await this.session.commitChanges()
  }

}
