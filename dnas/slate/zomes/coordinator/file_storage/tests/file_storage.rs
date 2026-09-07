//! sweettest coverage for the `file_storage` coordinator zome as it is wired into
//! the slate DNA.
//!
//! The test loads the packed `workdir/slate.dna`, so it exercises the real zome
//! ordering and the real `dependencies:` lists from `dnas/slate/workdir/dna.yaml` —
//! not a synthetic DNA. Run `npm run build:happ` first (the `test` script does).

// `common/mod.rs` is the scaffolded harness stub that shipped with this zome. It
// declares no items yet; it is included here so that it is actually compiled.
#[allow(unused_imports)]
mod common;

use hdk::prelude::*;
use holochain::prelude::DnaFile;
use holochain::sweettest::*;
use std::path::Path;

/// Mirror of `hc_zome_file_storage_coordinator::helper::ZomeFnInput`, which is not
/// re-exported by slate's wrapper zome. `local: Some(false)` forces a network get.
#[derive(Serialize, Deserialize, Debug, Clone)]
struct ZomeFnInput<T> {
    input: T,
    local: Option<bool>,
}

/// Mirror of `hc_zome_file_storage_integrity::FileMetadata`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
struct FileMetadata {
    name: String,
    last_modified: Timestamp,
    size: usize,
    file_type: String,
    chunks_hashes: Vec<EntryHash>,
}

const DNA_PATH: &str = "../../../workdir/slate.dna";

async fn slate_dna() -> DnaFile {
    SweetDnaFile::from_bundle(Path::new(DNA_PATH))
        .await
        .expect("build the DNA first: npm run build:happ")
}

#[tokio::test(flavor = "multi_thread")]
async fn app_installs() {
    let dna = slate_dna().await;
    let mut conductor = SweetConductor::standard().await;
    let app = conductor.setup_app("slate", [&dna]).await.unwrap();
    assert_eq!(app.cells().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn file_chunk_round_trips_between_two_agents() {
    let dna = slate_dna().await;
    let mut conductors = SweetConductorBatch::standard(2).await;
    let apps = conductors.setup_app("slate", [&dna]).await.unwrap();
    let ((alice,), (bob,)) = apps.into_tuples();

    let bytes = SerializedBytes::try_from(UnsafeBytes::from(vec![1u8, 2, 3, 4, 5])).unwrap();

    let chunk_hash: EntryHash = conductors[0]
        .call(&alice.zome("file_storage"), "create_file_chunk", bytes.clone())
        .await;

    await_consistency_s(60, [&alice, &bob]).await.unwrap();

    let got: SerializedBytes = conductors[1]
        .call(
            &bob.zome("file_storage"),
            "get_file_chunk",
            ZomeFnInput { input: chunk_hash, local: Some(false) },
        )
        .await;
    assert_eq!(got, bytes);
}

#[tokio::test(flavor = "multi_thread")]
async fn file_metadata_round_trips_between_two_agents() {
    let dna = slate_dna().await;
    let mut conductors = SweetConductorBatch::standard(2).await;
    let apps = conductors.setup_app("slate", [&dna]).await.unwrap();
    let ((alice,), (bob,)) = apps.into_tuples();

    let bytes = SerializedBytes::try_from(UnsafeBytes::from(vec![9u8; 32])).unwrap();
    let chunk_hash: EntryHash = conductors[0]
        .call(&alice.zome("file_storage"), "create_file_chunk", bytes)
        .await;

    let metadata = FileMetadata {
        name: "drawing.excalidraw".to_string(),
        last_modified: Timestamp::now(),
        size: 32,
        file_type: "application/json".to_string(),
        chunks_hashes: vec![chunk_hash],
    };

    let metadata_hash: EntryHash = conductors[0]
        .call(
            &alice.zome("file_storage"),
            "create_file_metadata",
            metadata.clone(),
        )
        .await;

    await_consistency_s(60, [&alice, &bob]).await.unwrap();

    let got: FileMetadata = conductors[1]
        .call(
            &bob.zome("file_storage"),
            "get_file_metadata",
            ZomeFnInput { input: metadata_hash, local: Some(false) },
        )
        .await;
    assert_eq!(got, metadata);
}
