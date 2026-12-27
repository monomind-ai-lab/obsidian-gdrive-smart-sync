// What version 2 of Drive's API says about a file that a test describes as version 3 does.

import type { DriveFile } from '@/gdrive/api';
import type { DriveFileV2 } from '@/gdrive/api-v2';

export const isV2 = (url: string) => new URL(url).pathname.includes('/drive/v2/');

export const toV2 = (file: DriveFile): DriveFileV2 => ({
	createdDate: file.createdTime,
	etag: `etag-${file.version ?? 0}`,
	fileSize: file.size,
	id: file.id,
	labels: { trashed: file.trashed ?? false },
	md5Checksum: file.md5Checksum,
	mimeType: file.mimeType,
	modifiedDate: file.modifiedTime,
	parents: file.parents?.map((id) => ({ id })),
	title: file.name,
	version: file.version,
});

/** What a version 2 request changes. */
export const changeOf = ({ labels, title }: Partial<DriveFileV2>): Partial<DriveFile> => ({
	...(title !== undefined && { name: title }),
	...(labels && { trashed: labels.trashed }),
});
