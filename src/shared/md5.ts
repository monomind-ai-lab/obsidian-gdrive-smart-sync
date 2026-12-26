// oxlint-disable unicorn/prefer-math-trunc : `| 0` wraps to 32 bits, Math.trunc does not.
import type { Binary } from '@/types';

// Google Drive reports an MD5 for every file and Web Crypto has no MD5, so it is computed
// here (RFC 1321). It only tells whether two copies are equal; nothing relies on it for security.

const BLOCK = 64;
/** Where the last block holds the message length. */
const LENGTH_OFFSET = 56;
const SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const SINES = Int32Array.from({ length: BLOCK }, (_, i) =>
	Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32),
);

export default class Md5 {
	private readonly state = Int32Array.of(
		0x67_45_23_01,
		0xef_cd_ab_89,
		0x98_ba_dc_fe,
		0x10_32_54_76,
	);
	private readonly rest = new Uint8Array(BLOCK);
	private readonly words = new Int32Array(BLOCK / 4);
	private restLength = 0;
	private total = 0;

	update(bytes: Binary) {
		this.total += bytes.length;
		let offset = 0;
		if (this.restLength) {
			offset = Math.min(BLOCK - this.restLength, bytes.length);
			this.rest.set(bytes.subarray(0, offset), this.restLength);
			this.restLength += offset;
			if (this.restLength < BLOCK) return this;
			this.block(new DataView(this.rest.buffer), 0);
			this.restLength = 0;
		}
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		for (; offset + BLOCK <= bytes.length; offset += BLOCK) this.block(view, offset);
		this.rest.set(bytes.subarray(offset));
		this.restLength = bytes.length - offset;
		return this;
	}

	/** The checksum as lowercase hex; the instance cannot be used afterwards. */
	digest() {
		const bits = this.total * 8;
		const padded = this.restLength < LENGTH_OFFSET ? LENGTH_OFFSET : BLOCK + LENGTH_OFFSET;
		const tail = new Uint8Array(padded - this.restLength + 8);
		tail[0] = 0x80;
		const view = new DataView(tail.buffer);
		view.setUint32(tail.length - 8, bits % 2 ** 32, true);
		view.setUint32(tail.length - 4, Math.floor(bits / 2 ** 32), true);
		this.update(tail);
		const out = new DataView(new ArrayBuffer(16));
		for (const [i, word] of this.state.entries()) out.setInt32(i * 4, word, true);
		return Array.from(new Uint8Array(out.buffer), (byte) =>
			byte.toString(16).padStart(2, '0'),
		).join('');
	}

	private block(view: DataView, offset: number) {
		const { state, words } = this;
		for (let i = 0; i < words.length; i++) words[i] = view.getInt32(offset + i * 4, true);
		let [a, b, c, d] = state;
		for (let i = 0; i < BLOCK; i++) {
			const round = Math.floor(i / 16);
			let mixed: number;
			let word: number;
			if (round === 0) {
				mixed = (b & c) | (~b & d);
				word = i;
			} else if (round === 1) {
				mixed = (d & b) | (~d & c);
				word = 5 * i + 1;
			} else if (round === 2) {
				mixed = b ^ c ^ d;
				word = 3 * i + 5;
			} else {
				mixed = c ^ (b | ~d);
				word = 7 * i;
			}
			const sum = (a + mixed + SINES[i] + words[word % 16]) | 0;
			const shift = SHIFTS[round * 4 + (i % 4)];
			a = d;
			d = c;
			c = b;
			b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
		}
		state[0] += a;
		state[1] += b;
		state[2] += c;
		state[3] += d;
	}
}
