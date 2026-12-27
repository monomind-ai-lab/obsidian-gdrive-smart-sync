// Two devices that sync the same note at the same moment. Whatever the order, no edit may be lost.

import testKit from '$/support/test-kit';
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { driveDevice, FakeDrive } from './two-devices';

const { deferred } = testKit;
const LINES = 'one\ntwo\nthree\nfour\nfive\n';
const EDIT_A = 'ONE\ntwo\nthree\nfour\nfive\n';
const EDIT_B = 'one\ntwo\nthree\nfour\nFIVE\n';
const BOTH = 'ONE\ntwo\nthree\nfour\nFIVE\n';

type DeviceOptions = Parameters<typeof driveDevice>[1];

/** Both devices have the note, and each edits another line of it. */
async function twoEditors(options?: DeviceOptions) {
	const drive = new FakeDrive();
	const [a, b] = [driveDevice(drive, options), driveDevice(drive, options)];
	a.vault.put('Note.md', LINES);
	await a.sync();
	drive.catchUp();
	await b.sync();
	expect(b.texts()).toStrictEqual({ 'Note.md': LINES });
	a.vault.put('Note.md', EDIT_A);
	b.vault.put('Note.md', EDIT_B);
	/** Syncs until everything has arrived everywhere. */
	const settle = async () => {
		for (const device of [a, b, a, b]) {
			drive.catchUp();
			expect((await device.sync()).result).not.toBe('failed');
		}
	};
	const expectBoth = async () => {
		await settle();
		expect(drive.texts()).toStrictEqual({ 'Note.md': BOTH });
		expect(a.texts()).toStrictEqual({ 'Note.md': BOTH });
		expect(b.texts()).toStrictEqual({ 'Note.md': BOTH });
	};
	return { a, b, drive, expectBoth, settle };
}

type Device = ReturnType<typeof driveDevice>;

/** Runs `act` once, right before the device's first request of this kind goes out. */
function interrupt(device: Device, wanted: string, act: () => Promise<unknown>) {
	let done: Promise<unknown> | undefined;
	device.hooks.before = async (kind) => {
		if (kind === wanted) await (done ??= act());
	};
}

test('syncs right after each other: the second sees the first, though Drive lists it late', async () => {
	const { a, b, expectBoth } = await twoEditors();
	await b.sync();
	expect(await a.sync()).toStrictEqual({ result: 'completed' });
	expect(a.texts()['Note.md']).toBe(BOTH);
	await expectBoth();
});

for (const remoteScan of ['changes', 'full'] as const)
	test(`both read the old version, A writes and checks, then B does (${remoteScan})`, async () => {
		const { a, b, drive, expectBoth } = await twoEditors({ remoteScan });
		// B has checked the note and is about to upload when all of A's sync runs, checks included.
		interrupt(b, 'upload', () => a.sync());
		expect(await b.sync()).toStrictEqual({ result: 'completed' });
		// Drive refused what B sent at first, so no version is without A's edit once A made it.
		expect(drive.history('Note.md')).toStrictEqual([LINES, EDIT_A, BOTH]);
		await expectBoth();
	});

test('both have checked the note before either writes, in either order', async () => {
	for (const isAFirst of [true, false]) {
		const { a, b, drive, expectBoth } = await twoEditors();
		const [first, second] = isAFirst ? [a, b] : [b, a];
		const [firstReady, secondReady, firstWrote] = [
			deferred<void>(),
			deferred<void>(),
			deferred<void>(),
		];
		interrupt(first, 'upload', () => {
			firstReady.resolve();
			return secondReady.promise;
		});
		interrupt(second, 'upload', async () => {
			secondReady.resolve();
			await firstReady.promise;
			await firstWrote.promise;
		});
		first.hooks.after = (kind) => {
			if (kind === 'upload') firstWrote.resolve();
		};
		await Promise.all([a.sync(), b.sync()]);
		expect(drive.history('Note.md').at(-1)).toBe(BOTH);
		await expectBoth();
	}
});

