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

// Only Lode's own file store says which files a World came from.
function stateFor(verifiedWorlds, adapter, storage) {
  const state = operations.get(verifiedWorlds);
  if (!state?.active || Object.getPrototypeOf(adapter) !== LocalJsonWorldModelStoreAdapter.prototype) return null;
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
    entry = await adapter.readSnapshot(worldModelId, state ? { onStoredBytes: (record) => records.push(record) } : undefined);
  if (!entry) return null;
  // Not for a World from the Git store, which names no files, nor for one that was
  // recorded under another folder: who owns that one is judged at every read.
  const keep = records.length > 0 && projectOwnsRecordedRoot(storage, entry.document?.projectRoot),
    document = keep && state.scope ? ownWorldSnapshotForTemporalScope(state.scope, entry.document, { detached: true }) : entry.document,
    snapshot = verify({ document, worldModelId, storage });
  if (!keep || !freezeOwnedJsonGraph(snapshot)) return { entry, snapshot };
  const verified = { entry: { ...entry, document: snapshot }, snapshot, records };
  state.worlds.set(worldModelId, verified);
  return verified;
}

// The graph as an object this operation owns, so that it is verified in full once.
export function ownGraph(verifiedWorlds, temporalProvenanceGraph) {
  const state = operations.get(verifiedWorlds);
  if (!state?.active || !state.scope) return temporalProvenanceGraph;
  return ownWorldSnapshotForTemporalScope(state.scope, { temporalProvenanceGraph }).temporalProvenanceGraph;
}
