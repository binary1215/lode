// An ArcadeDB transport in memory: enough of the database for the activation,
// the topology and the incremental sync, with the faults the tests ask for.
import { arcadeDbGraphReservedSchemaFor } from "../../scripts/lib/world/graph-projection-adapter.mjs";
import { arcadeDbRequiredKeysFor } from "../../scripts/lib/world/arcadedb-schema-contract.mjs";
import { formatForVerifiedOwner } from "../../scripts/lib/storage/project-storage-format.mjs";

export class MockArcadeDbTransport {
  constructor({ failureCode = "", traversalFault = "", failCheckpointAfter = -1, storage = null } = {}) {
    this.storage = storage;
    this.failureCode = failureCode;
    this.traversalFault = traversalFault;
    this.failCheckpointAfter = failCheckpointAfter;
    this.checkpointFailureUsed = false;
    this.successfulCheckpointWrites = 0;
    this.snapshots = new Map();
    this.pointers = new Map();
    this.topologies = new Map();
    this.syncManifests = new Map();
    this.syncCheckpoints = new Map();
    this.appliedSyncBatchIds = [];
    this.resetCounters();
  }

  resetCounters() {
    this.readPointerCount = 0;
    this.readSnapshotCount = 0;
    this.readTopologyCount = 0;
    this.readTopologyManifestCount = 0;
    this.queryTopologyCount = 0;
  }

  describe() {
    return { protocol: "arcadedb-http-json", credentialsPersisted: false };
  }

  check() {
    if (!this.failureCode) return;
    const error = new Error("mock transport failure");
    error.code = this.failureCode;
    throw error;
  }

