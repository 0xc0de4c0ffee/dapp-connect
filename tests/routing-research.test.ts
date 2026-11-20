import { expect, test } from 'bun:test';
import { schnorr } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';

// Algebra checks for docs/research/ROUTING.md, NOT a wire/KDF implementation.
const ORDER = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
const x = (point: ReturnType<typeof schnorr.Point.BASE.multiply>) =>
  bytesToHex(schnorr.utils.pointToBytes(point));

test('pairwise secp256k1 ECDH and receiver-only chunk recipient agree with x-only keys', () => {
  for (const [senderSecret, receiverSecret] of [[1n, 2n], [3n, 6n], [7n, 9n]] as const) {
    const senderPoint = schnorr.Point.BASE.multiply(senderSecret);
    const receiverPoint = schnorr.Point.BASE.multiply(receiverSecret);
    const sender = senderPoint.toBytes(true)[0] === 0x02
      ? senderSecret : ORDER - senderSecret;
    const receiver = receiverPoint.toBytes(true)[0] === 0x02
      ? receiverSecret : ORDER - receiverSecret;
    const A = schnorr.utils.lift_x(BigInt(`0x${x(senderPoint)}`));
    const P = schnorr.utils.lift_x(BigInt(`0x${x(receiverPoint)}`));
    expect(x(P.multiply(sender))).toBe(x(A.multiply(receiver)));

    // Fixed illustrative tweak, not a proposed KDF or protocol test vector.
    const tweak = 11n;
    const Q = P.add(schnorr.Point.BASE.multiply(tweak));
    const q = (receiver + tweak) % ORDER;
    expect(x(schnorr.Point.BASE.multiply(q))).toBe(x(Q));
    expect((q - tweak + ORDER) % ORDER).toBe(receiver); // Derived-key leak recovers base.
  }
});