test('edits that clash wait for a choice, with both versions still there', async () => {
	const { a, b, drive, settle } = await twoEditors();
	a.vault.put('Note.md', 'from A\n');
	b.vault.put('Note.md', 'from B\n');
	interrupt(b, 'upload', () => a.sync());
	await b.sync();
	expect(Object.keys(b.settings.waitingConflicts)).toStrictEqual(['Note.md']);
	expect(b.texts()).toStrictEqual({ 'Note.md': 'from B\n' });
	expect(drive.texts()).toStrictEqual({ 'Note.md': 'from A\n' });
	await settle();
	expect(a.texts()).toStrictEqual({ 'Note.md': 'from A\n' });
	expect(b.texts()).toStrictEqual({ 'Note.md': 'from B\n' });
	b.choose('both');
	await b.sync({ choose: true });
	await settle();
	expect(Object.values(a.texts()).toSorted()).toStrictEqual(['from A\n', 'from B\n']);
	expect(a.texts()).toStrictEqual(b.texts());
});

test('three devices at once: every edit is in a note', async () => {
	const { a, b, drive, settle } = await twoEditors();
	const c = driveDevice(drive);
	await c.sync();
	c.vault.put('Note.md', 'one\ntwo\nTHREE\nfour\nfive\n');
	interrupt(c, 'upload', () => a.sync());
	interrupt(b, 'upload', () => c.sync());
	await b.sync();
	await settle();
	drive.catchUp();
	await c.sync();
	await settle();
	const all = Object.values(drive.texts()).join('');
	for (const edit of ['ONE', 'THREE', 'FIVE']) expect(all).toContain(edit);
	expect(a.texts()).toStrictEqual(drive.texts());
	expect(b.texts()).toStrictEqual(drive.texts());
	expect(c.texts()).toStrictEqual(drive.texts());
});

for (const useTrash of [true, false])
	test(`one deletes while the other writes: the edit stays (trash ${useTrash})`, async () => {
		for (const deleteFirst of [true, false]) {
			const { a, b, drive, settle } = await twoEditors({ useTrash });
			a.vault.remove('Note.md');
			if (deleteFirst) {
				interrupt(b, 'upload', () => a.sync());
				await b.sync();
			} else {
				interrupt(a, 'patch', () => b.sync());
				await a.sync();
			}
			await settle();
			const expected = { 'Note.md': EDIT_B };
			expect(drive.texts()).toStrictEqual(expected);
			expect(a.texts()).toStrictEqual(expected);
			expect(b.texts()).toStrictEqual(expected);
		}
	});

test('one renames and edits while the other writes: one note with both edits', async () => {
	for (const wanted of ['get', 'patch', 'upload']) {
		const { a, b, drive, settle } = await twoEditors();
		a.vault.rename('Note.md', 'New.md');
		a.settings.renames['New.md'] = 'Note.md';
		interrupt(a, wanted, () => b.sync());
		await a.sync();
		await settle();
		expect(drive.texts()).toStrictEqual({ 'New.md': BOTH });
		expect(a.texts()).toStrictEqual({ 'New.md': BOTH });
		expect(b.texts()).toStrictEqual({ 'New.md': BOTH });
	}
});

test('an upload whose answer never came is not taken for the other device', async () => {
	const { a, b, expectBoth } = await twoEditors();
	b.hooks.after = (kind) => {
		if (kind !== 'upload') return;
		b.hooks.after = () => {};
		throw new Error('offline');
	};
	expect((await b.sync()).result).toBe('failed');
	await a.sync();
	expect(b.settings.waitingConflicts).toStrictEqual({});
	await expectBoth();
});

/** Two devices with an empty vault that sync with one Drive. */
function twoDevices(options?: DeviceOptions) {
	const drive = new FakeDrive();
	const [a, b] = [driveDevice(drive, options), driveDevice(drive, options)];
	const settle = async () => {
		for (const device of [a, b, a, b]) {
			drive.catchUp();
			expect((await device.sync()).result).not.toBe('failed');
		}
	};
	return { a, b, drive, settle };
}

