import type { BlobCacheStore } from './engine/bitbucket.ts';
import type { HostConfig } from './engine/gitea.ts';
import type { Remote } from './engine/remote.ts';
import type { Repository } from './repository';
import { Bitbucket } from './engine/bitbucket.ts';
import { Gitea } from './engine/gitea.ts';
import { GitHub } from './engine/github.ts';
import { GitLab } from './engine/gitlab.ts';
import { apiBase } from './repository';

/** Keeps what a host does not report about its files, so it is looked up only once. */
type FileCache = {
	load: () => Promise<unknown>;
	save: (value: unknown) => Promise<void>;
};

/** The client for a repository's server. */
export default function createRemote(
	repository: Repository,
	token: string,
	cache: FileCache,
): Remote {
	const config: HostConfig = {
		apiBase: apiBase(repository),
		owner: repository.owner,
		repo: repository.name,
		token,
	};
	const getConfig = () => config;
	switch (repository.host) {
		case 'github': {
			return new GitHub(getConfig);
		}
		case 'gitlab': {
			return new GitLab(getConfig, undefined, cache);
		}
		case 'gitea': {
			return new Gitea(getConfig);
		}
		case 'bitbucket': {
			return new Bitbucket(getConfig, cache as BlobCacheStore);
		}
	}
}
