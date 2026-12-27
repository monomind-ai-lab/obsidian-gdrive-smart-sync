/** Another device changed a file after this sync listed it, so the sync left it alone. */
export default class RemoteChangedError extends Error {
	override readonly name = 'RemoteChangedError';
	constructor(
		key: string,
		/** It was deleted there. */
		readonly isGone = false,
	) {
		super(`"${key}" was changed on the remote while the sync ran, so it is compared again.`);
	}
}
