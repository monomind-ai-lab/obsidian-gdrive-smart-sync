import type { Snippet } from '@/modules/i18n';

export type GitTranslations = {
	whereItSyncs: string;
	modeDrive: string;
	modeDriveDescription: string;
	modeGit: string;
	modeGitDescription: string;
	modeBoth: string;
	modeBothDescription: string;
	gitService: string;
	gitServiceDescription: string;
	gitServiceGitea: string;
	repository: string;
	repositoryDescription: string;
	repositoryInvalid: string;
	repositoryMissing: string;
	repositoryNotFound: Snippet<string>;
	accessToken: string;
	accessTokenDescription: Snippet<'github' | 'gitlab' | 'gitea' | 'bitbucket'>;
	createToken: string;
	tokenMissing: Snippet<string>;
	branch: string;
	branchDescription: string;
	branchPlaceholder: string;
	gitConflicts: string;
	gitConflictsDescription: string;
	gitConflictsAuto: string;
	gitConflictsKeepBoth: string;
	gitConflictsLocal: string;
	gitConflictsRemote: string;
	allowPublic: string;
	allowPublicDescription: string;
	publicRefused: Snippet<string>;
	gitConnection: string;
	gitConnectionNever: string;
	gitConnectionLast: Snippet<{ time: string; skipped: number }>;
	gitConnectionFailed: Snippet<{ time: string; error: string }>;
	testGitConnection: string;
	gitConnected: Snippet<{ url: string; isPrivate: boolean }>;
	pullCommand: string;
	pullFrom: Snippet<string>;
	pullDescription: Snippet<string>;
	pull: string;
	pullDeletesOnDrive: string;
	pullDeletesOnDriveDescription: string;
	pullStarted: Snippet<{ service: string; withDrive: boolean }>;
	gitBusy: string;
	pullNeedsBidirectional: string;
	pullNothing: Snippet<string>;
	pulled: Snippet<{ count: number; service: string }>;
	pullFailed: Snippet<{ service: string; reason: string }>;
	push: string;
	pushCommand: string;
	pushTo: Snippet<string>;
	pushDescription: Snippet<{ service: string; time?: string }>;
	pushStarted: Snippet<{ service: string; withDrive: boolean }>;
	pushed: Snippet<{ count: number; service: string }>;
	pushHeld: Snippet<{ count: number; service: string }>;
	pushIncoming: Snippet<{ count: number; service: string }>;
	pushFailed: Snippet<{ service: string; reason: string }>;
	gitAutomatic: Snippet<string>;
	gitAutomaticDescription: Snippet<{ service: string; withDrive: boolean }>;
};

const TOKEN_STEPS = {
	bitbucket:
		'A repository access token with the repository write scope. An Atlassian API token works too, written as email:token.',
	gitea: 'A token with read and write access to repositories.',
	github: 'A fine-grained token for this one repository, with read and write access to Contents.',
	gitlab: 'A personal or project access token with the api scope.',
};

