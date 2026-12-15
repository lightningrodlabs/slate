<script lang="ts">
    import { getContext } from "svelte";
    import { encodeHashToBase64, type EntryHash } from '@holochain/client';
    import SvgIcon from "./SvgIcon.svelte";
    import '@shoelace-style/shoelace/dist/components/select/select.js';
    import '@shoelace-style/shoelace/dist/components/option/option.js';
    import '@shoelace-style/shoelace/dist/components/input/input.js';
    import '@shoelace-style/shoelace/dist/components/icon/icon.js';
    import '@shoelace-style/shoelace/dist/components/menu/menu.js';
    import '@shoelace-style/shoelace/dist/components/menu-item/menu-item.js';
    import '@shoelace-style/shoelace/dist/components/menu-label/menu-label.js';
    import type { v1 as uuidv1 } from "uuid";
    import { toPromise } from "@holochain-open-dev/stores";
    import type { BoardState } from "./board";
    import type { BoardAndLatestState } from "./boardList";
    import { searchBoards, type BoardSearchResult } from "./boardSearch";
    import type { SlateStore } from "./store";


    let foundBoards: Array<BoardSearchResult<EntryHash>> = []
    $: foundBoards

    const { getStore } :any = getContext('store');
    const store:SlateStore = getStore();
    $: activeHashB64 = store.boardList.activeBoardHashB64;

    const selectBoard = (hash: EntryHash) => {
        store.setActiveBoard(hash)
    }

    const doSearch = async (text:string) => {
        showSearchResults = true
        const all = await toPromise(store.boardList.allBoards) as ReadonlyMap<EntryHash, BoardAndLatestState>
        const boards: Array<[EntryHash, BoardState]> = Array.from(all.entries()).map(([hash, b]) => [hash, b.latestState])
        foundBoards = searchBoards(boards, text, 1)
    }
    const clearSearch = () => {
        searchInput.value = ""
        showSearchResults = false
    }

    let searchInput
    let showSearchResults = false

</script>

<div class="search">

<div style="position:relative; margin-left:10px;">
    <sl-input
        bind:this={searchInput}
        placeholder="Search"
        pill
        on:sl-input={(e)=>doSearch(e.target.value)}
        on:sl-focus={(e)=>doSearch(e.target.value)}
    >
    <span slot="prefix"style="margin-left:10px;"><SvgIcon color="#fff" size="16px" icon=faSearch/></span>
    </sl-input>
    {#if showSearchResults && (foundBoards.length>0 )}
    <sl-menu class="search-results"
    >

        {#if foundBoards.length>0}
            <sl-menu-label>Boards</sl-menu-label>
            {#each foundBoards as found}
                <sl-menu-item
                    on:mousedown={(e)=>{
                        if (encodeHashToBase64(found.hash) != $activeHashB64) {
                            selectBoard(found.hash)
                        }
                        clearSearch()
                    }}
                >
                <div style="margin-left:10px;">
                    {found.state.name}
                    {#if !found.inTitle && found.matches.length > 0}
                        <div class="snippet">{found.matches[0].snippet.before}<b>{found.matches[0].snippet.match}</b>{found.matches[0].snippet.after}</div>
                    {/if}
                </div>
                </sl-menu-item>
            {/each}
        {/if}
    </sl-menu>
    {/if}
</div>

</div>
<style>
.search {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
}
.snippet {
    font-size: 80%;
    opacity: 0.7;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 300px;
}
.search-results {
    position: absolute;
    z-index: 10;
    box-shadow: 0px 0px 20px rgba(0, 0, 0, .15);
}
sl-input::part(base) {
    color: #fff;
    background-color: rgb(10 17 76);
    border: 1px solid rgba(71, 76, 154, 1.0);
}

sl-input::part(input) {
    color: #fff;
}
</style>