export const REFRESH_TOKEN_ID = 'gdrive-smart-sync-refresh-token';
export const CLIENT_SECRET_ID = 'gdrive-smart-sync-client-secret';

export type SecretIds = { refreshToken: string; clientSecret: string };

export function secretIds(scope: string): SecretIds {
	return {
		clientSecret: `${CLIENT_SECRET_ID}-${scope}`,
		refreshToken: `${REFRESH_TOKEN_ID}-${scope}`,
	};
}