test('both create a note with the same name: the texts are merged or wait for a choice', async () => {
	const { a, b, drive, settle } = twoDevices();
	a.vault.put('New.md', 'from A\n');
	b.vault.put('New.md', 'from B\n');
	a.vault.put('Same.md', 'the same\n');
	b.vault.put('Same.md', 'the same\n');
	interrupt(b, 'create', () => a.sync());
	await b.sync();
	expect(drive.list()).toHaveLength(4);
	await settle();
	// One of the two gave way, and that device still has its text.
	expect(drive.texts()['New.md']).toBe('from A\n');
	expect(drive.list().filter(([path]) => path === 'New.md')).toHaveLength(1);
	expect(a.texts()['New.md']).toBe('from A\n');
	expect(b.texts()['New.md']).toBe('from B\n');
	expect(Object.keys(b.settings.waitingConflicts)).toStrictEqual(['New.md']);
	b.choose('both');
	await b.sync({ choose: true });
	await settle();
	expect(Object.values(a.texts()).toSorted()).toStrictEqual([
		'from A\n',
		'from B\n',
		'the same\n',
	]);
	expect(b.texts()).toStrictEqual(a.texts());
});

test('of two equal notes one goes, and a later edit is no question', async () => {
	const { a, b, drive, settle } = twoDevices();
	a.vault.put('Same.md', 'the same\n');
	b.vault.put('Same.md', 'the same\n');
	interrupt(b, 'create', () => a.sync());
	await b.sync();
	expect(drive.list()).toHaveLength(2);
	a.vault.put('Same.md', 'edited by A\n');
	await settle();
	expect(drive.list()).toStrictEqual([['Same.md', 'edited by A\n']]);
	expect(b.texts()).toStrictEqual({ 'Same.md': 'edited by A\n' });
	expect(b.settings.waitingConflicts).toStrictEqual({});
});

test('both create the same folder: it is one folder, and nothing in it is removed', async () => {
	const { a, b, drive, settle } = twoDevices();
	const everything = { 'Plan/a.md': 'from A\n', 'Plan/b.md': 'from B\n' };
	for (const [device, name, text] of [
		[a, 'Plan/a.md', 'from A\n'],
		[b, 'Plan/b.md', 'from B\n'],
	] as const)
		device.vault.put(name, text);

	interrupt(b, 'create', () => a.sync());
	await b.sync();
	await settle();
	expect(a.texts()).toStrictEqual(everything);
	expect(b.texts()).toStrictEqual(everything);
	expect(drive.texts()).toStrictEqual(everything);
	// Both folders go when the folder is deleted.
	a.vault.remove('Plan/');
	await settle();
	expect(drive.list()).toStrictEqual([]);
	expect(b.texts()).toStrictEqual({});
});

/** Runs `act` once, right before a request that `matches`, and holds up everything after it. */
const interruptAt = (
	device: Device,
	matches: (kind: string, name: string) => boolean,
	act: () => Promise<unknown>,
) => {
	let done: Promise<unknown> | undefined;
	device.hooks.before = async (kind, name) => {
		if (done || matches(kind, name)) await (done ??= act());
	};
};

/** Both devices have a folder. A deletes it, while B edits one of its notes and adds others. */
async function folderDeletion(options: DeviceOptions, isDeletedByA = true) {
	const { a, b, drive, settle } = twoDevices(options);
	a.vault.put('Plan/edited.md', 'old\n');
	a.vault.put('Plan/other.md', 'other\n');
	a.vault.put('Plan/deep/old.md', 'old\n');
	await a.sync();
	drive.catchUp();
	await b.sync();
	b.vault.put('Plan/edited.md', 'edited by B\n');
	b.vault.put('Plan/added.md', 'added by B\n');
	b.vault.put('Plan/deep/added.md', 'added deeper by B\n');
	if (isDeletedByA) a.vault.remove('Plan/');
	const expectKept = async () => {
		await settle();
		const expected = {
			'Plan/added.md': 'added by B\n',
			'Plan/deep/added.md': 'added deeper by B\n',
			'Plan/edited.md': 'edited by B\n',
		};
		expect(b.texts()).toStrictEqual(expected);
		expect(a.texts()).toStrictEqual(expected);
		expect(Object.fromEntries(drive.list())).toStrictEqual(expected);
		// Nor twice.
		expect(drive.list()).toHaveLength(3);
	};
	return { a, b, drive, expectKept, settle };
}

