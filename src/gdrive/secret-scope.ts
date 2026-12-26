// Obsidian's secret storage is per vault on desktop but, on iOS and Android, shared by
// every vault on the device: a second vault would read, and overwrite, the first one's
// Google sign-in. So each vault keeps its secrets under ids of its own, ending in a scope
// kept in the vault's local storage (per vault and per device, never synced or exported).

const SCOPE_KEY = 'gdrive-smart-sync-secret-scope';
export const REFRESH_TOKEN_ID = 'gdrive-smart-sync-refresh-token';
export const CLIENT_SECRET_ID = 'gdrive-smart-sync-client-secret';

export type SecretIds = { refreshToken: string; clientSecret: string };

type LocalStorage = {
	loadLocalStorage: (key: string) => unknown;
	saveLocalStorage: (key: string, value: unknown) => void;
};

/** This vault's scope on this device, made once. Lowercase letters and digits only. */
export function secretScope(app: LocalStorage): string {
	const saved = app.loadLocalStorage(SCOPE_KEY);
	if (typeof saved === 'string' && /^[a-z0-9]{8,}$/u.test(saved)) return saved;
	const scope = [...crypto.getRandomValues(new Uint8Array(6))]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');
	app.saveLocalStorage(SCOPE_KEY, scope);
	return scope;
}

export function secretIds(scope: string): SecretIds {
	return {
		clientSecret: `${CLIENT_SECRET_ID}-${scope}`,
		refreshToken: `${REFRESH_TOKEN_ID}-${scope}`,
	};
}
