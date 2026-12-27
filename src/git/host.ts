import type { App } from 'obsidian';
import { Platform } from 'obsidian';
import type { ConflictDesk } from '@/sync/conflict-desk';
import type { GlobMatchRule } from '@/types';
import { prepareGlobMatch } from '@/utils/glob-match';
import type { Codec } from './engine/codec.ts';
import type { Remote } from './engine/remote.ts';
import type { SyncHost } from './engine/sync.ts';
import type { SyncState } from './engine/types.ts';
import type { Repository } from './repository';
import type { GitSettings } from './setting';
import answerConflicts from './conflicts';
import { DEFAULT_SETTINGS } from './engine/types.ts';

const MB = 1024 ** 2;
/** Git hosts refuse, or are slow with, files much larger than this. */
const MAX_FILE_SIZE_MB = 50;
/** Exported settings can hold sealed sign-ins, which a repository would keep forever. */
const SETTINGS_EXPORT = /(?:^|\/)Smart Sync settings [^/]*\.json$/u;

/** The core settings that decide which files sync. */
export type FileRules = {
	inclusionRules: Array<GlobMatchRule>;
	exclusionRules: Array<GlobMatchRule>;
	exportLogsDirectory: string;
	maxFileSize: { enabled: boolean; value: number };
};

export type HostOptions = {
	app: App;
	rules: FileRules;
	settings: Pick<GitSettings, 'conflicts'>;
	repository: Repository;
	branch: string;
	/** True while the repository is only a backup, and never changes the vault. */
	backup: boolean;
	/** True when another storage syncs the vault too, and may bring in files deleted here. */
	shared: boolean;
	remote: Remote;
	codec: Codec;
	state: SyncState;
	log: (line: string) => void;
	saveState: () => Promise<void>;
	desk: ConflictDesk;
	/** The Git host's name, for the user. */
	service: string;
	isStopped: () => boolean;
	confirmDeletes: SyncHost['confirmDeletes'];
	hadVersion: NonNullable<SyncHost['hadVersion']>;
	progress: NonNullable<SyncHost['progress']>;
};

/** Commits name the device by its kind only: a computer's own name often holds a person's. */
export function deviceName() {
	if (Platform.isIosApp) return Platform.isTablet ? 'iPad' : 'iPhone';
	if (Platform.isAndroidApp) return 'Android';
	if (Platform.isMacOS) return 'macOS';
	if (Platform.isWin) return 'Windows';
	return 'Linux';
}

/** What the engine asks of the plugin, for one sync. */
export function createHost(options: HostOptions): SyncHost {
	const { app, backup, codec, remote, repository, rules, settings } = options;
	const { exclusionRules, exportLogsDirectory, inclusionRules, maxFileSize } = rules;
	const match = prepareGlobMatch(inclusionRules, exclusionRules);
	const largest = maxFileSize.enabled ? maxFileSize.value / MB : Infinity;
	return {
		accepts: (path) =>
			match(path) === 'include' &&
			!path.startsWith(exportLogsDirectory || '/') &&
			!SETTINGS_EXPORT.test(path),
		acceptsSignature: () =>
			JSON.stringify([inclusionRules, exclusionRules, exportLogsDirectory]),
		app,
		askConflict: answerConflicts(app, options.desk, options.service),
		backupMirror: backup,
		codec: () => codec,
		confirmDeletes: options.confirmDeletes,
		conflictWaits: options.desk.stillWaits,
		deviceName,
		findDeletions: options.shared,
		gh: remote,
		hadVersion: options.hadVersion,
		isUnloaded: options.isStopped,
		log: options.log,
		progress: options.progress,
		saveState: options.saveState,
		settings: {
			...DEFAULT_SETTINGS,
			branch: options.branch,
			conflictStrategy: settings.conflicts === 'auto' ? 'ask' : settings.conflicts,
			// The plugin asks about deletions itself. A backup follows a sync that already asked.
			deleteGuardEnabled: !backup,
			deleteGuardMin: 0,
			deleteGuardPercent: 0,
			excludePatterns: '',
			keepEmptyFolders: false,
			maxFileSizeMB: Math.min(largest, MAX_FILE_SIZE_MB),
			owner: repository.owner,
			repo: repository.name,
		},
		state: options.state,
		stateFilePath: `${app.vault.configDir}/plugins/gdrive-smart-sync/sync-state.json`,
		windows: Platform.isWin,
	};
}
