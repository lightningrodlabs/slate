import { cloneDeep, pickBy } from "lodash";
import type { DocumentStore, SessionStore, WorkspaceStore, SynStore } from "@holochain-syn/core";
import { FileStorageClient } from "@holochain-open-dev/file-storage";
import { get, type Readable } from "svelte/store";
import { v1 as uuidv1 } from "uuid";
import { type AgentPubKey, type EntryHash, type EntryHashB64, encodeHashToBase64, type AgentPubKeyB64, type Timestamp } from "@holochain/client";
import type { WAL } from "@theweave/api";
import { BoardType } from "./boardList";
import type { AppState, ExcalidrawElement, BinaryFiles } from "@excalidraw/excalidraw/types";
import { dataURItoBlob, type WALUrl } from "./util";
import isEqual from 'lodash-es/isEqual.js';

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
  excalidrawAppState: AppState;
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
      type: "set-excalidraw";
      excalidrawElements: ExcalidrawElement[];
      excalidrawAppState: AppState;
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

  async applyDelta(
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
      case "set-excalidraw":
        // For some reason the customData key is set to undefined which breaks in syn code getValueDescription`
        // Convert Automerge array and objects to regular JavaScript objects for processing
        const currentElements = JSON.parse(JSON.stringify(state.excalidrawElements))
        // console.log("Current excalidraw elements: ", currentElements, " Incoming elements: ", delta.excalidrawElements)
        const newElementsToAdd = delta.excalidrawElements
          .filter(de => !currentElements.find(se => se.id === de.id))
          .map(e => pickBy(e, (v, k) => typeof(v) !== "undefined"))
        // const newElementsToUpdate = delta.excalidrawElements.filter(de => currentElements.find(se => se.id === de.id)).map(e => pickBy(e, (v, k) => typeof(v) !== "undefined"))
        const retainedItems = delta.excalidrawElements.filter(de => currentElements.find(se => se.id === de.id))
        const itemsToUpdate = retainedItems.filter(de => {
          const currentItem = currentElements.find(se => se.id === de.id)
          return isEqual(currentItem, de) === false
        })
        const newElementsToUpdate = itemsToUpdate.map(e => pickBy(e, (v, k) => typeof(v) !== "undefined"))

        console.log("Updating excalidraw elements. To add: ", newElementsToAdd.length, " To update: ", newElementsToUpdate.length)

        // Add new elements
        state.excalidrawElements.push(...newElementsToAdd)
        // Update existing elements
        for (const updatedElement of newElementsToUpdate) {
          const index = state.excalidrawElements.findIndex(e => e.id === updatedElement.id)
          if (index !== -1) {
            state.excalidrawElements[index] = cloneDeep(updatedElement)
          }
        }
        break;
      case "set-excalidraw-files":
        console.log("set-excalidraw-files = ", delta.fileHashes)
        state.excalidrawFileHashes = delta.fileHashes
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
    console.log("REQUESTING BOARD CHANGES: ", deltas, deltas[0]?.["excalidrawElements"].length)
    this.session.change(async (state,_eph)=>{
      for (const delta of deltas) {
        await boardGrammar.applyDelta(delta, state, _eph, undefined)
      }
    })
  }

  async updateFiles(files: BinaryFiles) {
    const fileHashes = {}
    for (const fileId in files) {
      const fileData = files[fileId]
      const file = new File([dataURItoBlob(fileData.dataURL)], fileData.id, {
        lastModified: fileData.created,
        type: fileData.mimeType
      });
      const hash = await this.fileStorageClient.uploadFile(file)
      fileHashes[fileData.id] = encodeHashToBase64(hash)
    }
    console.log("fileHashes = ", fileHashes)
    this.session.change((state, _eph) => {
      boardGrammar.applyDelta({ type: 'set-excalidraw-files', fileHashes }, state, _eph, undefined)
    })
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
