import type { Stat, Binary, FileStat } from '@/types';
import type { ListReporter, RootFs } from '../interface';
import type { VaultRequest } from './request';
import EditGuard from './edit-guard';
import { TEMP_FOLDER } from './request';

const MAX_WRITE_TRIAL = 5;

async function getFileUid(fs: VaultFs, key: string): Promise<string>;
async function getFileUid(
	fs: VaultFs,
	key: string,
	expectedSize: number,
): Promise<string | undefined>;
async function getFileUid(
	fs: VaultFs,
	key: string,
	expectedSize?: number,
): Promise<string | undefined> {
	const stat = await fs.stat(key);
	if (stat.isDir) throw new Error(`File "${key}" not found!`);
	if (expectedSize !== undefined && stat.size !== expectedSize) return undefined;
	return stat.uid;
}

export default class VaultFs implements RootFs {
	private readonly guard = new EditGuard((key) => this.stat(key));

	constructor(
		private readonly request: VaultRequest,
		private readonly name: string,
	) {}

	getUid(): string {
		return `obsidian-vault~${this.name}`;
	}

	read(key: string): Promise<Binary> {
		return this.request(key);
	}

	readStream(key: string, { size }: FileStat) {
		return this.request(key, { method: 'GET_STREAM', size });
	}

	async write(key: string, value: Binary): Promise<string> {
		await this.guard.check(key);
		// On Android, vault.create can intermittently write an empty file, so verify and retry.
		let uid: string | undefined;
		let trial = 0;
		do {
			await this.request(key, { key, method: 'PUT', value });
			uid = await getFileUid(this, key, value.byteLength);
			trial++;
		} while (!uid && trial < MAX_WRITE_TRIAL);
		if (!uid) throw new Error('File write fails repeatedly, this is a known Android bug.');
		this.guard.wrote(key);
		return uid;
	}

	async writeStream(key: string, value: ReadableStream<Binary>): Promise<string> {
		const tempPath = `${TEMP_FOLDER}/${crypto.randomUUID()}.part`;
		const reader = value.getReader();
		if (!(await this.exists(TEMP_FOLDER))) await this.mkdir(TEMP_FOLDER);
		try {
			while (true) {
				const result = await reader.read();
				if (result.done) break;
				await this.request(tempPath, { method: 'APPEND', value: result.value });
			}
			// Only now: the file may have been edited while the new one came in.
			await this.guard.check(key);
			if (await this.exists(key))
				await this.request(key, { method: 'DELETE', trash: 'permanent' });
			await this.move(tempPath, key);
			this.guard.wrote(key);
			return await getFileUid(this, key);
		} catch (error) {
			await Promise.all([
				reader.cancel(),
				this.request(tempPath, {
					ignoreCancellation: true,
					method: 'DELETE',
					trash: 'permanent',
				}),
			]).catch(() => {});
			throw error;
		} finally {
			reader.releaseLock();
		}
	}

	async delete(key: string): Promise<void> {
		// A deleted folder takes its files along, so one edited file keeps all of it.
		await Promise.all((await this.filesIn(key)).map((file) => this.guard.check(file)));
		await this.request(key, { method: 'DELETE' });
	}

	/** The file itself, or every file in a folder. */
	private async filesIn(key: string): Promise<Array<string>> {
		if (!key.endsWith('/')) return [key];
		const { files, folders } = await this.request(key, { method: 'LIST' });
		const nested = await Promise.all(folders.map((folder) => this.filesIn(folder)));
		return [...files, ...nested.flat()];
	}

	// An edit moves along with its file, so there is nothing to guard.
	async move(oldKey: string, newKey: string): Promise<void> {
		await this.request(oldKey, { destination: newKey, method: 'MOVE' });
		this.guard.moved(oldKey);
	}

	mkdir(key: string): Promise<void> {
		return this.request(key, { method: 'MKDIR' });
	}

	exists(key: string) {
		return this.request(key, { method: 'EXISTS' });
	}

	async list(key: string, reporter: ListReporter): Promise<Array<Stat>> {
		this.guard.start();
		const result: Array<Stat> = [];
		let completed = 1;
		let total = 1;
		const visit = async (dir: string) => {
			const { files, folders } = await this.request(dir, { cached: false, method: 'LIST' });
			completed++;
			total += files.length + folders.length;
			await Promise.all([
				...files.map(async (p) => {
					if ((await reporter({ completed, current: p, total })) === 'exclude') {
						completed++;
						return;
					}
					const stat = await this.stat(p);
					this.guard.saw(stat);
					result.push(stat);
					completed++;
				}),
				...folders.map(async (p) => {
					const report = await reporter({ completed, current: p, total });
					if (report !== 'advance') completed++;
					if (report === 'exclude') return;
					result.push({ isDir: true, key: p });
					if (report === 'include') return;
					await visit(p);
				}),
			]);
		};
		await visit(key);
		return result;
	}

	async stat(key: string): Promise<Stat> {
		const { type, mtime, size } = await this.request(key, { method: 'STAT' });
		return type === 'file'
			? { isDir: false, key, mtime, size, uid: `${mtime}~${size}` }
			: { isDir: true, key };
	}
}
