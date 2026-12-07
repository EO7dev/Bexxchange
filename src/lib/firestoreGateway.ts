import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface FirestoreDocRecord<T = Record<string, unknown>> {
  id: string;
  data: T;
  updateTime?: string;
}

export type FirestoreWriteOp =
  | {
      type: 'create';
      collection: string;
      id: string;
      data: Record<string, unknown>;
      serverTimestampFields?: string[];
    }
  | {
      type: 'update';
      collection: string;
      id: string;
      data: Record<string, unknown>;
      updateMask: string[];
      expectedUpdateTime?: string;
      serverTimestampFields?: string[];
    }
  | {
      type: 'delete';
      collection: string;
      id: string;
      expectedUpdateTime?: string;
    };

export class FirestoreGatewayError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'FirestoreGatewayError';
    this.statusCode = statusCode;
  }
}

export interface FirestoreGateway {
  getDocument<T = Record<string, unknown>>(
    collection: string,
    id: string,
    authToken: string
  ): Promise<FirestoreDocRecord<T> | null>;
  commitWrites(writes: FirestoreWriteOp[], authToken: string): Promise<void>;
}

interface FirestoreAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

export function loadFirebaseAppletConfig(): {
  projectId: string;
  databaseId: string;
} {
  try {
    const raw = fs.readFileSync(
      path.resolve(__dirname, '..', '..', 'firebase-applet-config.json'),
      'utf-8'
    );
    const parsed = JSON.parse(raw) as FirestoreAppletConfig;
    const projectId = parsed.projectId?.trim() || '';
    const databaseId = parsed.firestoreDatabaseId?.trim() || '(default)';
    if (!projectId || projectId === 'remixed-project-id') {
      return { projectId: '', databaseId: '(default)' };
    }
    return { projectId, databaseId };
  } catch {
    return { projectId: '', databaseId: '(default)' };
  }
}

type FirestoreRestValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

function encodeFirestoreValue(value: unknown): FirestoreRestValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) => encodeFirestoreValue(item)),
      },
    };
  }
  if (typeof value === 'object') {
    const fields: Record<string, FirestoreRestValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = encodeFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function encodeFirestoreFields(
  data: Record<string, unknown>,
  skipFields: Set<string>
): Record<string, FirestoreRestValue> {
  const fields: Record<string, FirestoreRestValue> = {};
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined || skipFields.has(key)) continue;
    fields[key] = encodeFirestoreValue(val);
  }
  return fields;
}

function decodeFirestoreValue(val: FirestoreRestValue): unknown {
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return val.stringValue;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map((item) => decodeFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

export class HttpFirestoreGateway implements FirestoreGateway {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly fetchFn: typeof fetch;

  constructor(
    projectId: string,
    databaseId = '(default)',
    fetchFn: typeof fetch = fetch
  ) {
    this.projectId = projectId;
    this.databaseId = databaseId || '(default)';
    this.fetchFn = fetchFn;
  }

  private get documentsRootPath(): string {
    return `projects/${this.projectId}/databases/${this.databaseId}/documents`;
  }

  private get baseUrl(): string {
    return `https://firestore.googleapis.com/v1/${this.documentsRootPath}`;
  }

  async getDocument<T = Record<string, unknown>>(
    collection: string,
    id: string,
    authToken: string
  ): Promise<FirestoreDocRecord<T> | null> {
    if (!this.projectId) {
      throw new FirestoreGatewayError('Firebase project configuration is missing.', 503);
    }
    const url = `${this.baseUrl}/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`;
    const res = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${authToken}`,
      },
    });
    if (res.status === 404) {
      return null;
    }
    const json = (await res.json().catch(() => ({}))) as {
      name?: string;
      fields?: Record<string, FirestoreRestValue>;
      updateTime?: string;
      error?: { message?: string; status?: string };
    };
    if (!res.ok) {
      const code = res.status === 403 || res.status === 401 ? res.status : 502;
      throw new FirestoreGatewayError(
        json.error?.message || `Firestore read failed (${res.status}).`,
        code
      );
    }
    const decoded: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(json.fields || {})) {
      decoded[k] = decodeFirestoreValue(v);
    }
    return {
      id,
      data: decoded as T,
      updateTime: json.updateTime,
    };
  }

  async commitWrites(writes: FirestoreWriteOp[], authToken: string): Promise<void> {
    if (!this.projectId) {
      throw new FirestoreGatewayError('Firebase project configuration is missing.', 503);
    }
    if (writes.length === 0) return;

    const restWrites = writes.map((op) => {
      const docName = `${this.documentsRootPath}/${op.collection}/${op.id}`;

      if (op.type === 'delete') {
        const entry: Record<string, unknown> = { delete: docName };
        if (op.expectedUpdateTime) {
          entry.currentDocument = { updateTime: op.expectedUpdateTime };
        }
        return entry;
      }

      const serverTsSet = new Set(op.serverTimestampFields || []);
      const fields = encodeFirestoreFields(op.data, serverTsSet);
      const transforms = (op.serverTimestampFields || []).map((fieldPath) => ({
        fieldPath,
        setToServerValue: 'REQUEST_TIME',
      }));

      if (op.type === 'create') {
        const entry: Record<string, unknown> = {
          update: { name: docName, fields },
          currentDocument: { exists: false },
        };
        if (transforms.length > 0) {
          entry.updateTransforms = transforms;
        }
        return entry;
      }

      const maskPaths = Array.from(
        new Set(
          op.updateMask.filter((field) => !serverTsSet.has(field))
        )
      );
      const entry: Record<string, unknown> = {
        update: { name: docName, fields },
        updateMask: { fieldPaths: maskPaths },
      };
      if (op.expectedUpdateTime) {
        entry.currentDocument = { updateTime: op.expectedUpdateTime };
      }
      if (transforms.length > 0) {
        entry.updateTransforms = transforms;
      }
      return entry;
    });

    const res = await this.fetchFn(`${this.baseUrl}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes: restWrites }),
    });

    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as {
        error?: { message?: string; status?: string };
      };
      const statusStr = json.error?.status || '';
      const mappedStatus =
        res.status === 409 ||
        statusStr === 'ABORTED' ||
        statusStr === 'FAILED_PRECONDITION' ||
        statusStr === 'ALREADY_EXISTS'
          ? 409
          : res.status === 403 || res.status === 401
          ? res.status
          : 502;
      throw new FirestoreGatewayError(
        json.error?.message || `Firestore commit failed (${res.status}).`,
        mappedStatus
      );
    }
  }
}