const en: GitTranslations = {
	accessToken: 'Access token',
	accessTokenDescription: (host) =>
		`${TOKEN_STEPS[host]} Kept in this device's secure storage, never synced.`,
	allowPublic: 'Allow a public repository',
	allowPublicDescription:
		'Off, sync refuses a public repository. On, anyone on the internet can read your notes, including old versions.',
	branch: 'Branch',
	branchDescription: 'Leave empty for the default branch of the repository.',
	branchPlaceholder: 'Default branch',
	createToken: 'Create token',
	gitAutomatic: (service) => `Sync with ${service} automatically`,
	gitAutomaticDescription: ({ service, withDrive }) =>
		withDrive
			? `Off, only Push and Pull touch ${service}. On, each sync with Google Drive also pushes. Google Drive syncs the same either way.`
			: `Off, ${service} syncs only when you push, pull or start a sync. On, When to sync decides.`,
	gitBusy: 'A sync is running. Try again when it is done.',
	gitConflicts: 'Conflicts',
	gitConflictsAuto: 'Smart merge',
	gitConflictsDescription:
		'When a note changed here and in the repository. Smart merge combines both edits, and lets you choose where they clash.',
	gitConflictsKeepBoth: 'Keep both versions',
	gitConflictsLocal: 'Keep the vault version',
	gitConflictsRemote: 'Keep the repository version',
	gitConnected: ({ isPrivate, url }) =>
		isPrivate
			? `Connected to ${url}, a private repository.`
			: `Connected to ${url}. This repository is public: anyone can read it.`,
	gitConnection: 'Connection',
	gitConnectionFailed: ({ error, time }) => `Failed at ${time}: ${error}`,
	gitConnectionLast: ({ skipped, time }) =>
		skipped
			? `Last synced at ${time}. Left out ${skipped === 1 ? '1 file' : `${skipped} files`}, such as files over 50 MB; see the sync log.`
			: `Last synced at ${time}.`,
	gitConnectionNever: 'Not synced on this device yet.',
	gitService: 'Service',
	gitServiceDescription:
		'Where the repository is. The address of a self-hosted server goes in Repository.',
	gitServiceGitea: 'Gitea, Forgejo or Codeberg',
	modeBoth: 'Google Drive and GitHub',
	modeBothDescription:
		'Google Drive syncs your devices. Push saves a copy with its history to a private repository when you want it, and Pull brings in what changed there.',
	modeDrive: 'Google Drive (recommended)',
	modeDriveDescription: 'Syncs every kind of file between your devices.',
	modeGit: 'GitHub',
	modeGitDescription:
		'Syncs your devices through a private repository, with the history of every change. Also GitLab, Codeberg, Gitea, Forgejo and Bitbucket. Best for notes: files over 50 MB are left out.',
	publicRefused: (url) =>
		`${url} is public, so anyone could read your notes. Make it private, or turn on Allow a public repository.`,
	pull: 'Pull',
	pullCommand: 'Pull changes from the repository',
	pullDeletesOnDrive: 'Pulled deletions also apply to Google Drive',
	pullDeletesOnDriveDescription:
		'What a pull deletes or renames also goes from Google Drive and your other devices, even with Never delete on Drive on. Files you delete yourself still follow that switch.',
	pullDescription: (service) =>
		`Brings everything that changed on ${service} into the vault, deletions included, after you review it.`,
	pullFailed: ({ reason, service }) => `Pull from ${service} failed: ${reason}`,
	pullFrom: (service) => `Pull from ${service}`,
	pullNeedsBidirectional: 'Set Sync strategy to Bidirectional before you pull.',
	pullNothing: (service) => `Nothing new on ${service}.`,
	pullStarted: ({ service, withDrive }) =>
		withDrive
			? `Syncing with Google Drive, then pulling from ${service}.`
			: `Pulling from ${service}.`,
	pulled: ({ count, service }) =>
		`Pulled ${count === 1 ? '1 change' : `${count} changes`} from ${service}.`,
	push: 'Push',
	pushCommand: 'Push changes to the repository',
	pushDescription: ({ service, time }) =>
		`Saves everything that changed in the vault to ${service}, as one commit. ${time ? `Last push from this device: ${time}.` : 'Not pushed from this device yet.'}`,
	pushFailed: ({ reason, service }) => `Push to ${service} failed: ${reason}`,
	pushHeld: ({ count, service }) =>
		`${count === 1 ? '1 file' : `${count} files`} changed on ${service} too and stayed as they are there. Pull first, then push again.`,
	pushIncoming: ({ count, service }) =>
		`${count === 1 ? '1 change' : `${count} changes`} on ${service} can be pulled.`,
	pushStarted: ({ service, withDrive }) =>
		withDrive
			? `Syncing with Google Drive, then pushing to ${service}.`
			: `Pushing to ${service}.`,
	pushTo: (service) => `Push to ${service}`,
	pushed: ({ count, service }) =>
		count
			? `Pushed ${count === 1 ? '1 change' : `${count} changes`} to ${service}.`
			: `Nothing new to push to ${service}.`,
	repository: 'Repository',
	repositoryDescription:
		'Its address, such as https://github.com/you/notes. Use a private repository for this vault only, the same one on every device.',
	repositoryInvalid: 'Enter the address of a repository, starting with https.',
	repositoryMissing: 'Enter the repository in the plugin settings first.',
	repositoryNotFound: (url) =>
		`${url} was not found. Check the address, and that the token has access to this repository.`,
	testGitConnection: 'Test',
	tokenMissing: (service) => `Enter an access token for ${service} in the plugin settings first.`,
	whereItSyncs: 'Where it syncs',
};

export default en;
