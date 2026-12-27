import { fineGrainedTokenUrl } from './engine/auth.ts';

export const HOSTS = ['github', 'gitlab', 'gitea', 'bitbucket'] as const;
export type GitHost = (typeof HOSTS)[number];

export const HOST_NAMES: Record<GitHost, string> = {
	bitbucket: 'Bitbucket',
	gitea: 'Gitea',
	github: 'GitHub',
	gitlab: 'GitLab',
};

export const DEFAULT_ORIGINS: Record<GitHost, string> = {
	bitbucket: 'https://bitbucket.org',
	gitea: 'https://codeberg.org',
	github: 'https://github.com',
	gitlab: 'https://gitlab.com',
};

/** Services that run one kind of software; any other address uses the kind the user picked. */
const KNOWN_ORIGINS: Record<string, GitHost> = {
	'https://bitbucket.org': 'bitbucket',
	'https://codeberg.org': 'gitea',
	'https://gitea.com': 'gitea',
	'https://github.com': 'github',
	'https://gitlab.com': 'gitlab',
};
const GITHUB_ENTERPRISE_CLOUD = /^https:\/\/(?<name>[a-z0-9-]+)\.ghe\.com$/u;

export type Repository = {
	host: GitHost;
	/** Scheme and host name of its website; the token is only ever used with this server. */
	origin: string;
	/** The account or group; on GitLab it can hold subgroups. */
	owner: string;
	name: string;
};

export const repositoryUrl = ({ origin, owner, name }: Repository) => `${origin}/${owner}/${name}`;

/**
 * Reads what people paste: a web or clone address, or `owner/name` on the service they
 * picked. Undefined for anything else, including plain http, which would send the token in
 * the clear.
 */
export function parseRepository(input: string, picked: GitHost): Repository | undefined {
	const text = input
		.trim()
		.replace(/^(?:ssh:\/\/)?git@(?<host>[^:/]+)[:/]/u, 'https://$<host>/')
		.replace(/^(?=[\w-]+(?:\.[\w-]+)+\/[^/]+\/[^/])/u, 'https://');
	let url: URL;
	try {
		url = new URL(text, `${DEFAULT_ORIGINS[picked]}/`);
	} catch {
		return;
	}
	if (url.protocol !== 'https:') return;
	const { origin } = url;
	const host =
		KNOWN_ORIGINS[origin] ?? (GITHUB_ENTERPRISE_CLOUD.test(origin) ? 'github' : picked);
	// Bitbucket's own server product has another API.
	if (host === 'bitbucket' && origin !== DEFAULT_ORIGINS.bitbucket) return;

	let segments: Array<string>;
	try {
		segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
	} catch {
		return;
	}
	if (host === 'gitlab') {
		// Pages inside a project follow a dash; everything before it is groups and the project.
		const page = segments.indexOf('-');
		if (page !== -1) segments = segments.slice(0, page);
	} else segments = segments.slice(0, 2);
	const name = segments.pop()?.replace(/\.git$/u, '');
	const owner = segments.join('/');
	if (!name || !owner || ![...segments, name].every((part) => /^[\w.~-]+$/u.test(part))) return;
	return { host, name, origin, owner };
}

/** Where the API of a repository's server is. */
export function apiBase({ host, origin }: Pick<Repository, 'host' | 'origin'>) {
	if (host === 'bitbucket') return 'https://api.bitbucket.org/2.0';
	if (host === 'gitlab') return `${origin}/api/v4`;
	if (host === 'gitea') return `${origin}/api/v1`;
	if (origin === DEFAULT_ORIGINS.github) return 'https://api.github.com';
	const cloud = GITHUB_ENTERPRISE_CLOUD.exec(origin)?.groups?.name;
	return cloud ? `https://api.${cloud}.ghe.com` : `${origin}/api/v3`;
}

/** The page of the service where a token for this vault is made. */
export function tokenPage(
	host: GitHost,
	repository: Repository | undefined,
	vaultName: string,
): string {
	const origin = repository?.origin ?? DEFAULT_ORIGINS[host];
	switch (host) {
		case 'github': {
			return fineGrainedTokenUrl(apiBase({ host, origin }), vaultName);
		}
		case 'gitlab': {
			return `${origin}/-/user_settings/personal_access_tokens?name=Smart+Sync&scopes=api`;
		}
		case 'gitea': {
			return `${origin}/user/settings/applications`;
		}
		case 'bitbucket': {
			return repository
				? `${repositoryUrl(repository)}/admin/access-tokens`
				: 'https://support.atlassian.com/bitbucket-cloud/docs/repository-access-tokens/';
		}
	}
}
