import { projectOwnsRecordedRoot } from "../storage/project-storage-format.mjs";
import { verifyRefreshWriterLease } from "./refresh-writer-lease.mjs";
import { storedBytesUnchanged } from "./snapshot-storage-codec.mjs";
import { createTemporalVerificationScope, freezeOwnedJsonGraph, ownWorldSnapshotForTemporalScope } from "./temporal-provenance.mjs";
import { LocalJsonWorldModelStoreAdapter } from "./world-model-store.mjs";

// The Worlds one operation has read and verified, for its later steps: one refresh
// run, or one read of the refresh status. A later step still reads every stored file
// again; only when each has the digest it had is parsing and verifying it again left
// out. Whatever differs, a lost writer lease included, takes the full read, which
// accepts or refuses as it always did. Nothing outlives the operation or its process.
const operations = new WeakMap();
// The stored files that each World was read from, as path and digest. Kept with the
// World itself, for one more comparison before another takes its place as the current one.
const filesReadFrom = new WeakMap();

// `writerLease`: a refresh gives its own, and then a graph is verified once per
// object as well. A status read has no lease and trusts the bytes alone.
export function openVerifiedWorlds({ writerLease = null } = {}) {
  const state = { active: true, writerLease, scope: writerLease ? createTemporalVerificationScope() : null, worlds: new Map() };
  const verifiedWorlds = Object.freeze({
    close() {
      state.active = false;
      state.worlds.clear();
      state.scope?.close();
    },
  });
  operations.set(verifiedWorlds, state);
  return verifiedWorlds;
}

// Only Lode's own file store says which files a World came from. A custom store adapter
// is any other object: one of a class that extends Lode's, and one of Lode's class that
// has a method of its own in place of one of the class. It is asked at every step, and
// nothing it gave or is given is frozen.
const STORE_METHODS = Object.getOwnPropertyNames(LocalJsonWorldModelStoreAdapter.prototype);
const isLodeStore = (adapter) =>
  Object.getPrototypeOf(adapter) === LocalJsonWorldModelStoreAdapter.prototype && !STORE_METHODS.some((name) => Object.hasOwn(adapter, name));

function stateFor(verifiedWorlds, adapter, storage) {
  const state = operations.get(verifiedWorlds);
  if (!state?.active || !isLodeStore(adapter)) return null;
  if (state.writerLease)
    try {
      verifyRefreshWriterLease({ projectRoot: storage.projectRoot, projectId: storage.projectId, lease: state.writerLease, storage });
    } catch {
      return null;
    }
  return state;
}

// { entry, snapshot } of a stored World after `verify`, or null when it is not stored.
export async function readVerifiedWorld({ verifiedWorlds, adapter, storage, worldModelId, verify }) {
  const state = stateFor(verifiedWorlds, adapter, storage),
    known = state?.worlds.get(worldModelId);
  if (known && known.entry.location === adapter.snapshotLocation(worldModelId) && storedBytesUnchanged(storage.projectRoot, known.records)) return known;
  state?.worlds.delete(worldModelId);
  const records = [],
    entry = await adapter.readSnapshot(worldModelId, isLodeStore(adapter) ? { onStoredBytes: (record) => records.push(record) } : undefined);
  if (!entry) return null;
  // Not for a World from the Git store, which names no files, nor for one that was
  // recorded under another folder: who owns that one is judged at every read.
  const keep = state && records.length > 0 && projectOwnsRecordedRoot(storage, entry.document?.projectRoot),
    document = keep && state.scope ? ownWorldSnapshotForTemporalScope(state.scope, entry.document, { detached: true }) : entry.document,
    snapshot = verify({ document, worldModelId, storage });
  if (records.length > 0) filesReadFrom.set(snapshot, records);
  if (!keep || !freezeOwnedJsonGraph(snapshot)) return { entry, snapshot };
  const verified = { entry: { ...entry, document: snapshot }, snapshot, records };
  state.worlds.set(worldModelId, verified);
  return verified;
}

// Whether the files this World was read from still hold the same bytes. True as well when
// the store named no files: a World from the Git store or from a custom store adapter.
export function storedAsRead(storage, snapshot) {
  const records = filesReadFrom.get(snapshot);
  return !records || storedBytesUnchanged(storage.projectRoot, records);
}

// The graph as a frozen object this operation owns, so that it is verified in full once.
// Not for a custom store adapter, which is handed the World that holds it.
export function ownGraph(verifiedWorlds, adapter, temporalProvenanceGraph) {
  const state = operations.get(verifiedWorlds);
  if (!state?.active || !state.scope || !isLodeStore(adapter)) return temporalProvenanceGraph;
  return ownWorldSnapshotForTemporalScope(state.scope, { temporalProvenanceGraph }).temporalProvenanceGraph;
}