for (const useTrash of [true, false])
	for (const remoteScan of ['changes', 'full'] as const) {
		const mode = `trash ${useTrash}, ${remoteScan}`;
		test(`a folder is deleted before the edits in it are sent (${mode})`, async () => {
			const { a, b, expectKept } = await folderDeletion({ remoteScan, useTrash });
			const isWrite = (kind: string) => kind === 'upload' || kind === 'create';
			interruptAt(b, isWrite, () => a.sync());
			await b.sync();
			await expectKept();
		});

		test(`a folder is deleted after the edits in it are sent (${mode})`, async () => {
			for (const at of ['edited.md', 'deep', 'Plan']) {
				const { a, b, expectKept } = await folderDeletion({ remoteScan, useTrash });
				interruptAt(
					a,
					(kind, name) => kind === 'patch' && name === at,
					() => b.sync(),
				);
				await a.sync();
				await expectKept();
			}
		});

		test(`a folder and the edits in it are sent at the same moment (${mode})`, async () => {
			const { a, b, expectKept } = await folderDeletion({ remoteScan, useTrash });
			const [aReady, bReady] = [deferred<void>(), deferred<void>()];
			interrupt(a, 'patch', () => {
				aReady.resolve();
				return bReady.promise;
			});
			interruptAt(
				b,
				(kind) => kind === 'upload' || kind === 'create',
				() => {
					bReady.resolve();
					return aReady.promise;
				},
			);
			await Promise.all([a.sync(), b.sync()]);
			await expectKept();
		});
	}

test('an edit sent between the deletion of its note and that of the folder is kept', async () => {
	// B looked at the note before A deleted it, or only afterwards.
	for (const hasLooked of [true, false])
		for (const isListingLate of [true, false]) {
			const { a, b, drive, expectKept, settle } = await folderDeletion({});
			drive.isListingLate = isListingLate;
			const [aReady, bLooked, bDone] = [deferred<void>(), deferred<void>(), deferred<void>()];
			let before: Array<string> = [];
			interruptAt(
				a,
				(kind, name) => kind === 'patch' && name === 'Plan',
				() => {
					before = drive.list().map(([path]) => path);
					aReady.resolve();
					return bDone.promise;
				},
			);
			const last = hasLooked ? 'upload' : 'get';
			b.hooks.before = async (kind, name) => {
				if (kind === last && name === 'edited.md') bLooked.resolve();
				else if (kind !== 'create') return;
				await aReady.promise;
			};
			const syncOfB = b.sync();
			await bLooked.promise;
			const syncOfA = a.sync();
			expect((await syncOfB).result).toBe('completed');
			// The old note is gone, the edit is a new one, and the folder is still there.
			expect(before).not.toContain('Plan/edited.md');
			expect(drive.texts()['Plan/edited.md']).toBe('edited by B\n');
			bDone.resolve();
			await syncOfA;
			if (isListingLate) await settle();
			await expectKept();
		}
});

test('a note added to a deleted folder comes back once Drive lists it', async () => {
	for (const isAFirst of [true, false]) {
		const { a, b, drive, settle } = await folderDeletion({});
		drive.isListingLate = true;
		interruptAt(
			a,
			(kind, name) => kind === 'patch' && name === 'deep',
			() => b.sync(),
		);
		await a.sync();
		if (!isAFirst) await b.sync();
		await settle();
		await settle();
		expect(drive.texts()).toMatchObject({
			'Plan/added.md': 'added by B\n',
			'Plan/deep/added.md': 'added deeper by B\n',
		});
		expect(a.texts()).toStrictEqual(drive.texts());
		expect(b.texts()).toStrictEqual(drive.texts());
	}
});

/** Runs `act` when A has deleted all it knew in the folder, and is about to delete the folder. */
const beforeFolderGoes = (a: Device, act: () => Promise<unknown>) =>
	interruptAt(a, (kind, name) => kind === 'patch' && name === 'Plan', act);

