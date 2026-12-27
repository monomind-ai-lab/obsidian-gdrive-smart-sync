// A stand-in for the database that survives a restart.

import type { SnapshotDB } from '@/gdrive/changes';
import { openMemoryDB } from '@/shared/key-value-store';

export default function persistentDB(vaultId?: string): SnapshotDB {
	const db = openMemoryDB(`persistent-${crypto.randomUUID()}`);
	let id = vaultId;
	return {
		getMeta: () => Promise.resolve(id),
		getStore: (name: string) => {
			const store = db.getStore(name);
			return {
				delete: (key: string) => Promise.resolve(store.delete(key)),
				entries: () => Promise.resolve(store.entries()),
				get: (key: string) => Promise.resolve(structuredClone(store.get(key))),
				keys: () => Promise.resolve(store.keys()),
				set: (key: string, value: unknown) =>
					Promise.resolve(store.set(key, structuredClone(value))),
			} as never;
		},
		setMeta: (_key, value) => Promise.resolve(void (id = value)),
	};
}
