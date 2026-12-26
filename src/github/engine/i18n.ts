// The engine's messages. English only, like the rest of this plugin.

import { en } from "./en.ts";

export type Key = keyof typeof en;

/** The text of `key`, replacing {placeholders}. */
export function t(key: Key, vars: Record<string, string | number> = {}): string {
	return en[key].replace(/\{(\w+)\}/g, (_: string, k: string) => String(vars[k] ?? `{${k}}`));
}

export const tEn = t;