for (const remoteScan of ['changes', 'full'] as const)
	test(`the device that deleted the folder closes, and Drive lists the edit late (${remoteScan})`, async () => {
		for (const hasRestarted of [true, false])
			for (const isListed of [true, false]) {
				const { a, b, drive } = await folderDeletion({ remoteScan });
				b.vault.remove('Plan/deep/added.md');
				drive.isListingLate = true;
				beforeFolderGoes(a, () => b.sync());
				await a.sync();
				expect(drive.list()).toStrictEqual([]);
				// A never syncs again. B does, before or after Drive lists its notes.
				if (hasRestarted) b.restart();
				if (isListed) drive.catchUp();
				const kept = { 'Plan/added.md': 'added by B\n', 'Plan/edited.md': 'edited by B\n' };
				for (let round = 0; round < 3; round++) {
					expect((await b.sync()).result).not.toBe('failed');
					// What A did delete goes once Drive lists that.
					if (isListed) expect(b.texts()).toStrictEqual(kept);
					else expect(b.texts()).toMatchObject(kept);
					if (isListed) expect(drive.texts()).toStrictEqual(kept);
				}
				// Drive lists everything at last, with A still closed.
				drive.catchUp();
				await b.sync();
				expect(b.texts()).toStrictEqual(kept);
				expect(drive.texts()).toStrictEqual(kept);
				// When A is back, it gets them too.
				a.restart();
				drive.catchUp();
				await a.sync();
				await b.sync();
				expect(a.texts()).toStrictEqual(kept);
				expect(b.texts()).toStrictEqual(kept);
				expect(drive.list()).toHaveLength(2);
			}
	});

test('the deleting device restores the folder after a restart too', async () => {
	const { a, b, drive } = await folderDeletion({});
	b.vault.remove('Plan/deep/added.md');
	drive.isListingLate = true;
	beforeFolderGoes(a, () => b.sync());
	await a.sync();
	a.restart();
	drive.catchUp();
	await a.sync();
	expect(a.texts()).toStrictEqual({
		'Plan/added.md': 'added by B\n',
		'Plan/edited.md': 'edited by B\n',
	});
});

test('a third device that already had the edit keeps it, though the other two are closed', async () => {
	const { a, b, drive } = await folderDeletion({});
	b.vault.remove('Plan/deep/added.md');
	const c = driveDevice(drive);
	beforeFolderGoes(a, async () => {
		await b.sync();
		drive.catchUp();
		await c.sync();
		drive.hide('added.md');
		drive.hide('edited.md');
	});
	await a.sync();
	expect(drive.list()).toStrictEqual([]);
	c.restart();
	drive.catchUp();
	await c.sync();
	const kept = { 'Plan/added.md': 'added by B\n', 'Plan/edited.md': 'edited by B\n' };
	expect(c.texts()).toStrictEqual(kept);
	expect(drive.texts()).toStrictEqual(kept);
});

/** Lets the time pass in which a deletion elsewhere may not know of the last edits. */
const later = () => setSystemTime(Date.now() + 11 * 60_000);
afterEach(() => setSystemTime());

test('a folder that a person deletes in Drive goes everywhere, also after a restored one', async () => {
	for (const hasRestarted of [true, false]) {
		const { a, b, drive, expectKept, settle } = await folderDeletion({});
		beforeFolderGoes(a, () => b.sync());
		await a.sync();
		await expectKept();
		later();
		await settle();
		drive.trash('Plan');
		if (hasRestarted) for (const device of [a, b]) device.restart();
		await settle();
		expect(drive.list()).toStrictEqual([]);
		expect(a.texts()).toStrictEqual({});
		expect(b.texts()).toStrictEqual({});
		setSystemTime();
	}
});

/** Deletions that do not look whether something was edited: in Drive, or by earlier versions. */
const blindDeletions: Record<string, (drive: FakeDrive) => void> = {
	'by hand': (drive) => drive.trash('Plan'),
	'file by file': (drive) => {
		for (const name of ['other.md', 'old.md', 'deep', 'Plan']) drive.trash(name);
	},
	'for good': (drive) => drive.erase('Plan'),
};

