// The few Workers KV calls the site makes (get, get as json, put, delete), over a Map.
export function memoryKv(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  return {
    data,
    // Workers KV throws on a key over 512 bytes; the stub does too.
    get: async (k: string, opts?: { type?: string }) => {
      if (new TextEncoder().encode(k).length > 512) throw new Error(`KV GET failed: key too long (${k.length})`);
      const v = data.get(k) ?? null;
      return v !== null && opts?.type === 'json' ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string) => { data.set(k, v); },
    delete: async (k: string) => { data.delete(k); },
  };
}
