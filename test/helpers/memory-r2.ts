// The R2 calls the order photo code makes (put, list, get), over a Map.
export function memoryBucket() {
  const store = new Map<string, { bytes: Uint8Array; type?: string }>();
  const bucket = {
    put: async (key: string, value: Blob, opts?: { httpMetadata?: { contentType?: string } }) => {
      store.set(key, { bytes: new Uint8Array(await value.arrayBuffer()), type: opts?.httpMetadata?.contentType });
      return { key };
    },
    // One key a page, so a caller's paging through the list is exercised; httpMetadata only when included, as R2 does.
    list: async (o?: { cursor?: string; include?: string[] }) => {
      const keys = [...store.keys()];
      const at = Number(o?.cursor ?? 0);
      const meta = o?.include?.includes('httpMetadata');
      return {
        objects: keys.slice(at, at + 1).map((key) => (meta ? { key, httpMetadata: { contentType: store.get(key)?.type } } : { key })),
        truncated: at + 1 < keys.length,
        cursor: String(at + 1),
      };
    },
    get: async (key: string) => {
      const o = store.get(key);
      return o ? { body: new Blob([o.bytes as BlobPart]).stream(), httpMetadata: { contentType: o.type } } : null;
    },
  };
  return { store, bucket: bucket as unknown as R2Bucket };
}