for (const [how, act] of Object.entries(blindDeletions))
	for (const remoteScan of ['changes', 'full'] as const)
		test(`edits in a folder deleted ${how} are kept (${remoteScan})`, async () => {
			const edits = {
				'Plan/added.md': 'added by B\n',
				'Plan/deep/added.md': 'added deeper by B\n',
				'Plan/edited.md': 'edited by B\n',
			};
			for (const hasRestarted of [true, false])
				for (const at of ['before', 'during', 'after', 'later']) {
					const { a, b, drive, settle } = await folderDeletion({ remoteScan }, false);
					// What was there before is not new to anybody.
					later();
					await a.sync();
					if (at === 'before') act(drive);
					if (at === 'during')
						interruptAt(
							b,
							(kind) => kind === 'upload',
							() => Promise.resolve(act(drive)),
						);
					await b.sync();
					if (at === 'later') {
						// Listed already, but by nobody else.
						drive.catchUp();
						await b.sync();
					}
					if (at === 'after' || at === 'later') act(drive);
					drive.catchUp();
					if (hasRestarted) b.restart();
					// The other device may be closed.
					expect((await b.sync()).result).not.toBe('failed');
					expect(b.texts()).toMatchObject(edits);
					drive.catchUp();
					await b.sync();
					expect(b.texts()).toStrictEqual(edits);
					expect(drive.texts()).toStrictEqual(edits);
					await settle();
					expect(a.texts()).toStrictEqual(edits);
					expect(b.texts()).toStrictEqual(edits);
					expect(drive.list()).toHaveLength(3);
					expect(drive.folders()).toStrictEqual(['Plan', 'Plan/deep']);
					// Deleted again by who knows of them, they stay away.
					a.vault.remove('Plan/');
					await settle();
					for (const device of [a, b]) device.restart();
					await settle();
					expect(drive.list()).toStrictEqual([]);
					expect(b.texts()).toStrictEqual({});
					setSystemTime();
				}
		});

test('a note deleted by hand right after an edit is kept, but not one deleted by a device', async () => {
	for (const isByHand of [true, false]) {
		const { a, b, drive, settle } = twoDevices();
		b.vault.put('Note.md', 'text\n');
		await b.sync();
		drive.catchUp();
		await a.sync();
		if (isByHand) drive.trash('Note.md');
		else {
			a.vault.remove('Note.md');
			await a.sync();
		}
		b.restart();
		await settle();
		const expected: Record<string, string> = isByHand ? { 'Note.md': 'text\n' } : {};
		expect(b.texts()).toStrictEqual(expected);
		expect(a.texts()).toStrictEqual(expected);
		expect(drive.texts()).toStrictEqual(expected);
	}
});

test('an edit is kept when its folder is renamed here before the deletion', async () => {
	const { a, b, drive, settle } = twoDevices();
	b.vault.put('Plan/Note.md', 'text\n');
	await b.sync();
	b.vault.remove('Plan/');
	b.vault.put('Trip/Note.md', 'text\n');
	Object.assign(b.settings.renames, { 'Trip/Note.md': 'Plan/Note.md' });
	drive.catchUp();
	await b.sync();
	expect(drive.texts()).toStrictEqual({ 'Trip/Note.md': 'text\n' });
	drive.trash('Trip');
	b.restart();
	await settle();
	expect(b.texts()).toStrictEqual({ 'Trip/Note.md': 'text\n' });
	expect(a.texts()).toStrictEqual({ 'Trip/Note.md': 'text\n' });
});

test('an edit in a deleted folder is not replaced by a new note of that name', async () => {
	const { a, b, drive } = await folderDeletion({});
	await b.sync();
	drive.catchUp();
	drive.trash('Plan');
	drive.catchUp();
	await a.sync();
	a.vault.put('Plan/edited.md', 'new by A\n');
	await a.sync();
	drive.catchUp();
	await b.sync();
	// Nothing in common: it waits for a choice.
	expect(b.texts()['Plan/edited.md']).toBe('edited by B\n');
	expect(drive.texts()['Plan/edited.md']).toBe('new by A\n');
	expect(Object.keys(b.settings.waitingConflicts)).toStrictEqual(['Plan/edited.md']);
});