export class InMemoryFirestoreGateway implements FirestoreGateway {
  private readonly collections = new Map<
    string,
    Map<string, { data: Record<string, unknown>; version: number; updateTime: string }>
  >();
  private versionSeq = 1;

  seed(collection: string, id: string, data: Record<string, unknown>): void {
    let col = this.collections.get(collection);
    if (!col) {
      col = new Map();
      this.collections.set(collection, col);
    }
    const version = this.versionSeq++;
    col.set(id, {
      data: structuredClone(data),
      version,
      updateTime: new Date(1700000000000 + version * 1000).toISOString(),
    });
  }

  snapshot<T = Record<string, unknown>>(collection: string, id: string): T | null {
    const entry = this.collections.get(collection)?.get(id);
    return entry ? (structuredClone(entry.data) as T) : null;
  }

  async getDocument<T = Record<string, unknown>>(
    collection: string,
    id: string,
    _authToken: string
  ): Promise<FirestoreDocRecord<T> | null> {
    const entry = this.collections.get(collection)?.get(id);
    if (!entry) return null;
    return {
      id,
      data: structuredClone(entry.data) as T,
      updateTime: entry.updateTime,
    };
  }

  async commitWrites(writes: FirestoreWriteOp[], _authToken: string): Promise<void> {
    // Validate all preconditions synchronously before mutating (atomic batch commit)
    for (const op of writes) {
      const col = this.collections.get(op.collection);
      const existing = col?.get(op.id);
      if (op.type === 'create') {
        if (existing) {
          throw new FirestoreGatewayError(
            `Document ${op.collection}/${op.id} already exists.`,
            409
          );
        }
      } else if (op.expectedUpdateTime) {
        if (!existing || existing.updateTime !== op.expectedUpdateTime) {
          throw new FirestoreGatewayError(
            `Concurrent modification detected on ${op.collection}/${op.id}.`,
            409
          );
        }
      } else if (op.type === 'update' && !existing) {
        throw new FirestoreGatewayError(
          `Document ${op.collection}/${op.id} does not exist.`,
          404
        );
      }
    }

    const nowIso = new Date().toISOString();
    for (const op of writes) {
      let col = this.collections.get(op.collection);
      if (!col) {
        col = new Map();
        this.collections.set(op.collection, col);
      }
      if (op.type === 'delete') {
        col.delete(op.id);
        continue;
      }

      const version = this.versionSeq++;
      const updateTime = new Date(1700000000000 + version * 1000).toISOString();
      if (op.type === 'create') {
        const created = structuredClone(op.data);
        for (const tsField of op.serverTimestampFields || []) {
          created[tsField] = nowIso;
        }
        col.set(op.id, { data: created, version, updateTime });
      } else {
        const existing = col.get(op.id)!;
        const merged = structuredClone(existing.data);
        for (const key of op.updateMask) {
          if (key in op.data) {
            merged[key] = structuredClone(op.data[key]);
          }
        }
        for (const tsField of op.serverTimestampFields || []) {
          merged[tsField] = nowIso;
        }
        col.set(op.id, { data: merged, version, updateTime });
      }
    }
  }
}
