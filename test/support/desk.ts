import type { ConflictAnswer, ConflictQuestion, WaitingConflicts } from '@/sync/conflict-desk';
import createConflictDesk from '@/sync/conflict-desk';

type Asked = ConflictQuestion & { more: boolean };

/** A real desk with a stand-in for the user. Without answers nobody is there to ask. */
export default function testDesk({
	answer,
	by = 'backend',
	waiting = {},
}: {
	answer?: (question: Asked) => ConflictAnswer | Promise<ConflictAnswer>;
	by?: 'backend' | 'engine';
	waiting?: WaitingConflicts;
} = {}) {
	const asked: Array<Asked> = [];
	const desk = createConflictDesk({
		ask: (question) => {
			asked.push(question);
			return Promise.resolve(answer?.(question) ?? { choice: 'later', forAll: false });
		},
		by,
		isAsking: Boolean(answer),
		strategy: 'smartMerge',
		waiting,
	});
	return { asked, desk, waiting };
}
