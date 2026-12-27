// What the Drive module keeps across restarts, in the database that all vaults on a device share.

import { expect, test } from 'bun:test';
import { forVault } from '@/gdrive/stores';
import persistentDB from './persistent-db';

test('two vaults on one device do not see each other’s records', async () => {
	const meta = new Map<string, string>();
	const shared = {
		...persistentDB(),
		getMeta: (key: string) => Promise.resolve(meta.get(key)),
		setMeta: (key: string, value: string) => Promise.resolve(void meta.set(key, value)),
	};
	const [one, two] = [forVault(shared, 'one'), forVault(shared, 'two')];
	const trashed = { at: 1, key: 'Plan/', known: [] };
	await one.getStore('gdriveTrashed').set('folder-1', trashed);
	await one.getStore('gdriveKnown').set('listing', { 'file-1': 'folder-1' });
	await one.setMeta('gdriveVaultId', 'vault-1');
	expect(await one.getStore('gdriveTrashed').entries()).toStrictEqual([['folder-1', trashed]]);
	expect(await one.getMeta('gdriveVaultId')).toBe('vault-1');
	expect(await two.getStore('gdriveTrashed').entries()).toStrictEqual([]);
	expect(await two.getStore('gdriveKnown').entries()).toStrictEqual([]);
	expect(await two.getMeta('gdriveVaultId')).toBeUndefined();
});
