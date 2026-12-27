import { expect, test } from 'bun:test';
import Md5 from '@/shared/md5';

const encoder = new TextEncoder();
const md5 = (text: string) => new Md5().update(encoder.encode(text)).digest();
const reference = (bytes: Uint8Array) => new Bun.CryptoHasher('md5').update(bytes).digest('hex');

test('matches the test vectors of RFC 1321', () => {
	expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
	expect(md5('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
	expect(md5('1234567890'.repeat(8))).toBe('57edf4a22be3c955ac49da2e2107b67a');
});

test('matches for every length around the block size, whole or in pieces', () => {
	for (let length = 0; length <= 200; length++) {
		const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + length) % 256);
		const expected = reference(bytes);
		expect(new Md5().update(bytes).digest()).toBe(expected);
		const pieces = new Md5();
		for (let at = 0; at < length; at += 23) pieces.update(bytes.subarray(at, at + 23));
		expect(pieces.digest()).toBe(expected);
	}
});
