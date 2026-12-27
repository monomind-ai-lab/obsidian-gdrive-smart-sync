// A problem report for the Bug form: versions, settings without secrets or private
// values, the last sync and the end of the log. Built on the device and shown in a window
// for the user to copy; the plugin sends it nowhere.

const LOG_LINES = 300;
const SET = '<set>';

type Settings = Record<string, unknown> & { modules?: Record<string, Record<string, unknown>> };

const mark = (value: unknown) => (value ? SET : '');

/** A copy of the settings with secrets, addresses and file names replaced or counted. */
export function sanitizeSettings(settings: Settings): Record<string, unknown> {
	const copy = structuredClone(settings);
	for (const key of ['webhookOnStart', 'webhookOnFinish'])
		if (key in copy) copy[key] = mark(copy[key]);
	if (Array.isArray(copy.customHeaders))
		copy.customHeaders = (copy.customHeaders as Array<{ key: string; type: string }>).map(
			({ key, type }) => ({ key, type, value: SET }),
		);
	const kept = copy.keptOnRemote as Record<string, string> | undefined;
	if (kept) copy.keptOnRemote = `${Object.keys(kept).length} file(s)`;
	const passedOn = copy.passedOnDeletions as object | undefined;
	if (passedOn) copy.passedOnDeletions = `${Object.keys(passedOn).length} file(s)`;
	const waiting = copy.waitingConflicts as object | undefined;
	if (waiting) copy.waitingConflicts = `${Object.keys(waiting).length} file(s)`;
	const skip = copy.skipState as { skipped?: Array<string> } | undefined;
	if (skip) copy.skipState = `${skip.skipped?.length ?? 0} file(s) skipped`;
	// Raw errors can name files; the report keeps results and counts.
	if (Array.isArray(copy.syncHistory))
		copy.syncHistory = (copy.syncHistory as Array<Record<string, unknown>>)
			.slice(0, 10)
			.map(({ error: _error, ...rest }) => rest);
	const gdrive = copy.modules?.gdrive;
	if (gdrive)
		for (const key of ['clientId', 'accountEmail', 'userId'])
			if (key in gdrive) gdrive[key] = mark(gdrive[key]);
	const git = copy.modules?.git;
	if (git) for (const key of ['repository', 'branch']) if (key in git) git[key] = mark(git[key]);
	return copy;
}

/** Hides the repository, which errors and the log name by its address or as `owner/name`. */
function hideRepository(report: string, settings: Settings) {
	const address = settings.modules?.git?.repository;
	if (typeof address !== 'string' || !address) return report;
	const name = address.split('/').slice(3).join('/');
	const hidden = report.replaceAll(address, '<repository>');
	return name ? hidden.replaceAll(name, '<repository>') : hidden;
}

export function buildReport(input: {
	plugin: string;
	obsidian: string;
	platform: string;
	settings: Settings;
	log: string;
}) {
	const tail = input.log.split('\n').slice(-LOG_LINES).join('\n');
	const report = [
		'## Environment',
		'',
		`- Smart Sync: ${input.plugin}`,
		`- Obsidian: ${input.obsidian}`,
		`- Platform: ${input.platform}`,
		'',
		'## Settings (secrets removed)',
		'',
		'```json',
		JSON.stringify(sanitizeSettings(input.settings), undefined, 2),
		'```',
		'',
		`## Log (last ${LOG_LINES} lines)`,
		'',
		'```',
		tail,
		'```',
	].join('\n');
	return hideRepository(report, input.settings);
}
