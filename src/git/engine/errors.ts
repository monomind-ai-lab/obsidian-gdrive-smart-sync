// Typed errors that can be shown in the interface language. Their `message` stays English (for the
// log and "Copy diagnostics", which are for bug reports); `localizeError` gives the translated text.

import { t, tEn } from "./i18n.ts";
import type { Key } from "./i18n.ts";
import { errMsg } from "./util.ts";

export type ErrParams = Record<string, string | number>;

/** Error codes: the catalog keys "err.<code>". */
export type ErrCode = { [K in Key]: K extends `err.${infer C}` ? C : never }[Key];
/** Reasons a path was skipped: the catalog keys "skip.<code>". */
export type SkipCode = { [K in Key]: K extends `skip.${infer C}` ? C : never }[Key];

const errKey = (code: ErrCode) => `err.${code}` as Key;
const skipKey = (code: SkipCode) => `skip.${code}` as Key;

/** An error with a translatable code. `message` is the English text of that code. */
export class SyncError extends Error {
	code: ErrCode;
	params: ErrParams;
	constructor(code: ErrCode, params: ErrParams = {}) {
		super(tEn(errKey(code), params));
		this.code = code;
		this.params = params;
	}
}

export interface RemoteErrorInfo {
	/** Host label ("GitHub", "GitLab"…) for the translated message. */
	host?: string;
	/** A specific translatable reason (otherwise the HTTP status decides). */
	code?: ErrCode;
	params?: ErrParams;
}

/** A failed request to a git host, with its HTTP status (0: network failure). */
export class RemoteError extends Error {
	status: number;
	host?: string;
	code?: ErrCode;
	params: ErrParams;
	constructor(message: string, status: number, info: RemoteErrorInfo = {}) {
		super(message);
		this.status = status;
		this.host = info.host;
		this.code = info.code;
		this.params = info.params ?? {};
	}
}

/** A RemoteError whose English message comes from `code` (params get `host` added). */
export function codedRemoteError<T extends RemoteError>(
	make: (message: string, status: number, info: RemoteErrorInfo) => T,
	code: ErrCode,
	status: number,
	host: string,
	params: ErrParams = {},
): T {
	const all = { host, ...params };
	return make(tEn(errKey(code), all), status, { host, code, params: all });
}

/** Network failures thrown by fetch/requestUrl/Node (not HTTP errors). */
export function looksLikeNetworkError(msg: string): boolean {
	const m = msg.toLowerCase();
	return (
		m.includes("network") ||
		m.includes("failed to fetch") ||
		m.includes("err_") ||
		m.includes("offline") ||
		m.includes("timed out") ||
		m.includes("timeout") ||
		/\b(enotfound|econnrefused|econnreset|eai_again|etimedout|ehostunreach|enetunreach)\b/.test(m)
	);
}

/** Translatable code for a host's HTTP status, or null when the status says nothing useful. */
export function statusCode(status: number): ErrCode | null {
	if (status === 0) return "network";
	if (status === 401) return "badToken";
	if (status === 403) return "forbidden";
	if (status === 404) return "notFound";
	if (status === 409 || status === 412) return "conflict";
	if (status === 413) return "tooLarge";
	if (status === 429) return "rateLimit";
	if (status >= 500) return "server";
	return null;
}

/** The text to show the user for an error, in the interface language. */
export function localizeError(e: unknown, host?: string): string {
	if (e instanceof SyncError) return t(errKey(e.code), e.params);
	const where = (e instanceof RemoteError && e.host) || host || t("err.someHost");
	if (e instanceof RemoteError) {
		if (e.code) return t(errKey(e.code), { host: where, ...e.params });
		const code = statusCode(e.status);
		if (code) return t(errKey(code), { host: where, status: e.status });
		return errMsg(e);
	}
	const msg = errMsg(e);
	if (looksLikeNetworkError(msg)) return t("err.network", { host: where });
	return msg;
}

// ---- skipped paths ----

/** Why a path was skipped in a sync, for display in the interface language. */
export interface SkipNote {
	path: string;
	code: SkipCode;
	params: ErrParams;
}

/** Where skipped paths are collected: English lines (log, tests) plus their translatable notes. */
export interface SkipSink {
	skipped: string[];
	skipNotes?: SkipNote[];
}

/**
 * Records a skipped path. `params` is used for display; `enParams` (default: the same) for the English
 * line, e.g. when a parameter is an error message that is shown translated.
 */
export function addSkip(sink: SkipSink, path: string, code: SkipCode, params: ErrParams = {}, enParams: ErrParams = params): void {
	sink.skipped.push(`${path} (${tEn(skipKey(code), enParams)})`);
	(sink.skipNotes ??= []).push({ path, code, params });
}



