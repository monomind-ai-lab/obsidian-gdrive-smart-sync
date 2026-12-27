// Obsidian's secret storage is per vault on desktop but, on iOS and Android, shared by
// every vault on the device: a second vault would read, and overwrite, the first one's
// sign-in. So each vault keeps its secrets under ids of its own, ending in a scope
// kept in the vault's local storage (per vault and per device, never synced or exported).
// Sync records use it too: all vaults on a device share one database.

const SCOPE_KEY = 'gdrive-smart-sync-secret-scope';

type LocalStorage = {
	loadLocalStorage: (key: string) => unknown;
	saveLocalStorage: (key: string, value: unknown) => void;
};

/** This vault's scope on this device, made once. Lowercase letters and digits only. */
export default function secretScope(app: LocalStorage): string {
	const saved = app.loadLocalStorage(SCOPE_KEY);
	if (typeof saved === 'string' && /^[a-z0-9]{8,}$/u.test(saved)) return saved;
	const scope = [...crypto.getRandomValues(new Uint8Array(6))]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');
	app.saveLocalStorage(SCOPE_KEY, scope);
	return scope;
}
