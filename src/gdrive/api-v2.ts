// Version 2 of Drive's API, used for changes to existing files only. Unlike version 3 it honors
// `If-Match`: Drive itself refuses a change when the file is no longer the one that was looked at.

import type { DriveFile } from './api';

export const DRIVE_API_V2 = 'https://www.googleapis.com/drive/v2';
export const DRIVE_UPLOAD_API_V2 = 'https://www.googleapis.com/upload/drive/v2';
export const FIELDS_V2 =
	'id,title,mimeType,md5Checksum,modifiedDate,createdDate,fileSize,version,etag,labels(trashed),parents(id)';

export type DriveFileV2 = {
	id: string;
	title: string;
	mimeType: string;
	md5Checksum?: string;
	modifiedDate?: string;
	createdDate?: string;
	fileSize?: string;
	version?: string;
	etag?: string;
	labels?: { trashed?: boolean };
	parents?: Array<{ id: string }>;
	properties?: Array<{ key: string; value: string; visibility: string }>;
};

/** The same file, as version 3 describes it. */
export const fromV2 = (file: DriveFileV2): DriveFile => ({
	createdTime: file.createdDate,
	id: file.id,
	md5Checksum: file.md5Checksum,
	mimeType: file.mimeType,
	modifiedTime: file.modifiedDate,
	name: file.title,
	parents: file.parents?.map(({ id }) => id),
	size: file.fileSize,
	trashed: file.labels?.trashed ?? false,
	version: file.version,
});