  ensureSchema() {
    this.check();
  }
  ensureTopologySchema() {
    this.check();
  }
  ensureSyncSchema() {
    this.check();
  }
  ready() {
    this.check();
    return true;
  }
  databaseExists() {
    this.check();
    return true;
  }
  createDatabase() {
    this.check();
    return true;
  }
  dropDatabase() {
    this.check();
    return true;
  }
  readSchemaTypes() {
    this.check();
    return arcadeDbGraphReservedSchemaFor(this.storage).map((type) => ({
      name: type.name,
      type: type.type,
      properties: Object.entries(type.properties).map(([name, type]) => ({ name, type })),
      indexes: [{ properties: [...arcadeDbRequiredKeysFor(this.storage)[type.name]], unique: true }],
    }));
  }
  readPointer(projectId) {
    this.check();
    this.readPointerCount += 1;
    return this.pointers.get(projectId) ?? null;
  }
  readSnapshot(projectId, id) {
    this.check();
    this.readSnapshotCount += 1;
    return this.snapshots.get(`${projectId}:${id}`) ?? null;
  }
  writePointer(projectId, pointerJson) {
    this.check();
    this.pointers.set(projectId, pointerJson);
  }
  writePointerCompareAndSwap(projectId, expectedPointerJson, pointerJson) {
    this.check();
    const current = this.pointers.get(projectId) ?? null;
    if (current !== expectedPointerJson) return false;
    this.pointers.set(projectId, pointerJson);
    return true;
  }
  writeSnapshot(projectId, id, documentJson) {
    this.check();
    const key = `${projectId}:${id}`;
    const created = !this.snapshots.has(key);
    if (created) this.snapshots.set(key, documentJson);
    return created;
  }
  listSnapshotIds(projectId) {
    this.check();
    return [...this.snapshots.keys()]
      .filter((key) => key.startsWith(`${projectId}:`))
      .map((key) => key.slice(projectId.length + 1))
      .sort();
  }
  readTopology(projectId, graphSnapshotId) {
    this.check();
    this.readTopologyCount += 1;
    const value = this.topologies.get(`${projectId}:${graphSnapshotId}`);
    return value == null ? null : JSON.parse(JSON.stringify(value));
  }
  readTopologyManifest(projectId, graphSnapshotId) {
    this.check();
    this.readTopologyManifestCount += 1;
    const value = this.topologies.get(`${projectId}:${graphSnapshotId}`)?.topologyJson ?? null;
    if (value == null || this.traversalFault !== "manifest") return value;
    const tampered = JSON.parse(value);
    tampered.nodeCount += 1;
    return JSON.stringify(tampered);
  }
  readSyncManifest(projectId, syncId) {
    this.check();
    return this.syncManifests.get(`${projectId}:${syncId}`) ?? null;
  }
  writeSyncManifest(projectId, syncId, syncJson) {
    this.check();
    const key = `${projectId}:${syncId}`;
    const existing = this.syncManifests.get(key);
    if (existing != null && existing !== syncJson)
      throw Object.assign(new Error("sync manifest conflict"), { code: "ARCADEDB_INCREMENTAL_SYNC_MANIFEST_CONFLICT" });
    this.syncManifests.set(key, syncJson);
    return existing == null;
  }
  readSyncCheckpoints(projectId, syncId) {
    this.check();
    const prefix = `${projectId}:${syncId}:`;
    return [...this.syncCheckpoints.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, value]) => value)
      .sort();
  }
  writeSyncCheckpoint(projectId, syncId, batchId, checkpointJson) {
    this.check();
    if (!this.checkpointFailureUsed && this.failCheckpointAfter >= 0 && this.successfulCheckpointWrites >= this.failCheckpointAfter) {
      this.checkpointFailureUsed = true;
      throw Object.assign(new Error("mock checkpoint transport interruption"), { code: "ARCADEDB_TRANSPORT_UNAVAILABLE" });
    }
    const key = `${projectId}:${syncId}:${batchId}`;
    const existing = this.syncCheckpoints.get(key);
    if (existing != null && existing !== checkpointJson)
      throw Object.assign(new Error("sync checkpoint conflict"), { code: "ARCADEDB_INCREMENTAL_SYNC_CHECKPOINT_CONFLICT" });
    this.syncCheckpoints.set(key, checkpointJson);
    if (existing == null) this.successfulCheckpointWrites += 1;
    return existing == null;
  }
  applySyncBatch(projectId, manifest, batch) {
    this.check();
    const targetKey = `${projectId}:${manifest.targetGraphSnapshotId}`;
    const target = this.topologies.get(targetKey) || { topologyJson: null, nodeJsons: [], edgeJsons: [] };
    const base =
      manifest.baseGraphSnapshotId == null
        ? { nodeJsons: [], edgeJsons: [] }
        : this.topologies.get(`${projectId}:${manifest.baseGraphSnapshotId}`) || { nodeJsons: [], edgeJsons: [] };
    const field = batch.recordKind === "node" ? "nodeJsons" : "edgeJsons";
    const idField = batch.recordKind === "node" ? "nodeId" : "edgeId";
    const baseById = new Map(
      base[field].map((value) => {
        const record = JSON.parse(value);
        return [record[idField], record];
      }),
    );
    const targetById = new Map(
      target[field].map((value) => {
        const record = JSON.parse(value);
        return [record[idField], record];
      }),
    );
    for (const record of batch.records) {
      const sourceId = batch.recordKind === "node" ? record.sourceNodeId : record.sourceEdgeId;
      const source = baseById.get(sourceId || record[idField]);
      const value =
        batch.operation === "carry-forward"
          ? source
          : batch.operation === "rebase"
            ? { ...source, [idField]: record[idField], sourceSnapshotId: manifest.sourceSnapshotId }
            : record;
      if (!value) throw Object.assign(new Error("missing carry-forward source"), { code: "ARCADEDB_INCREMENTAL_SYNC_BASE_MISSING" });
      targetById.set(record[idField], JSON.parse(JSON.stringify(value)));
    }
    target[field] = [...targetById.values()].sort((left, right) => left[idField].localeCompare(right[idField])).map((value) => JSON.stringify(value));
    this.topologies.set(targetKey, target);
    this.appliedSyncBatchIds.push(batch.batchId);
    return true;
  }
  readSyncBatchRecords(projectId, graphSnapshotId, batch) {
    this.check();
    const topology = this.topologies.get(`${projectId}:${graphSnapshotId}`) || { nodeJsons: [], edgeJsons: [] };
    const field = batch.recordKind === "node" ? "nodeJsons" : "edgeJsons";
    const idField = batch.recordKind === "node" ? "nodeId" : "edgeId";
    const requested = new Set(batch.records.map((record) => record[idField]));
    return topology[field].filter((value) => requested.has(JSON.parse(value)[idField]));
  }
  writeTopology(projectId, graphSnapshotId, graph, topology) {
    this.check();
    const key = `${projectId}:${graphSnapshotId}`;
    const existing = this.topologies.get(key);
    if (!existing)
      this.topologies.set(key, {
        topologyJson: JSON.stringify(topology),
        nodeJsons: graph.nodes.map((node) => JSON.stringify(node)),
        edgeJsons: graph.edges.map((edge) => JSON.stringify(edge)),
      });
    else if (existing.topologyJson == null) existing.topologyJson = JSON.stringify(topology);
  }
  queryTopology(projectId, graphSnapshotId, { anchorIds, maxDepth, maxRecords }) {
    this.check();
    this.queryTopologyCount += 1;
    const topology = this.topologies.get(`${projectId}:${graphSnapshotId}`);
    const nodes = (topology?.nodeJsons || []).map((value) => JSON.parse(value));
    const edges = (topology?.edgeJsons || []).map((value) => JSON.parse(value));
    const nodesById = new Map(nodes.map((node) => [node.nodeId, node]));
    const visitedNodes = new Set(anchorIds);
    const visitedEdges = new Set();
    const records = anchorIds.map((nodeId) => ({
      recordType: formatForVerifiedOwner(this.storage).kind("HeadAgentGraphNode"),
      nodeJson: JSON.stringify(nodesById.get(nodeId)),
      edgeJson: null,
      recordDepth: 0,
    }));
    let frontier = new Set(anchorIds);
    for (let level = 0; level < maxDepth && frontier.size; level += 1) {
      const next = new Set();
      for (const edge of edges) {
        if ((!frontier.has(edge.from) && !frontier.has(edge.to)) || visitedEdges.has(edge.edgeId)) continue;
        visitedEdges.add(edge.edgeId);
        records.push({
          recordType: formatForVerifiedOwner(this.storage).kind("HeadAgentGraphEdge"),
          nodeJson: null,
          edgeJson: JSON.stringify(edge),
          recordDepth: level * 2 + 1,
        });
        for (const nodeId of [edge.from, edge.to]) if (!visitedNodes.has(nodeId)) next.add(nodeId);
      }
      for (const node of nodes) {
        if (!next.has(node.nodeId)) continue;
        visitedNodes.add(node.nodeId);
        records.push({
          recordType: formatForVerifiedOwner(this.storage).kind("HeadAgentGraphNode"),
          nodeJson: JSON.stringify(node),
          edgeJson: null,
          recordDepth: (level + 1) * 2,
        });
      }
      frontier = next;
    }
    if (this.traversalFault === "missing") records.pop();
    if (this.traversalFault === "forged" && records.length) {
      const forged = { ...records[0], nodeJson: JSON.stringify({ ...JSON.parse(records[0].nodeJson), nodeId: "forged-node" }) };
      records[0] = forged;
    }
    return {
      protocolVersion: "0.1.0",
      graphSnapshotId,
      anchorIds: [...anchorIds],
      maxDepth,
      maxRecords,
      truncated: this.traversalFault === "truncated" || records.length > maxRecords,
      records: records.slice(0, maxRecords),
    };
  }
}
