import type { Binary } from '@/types';
import createRangeReadStream from '@/shared/read-stream';
import { chunkSize, concurrency } from '@/utils/pipe';
import type { RequestOrThrow } from './vault-tag';
import { DRIVE_API, buildUrl } from './api';

/** The contents of a file, also of one in the trash. */
export default function contents(requestOrThrow: RequestOrThrow, id: string) {
	const url = buildUrl(DRIVE_API, `/files/${id}`, { alt: 'media' });
	const request = async (headers?: Record<string, string>): Promise<Binary> =>
		(await requestOrThrow(url, { method: 'GET', ...(headers && { headers }) })).bytes();
	return {
		read: () => request(),
		stream: (size: number) =>
			createRangeReadStream({
				chunkSize,
				concurrency,
				requestRange: (start, end) => request({ Range: `bytes=${start}-${end}` }),
				size,
			}),
	};
}
