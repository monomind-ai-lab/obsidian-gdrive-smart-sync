const CONSOLE = 'https://console.cloud.google.com';
const DRIVE_API = `${CONSOLE}/apis/library/drive.googleapis.com`;

/**
 * The way to a client for one person, in order: Google's Personal mode makes the project and
 * the client on one page, without a consent screen to publish or a warning when signing in.
 * A step with an address gets a button to that page.
 */
export const SETUP_STEPS = [
	{ key: 'stepAccount' },
	{ key: 'stepPersonal', url: `${CONSOLE}/auth/overview/personal` },
	{ key: 'stepDriveApi', url: DRIVE_API },
	{ key: 'stepEnter' },
] as const;

/** The longer way, for a client that more than one Google account signs in with. */
export const SHARED_STEPS = [
	{ key: 'sharedProject', url: `${CONSOLE}/projectcreate` },
	{ key: 'sharedDriveApi', url: DRIVE_API },
	{ key: 'sharedConsent', url: `${CONSOLE}/auth/overview` },
	{ key: 'sharedPublish', url: `${CONSOLE}/auth/audience` },
	{ key: 'sharedClient', url: `${CONSOLE}/auth/clients/create` },
	{ key: 'sharedContinue' },
] as const;

/** What goes wrong most, by what the user sees. */
export const SETUP_PROBLEMS = [
	{ key: 'problemOtherAccount' },
	{ key: 'problemApiOff' },
	{ key: 'problemSevenDays' },
	{ key: 'problemLostSecret' },
] as const;

export type SetupStepKey = (
	| typeof SETUP_STEPS
	| typeof SHARED_STEPS
	| typeof SETUP_PROBLEMS
)[number]['key'];

const CLIENT_ID = /^\d+-[\da-z]+\.apps\.googleusercontent\.com$/u;

/** Whether the text looks like a Google OAuth client ID. */
export function isClientId(text: string) {
	return CLIENT_ID.test(text.trim());
}

type ClientJson = { client_id?: unknown; client_secret?: unknown };

/**
 * Reads the client_secret.json Google Cloud offers to download for a client, pasted as it
 * is. Undefined for anything else.
 */
export function parseClientJson(text: string) {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return;
	}
	if (!parsed || typeof parsed !== 'object') return;
	const root = parsed as ClientJson & { installed?: ClientJson; web?: ClientJson };
	const client = root.installed ?? root.web ?? root;
	const { client_id: clientId, client_secret: clientSecret } = client;
	if (typeof clientId !== 'string' || typeof clientSecret !== 'string') return;
	return { clientId, clientSecret };
}
