// Shared HTTP for non-GitHub hosts: requestUrl (no CORS, works on mobile), retries with backoff,
// rate-limit waits, readable errors. The transport is injectable for tests.

import { requestUrl } from "obsidian";
import { RemoteError } from "./remote.ts";
import { codedRemoteError } from "./errors.ts";
import { sleep } from "./util.ts";

export interface HttpResponse {
	status: number;
	json: unknown;
	arrayBuffer: ArrayBuffer;
	headers: Record<string, string>;
}

export interface HttpRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: string | ArrayBuffer;
	contentType?: string;
}

export type Transport = (req: HttpRequest) => Promise<HttpResponse>;

export const obsidianTransport: Transport = async (req) => {
	const res = await requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body, contentType: req.contentType, throw: false });
	// Parsed only when read: a raw download (an attachment, an LFS object) never becomes a string, which
	// for a large file would need several times its size in memory (too much on a phone).
	let parsed: { value: unknown } | null = null;
	return {
		status: res.status,
		get json(): unknown {
			if (!parsed) {
				let value: unknown = null;
				try {
					value = res.json as unknown;
				} catch {
					/* not JSON */
				}
				parsed = { value };
			}
			return parsed.value;
		},
		arrayBuffer: res.arrayBuffer,
		headers: res.headers ?? {},
	};
};

/**
 * False when a response body is shorter or longer than its Content-Length says (a proxy cut it off).
 * Unknown (no length, or a compressed body whose length header counts compressed bytes) passes.
 */
export function lengthMatches(res: HttpResponse): boolean {
	const enc = header(res, "content-encoding");
	if (enc && !/^identity$/i.test(enc)) return true;
	const len = header(res, "content-length");
	return !len || !/^\d+$/.test(len) || Number(len) === res.arrayBuffer.byteLength;
}

export function header(res: HttpResponse, name: string): string | undefined {
	const k = Object.keys(res.headers).find((x) => x.toLowerCase() === name.toLowerCase());
	return k ? res.headers[k] : undefined;
}

export async function httpRequest(
	transport: Transport,
	req: HttpRequest,
	opts: { okStatuses?: number[]; hostLabel: string; wait?: (ms: number) => Promise<void>; idempotent?: boolean },
): Promise<HttpResponse> {
	const wait = opts.wait ?? sleep;
	// A request that changes the repository (a commit, a new branch) may have been applied even when
	// the answer was a server error or never arrived: repeating it would fail ("already exists",
	// "changed since") and read as "the branch moved". It isn't repeated; the next sync sees the result.
	const once = !opts.idempotent && !/^(GET|HEAD)$/i.test(req.method);
	let lastErr: unknown;
	for (let attempt = 0; attempt < 4; attempt++) {
		let res: HttpResponse;
		try {
			res = await transport({ ...req, headers: { "Cache-Control": "no-cache", Pragma: "no-cache", ...req.headers } });
		} catch (e) {
			lastErr = e;
			if (once) break;
			// No point waiting after the last attempt: report the failure right away.
			if (attempt < 3) await wait(1000 * 2 ** attempt);
			continue;
		}
		if (res.status < 300 || opts.okStatuses?.includes(res.status)) return res;
		const body = (res.json ?? {}) as { message?: unknown; error?: unknown };
		const msg = typeof body.message === "string" ? body.message : typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
		if (res.status === 429 || (res.status === 403 && header(res, "retry-after"))) {
			const ms = Number(header(res, "retry-after") ?? 0) * 1000 || 2000 * (attempt + 1);
			if (ms <= 60_000 && attempt < 3) {
				await wait(ms);
				continue;
			}
			throw codedRemoteError((m, st, i) => new RemoteError(m, st, i), "rateLimit", res.status, opts.hostLabel);
		}
		if (res.status >= 500 && attempt < 3) {
			lastErr = new RemoteError(String(msg), res.status, { host: opts.hostLabel });
			if (once) break;
			await wait(1000 * 2 ** attempt);
			continue;
		}
		if (res.status === 401) throw codedRemoteError((m, st, i) => new RemoteError(m, st, i), "badToken", 401, opts.hostLabel);
		throw new RemoteError(`${typeof msg === "string" ? msg : JSON.stringify(msg)} (${req.method} ${req.url.replace(/\?.*$/, "")})`, res.status, { host: opts.hostLabel });
	}
	if (lastErr instanceof RemoteError) throw lastErr;
	// A transport failure (offline, DNS, TLS): keep its text for the log, but show it as a network error.
	if (lastErr instanceof Error) throw new RemoteError(lastErr.message, 0, { host: opts.hostLabel });
	throw codedRemoteError((m, st, i) => new RemoteError(m, st, i), "network", 0, opts.hostLabel);
}

/** multipart/form-data body (fields and files) as one ArrayBuffer, for APIs that require it. */
