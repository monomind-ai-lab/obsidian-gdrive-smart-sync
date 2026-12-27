// The engine waits seconds before it retries; tests don't. Import this before the code under test.
const realSetTimeout = globalThis.setTimeout;
window.setTimeout = ((fn: () => void) => realSetTimeout(fn, 0)) as typeof window.setTimeout;