test('an earlier edit does not come back when another device had changed the note since', async () => {
	const { a, b, drive } = await folderDeletion({}, false);
	// A made the note, and has been closed since.
	await b.sync();
	drive.catchUp();
	later();
	await b.sync();
	drive.trash('Plan');
	drive.catchUp();
	a.restart();
	await a.sync();
	expect(a.texts()).not.toHaveProperty(['Plan/edited.md']);
	expect(Object.keys(a.settings.waitingConflicts)).toStrictEqual([]);
});

test('a preview keeps an edit in a deleted folder, and changes nothing', async () => {
	const { b, drive } = await folderDeletion({});
	await b.sync();
	drive.catchUp();
	drive.trash('Plan');
	drive.catchUp();
	await b.sync({ preview: true });
	expect(drive.list()).toStrictEqual([]);
	await b.sync();
	expect(b.texts()['Plan/edited.md']).toBe('edited by B\n');
	expect(drive.texts()['Plan/edited.md']).toBe('edited by B\n');
});

test('a folder moved out of the vault on Drive is gone here too', async () => {
	const { b, drive } = await folderDeletion({});
	await b.sync();
	drive.catchUp();
	drive.moveOut('Plan');
	drive.catchUp();
	await b.sync();
	expect(b.texts()).toStrictEqual({});
});

test('a new note that a full scan does not list yet is not removed', async () => {
	const { b, drive } = twoDevices({ remoteScan: 'full' });
	await b.sync();
	drive.isListingLate = true;
	b.vault.put('New.md', 'new\n');
	await b.sync();
	for (const hasRestarted of [false, true, true]) {
		if (hasRestarted) b.restart();
		await b.sync();
		expect(b.texts()).toStrictEqual({ 'New.md': 'new\n' });
	}
});

for (const remoteScan of ['changes', 'full'] as const)
	test(`a deleted folder does not take what the device never had (${remoteScan})`, async () => {
		const limits = {
			'by a filter': { exclusionRules: [{ caseSensitive: false, expr: '*.pdf' }] },
			'by their size': { maxFileSize: { enabled: true, value: 6 } },
		};
		for (const settings of Object.values(limits)) {
			const { a, b, drive, settle } = twoDevices({ remoteScan });
			Object.assign(a.settings, settings);
			b.vault.put('Plan/note.md', 'note\n');
			b.vault.put('Plan/deep/file.pdf', 'a large file\n');
			b.vault.put('Plan/other/note.md', 'note\n');
			await b.sync();
			await settle();
			expect(a.texts()).toStrictEqual({
				'Plan/note.md': 'note\n',
				'Plan/other/note.md': 'note\n',
			});
			a.vault.remove('Plan/');
			await settle();
			const left = { 'Plan/deep/file.pdf': 'a large file\n' };
			expect(a.texts()).toStrictEqual({});
			expect(b.texts()).toStrictEqual(left);
			expect(drive.texts()).toStrictEqual(left);
			expect(drive.folders()).toStrictEqual(['Plan', 'Plan/deep']);
			// Nothing is left to do.
			expect((await a.sync()).result).toBe('noop');
			// In the other direction, what only one device has stays there.
			a.vault.put('Own/file.pdf', 'never synced\n');
			a.vault.put('Own/note.md', 'note\n');
			await settle();
			b.vault.remove('Own/');
			await settle();
			expect(a.texts()).toStrictEqual({ 'Own/file.pdf': 'never synced\n' });
			expect((await a.sync()).result).toBe('noop');
		}
	});

test('a deleted folder does not take another version of a note in it', async () => {
	const { a, b, drive, settle } = twoDevices({ remoteScan: 'full' });
	a.vault.put('Plan/note.md', 'by A\n');
	await a.sync();
	b.vault.put('Plan/note.md', 'by B\n');
	// B makes its note at a moment that Drive does not list A's.
	drive.hide('note.md');
	drive.hide('Plan');
	await b.sync();
	drive.catchUp();
	expect(drive.list()).toHaveLength(2);
	a.vault.remove('Plan/');
	await a.sync();
	expect(drive.list()).toStrictEqual([['Plan/note.md', 'by B\n']]);
	await settle();
	expect(a.texts()).toStrictEqual({ 'Plan/note.md': 'by B\n' });
	expect(b.texts()).toStrictEqual({ 'Plan/note.md': 'by B\n' });
});
