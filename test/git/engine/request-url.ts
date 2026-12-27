// Obsidian's requestUrl on top of globalThis.fetch, so a test can answer requests itself with
// `withFetch`. Import this before the code under test.
import { mock } from "bun:test";
import ObsidianMock from "$/support/obsidian-mock";
import "./fast-timers.ts";

interface Request {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string | ArrayBuffer;
	contentType?: string;
}

export async function requestUrl(req: Request) {
	const headers: Record<string, string> = { ...req.headers };
	if (req.contentType) headers["Content-Type"] = req.contentType;
	const res = await fetch(req.url, { method: req.method ?? "GET", headers, body: req.body });
	const arrayBuffer = await res.arrayBuffer();
	const text = new TextDecoder().decode(arrayBuffer);
	return {
		status: res.status,
		headers: Object.fromEntries(res.headers.entries()),
		arrayBuffer,
		text,
		get json() {
			return JSON.parse(text) as unknown;
		},
	};
}

void mock.module("obsidian", () => ({ ...ObsidianMock, requestUrl }));

/** Runs `fn` with every request answered by `handler`. */
export async function withFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>, fn: () => Promise<void>) {
	const saved = globalThis.fetch;
	globalThis.fetch = (async (url: string, init: RequestInit) => handler(url, init)) as unknown as typeof fetch;
	try {
		await fn();
	} finally {
		globalThis.fetch = saved;
	}
}
