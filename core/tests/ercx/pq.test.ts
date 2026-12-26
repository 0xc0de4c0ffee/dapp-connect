import { describe, expect, test } from 'bun:test';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { encodeBase64Url } from '../../src/wire/base64url.ts';
import { buildEvent } from '../../src/wire/envelope.ts';
import {
  CHUNK_FLAG_DEFLATE_RAW,
  CHUNK_FLAG_NONE,
  compressBulkChunk,
  decodeBinaryChunkFrame,
  decompressBoundedChunk,
  encodeBinaryChunkFrame,
} from '../../src/wire/chunk-frame.ts';
import {
  PQ_SUITES,
  acceptPqConnectOffer,
  completePqConnectOffer,
  createPqConnectOffer,
  decapsulatePq,
  deriveHybridKey,
  encapsulatePq,
  generatePqKeyPair,
  openPqFrame,
  pqKeyDigest,
  pqKeyDigestHex,
  pqMerkleProofHex,
  pqMerkleRootHex,
  pqSuiteSpec,
  sealPqFrame,
  selectPqSuite,
  verifyPqKeyDigest,
  verifyPqMerkleProofHex,
} from '../../src/wire/pq.ts';
import { createConnectorUri, parseConnectorUri } from '../../src/wire/uri.ts';
import { Session } from '../../src/session/session.ts';
import type { Channel, PreparedEvent } from '../../src/transport/channel.ts';

describe('PQ KEM, key commitments, and hybrid HKDF', () => {
  for (const suite of PQ_SUITES) {
    test(`${suite} keygen, digest commitment, encapsulate/decapsulate, and hybrid KDF`, () => {
      const spec = pqSuiteSpec(suite);
      const pair = generatePqKeyPair(suite);
      expect(pair.publicKey.length).toBe(spec.publicKeyBytes);
      expect(pair.secretKey.length).toBe(spec.secretKeyBytes);
      expect(pair.digest.length).toBe(43);
      expect(verifyPqKeyDigest(suite, pair.publicKey, pair.digest)).toBe(true);

      // Tampering a single bit of the public key fails commitment verification.
      const tampered = Uint8Array.from(pair.publicKey);
      tampered[0] = (tampered[0] ?? 0) ^ 0x01;
      expect(verifyPqKeyDigest(suite, tampered, pair.digest)).toBe(false);

      // Wrong suite fails commitment verification even for same key length check.
      const otherSuite = suite === 'ml-kem-768' ? 'ml-kem-1024' : 'ml-kem-768';
      expect(verifyPqKeyDigest(otherSuite, pair.publicKey, pair.digest)).toBe(false);

      const { cipherText, sharedSecret: senderSs } = encapsulatePq(suite, pair.publicKey);
      expect(cipherText.length).toBe(spec.cipherTextBytes);
      expect(senderSs.length).toBe(32);

      const receiverSs = decapsulatePq(suite, cipherText, pair.secretKey);
      expect(receiverSs).toEqual(senderSs);

      // Hybrid HKDF combines classical ECDH + PQ shared secret + invite secret + transcript.
      const classical = randomBytes(32);
      const salt = randomBytes(32);
      const transcript = new TextEncoder().encode(`connect=v1|${suite}|${pair.digest}`);
      const keyA = deriveHybridKey({
        suite, classicalSecret: classical, pqSecret: senderSs, salt, transcript,
      });
      const keyB = deriveHybridKey({
        suite, classicalSecret: classical, pqSecret: receiverSs, salt, transcript,
      });
      expect(keyA.length).toBe(32);
      expect(keyA).toEqual(keyB);

      // Changing transcript changes the derived hybrid key.
      const keyOther = deriveHybridKey({
        suite,
        classicalSecret: classical,
        pqSecret: senderSs,
        salt,
        transcript: new TextEncoder().encode('connect=v1|tampered'),
      });
      expect(keyOther).not.toEqual(keyA);
    });
  }

  test('rejects invalid key and ciphertext lengths', () => {
    expect(() => pqKeyDigest('ml-kem-768', new Uint8Array(32))).toThrow();
    expect(() => encapsulatePq('ml-kem-768', new Uint8Array(32))).toThrow();
    expect(() => decapsulatePq('ml-kem-768', new Uint8Array(32), new Uint8Array(2400))).toThrow();
  });
});

describe('chunk framing and compress-before-vs-after-encryption measurements', () => {
  test('compressing after encryption does not shrink ciphertext; pre-encryption compression + binary framing shrinks bulk JSON', () => {
    // Representative 32 KB non-secret ABI / manifest JSON payload.
    const abiJson = JSON.stringify({
      contracts: Array.from({ length: 120 }, (_, i) => ({
        name: `VaultMethod${i}`,
        type: 'function',
        stateMutability: i % 2 === 0 ? 'view' : 'nonpayable',
        inputs: [
          { name: 'account', type: 'address' },
          { name: 'amount', type: 'uint256' },
        ],
        outputs: [{ name: 'ok', type: 'bool' }],
      })),
    });
    const raw = new TextEncoder().encode(abiJson);
    expect(raw.length).toBeGreaterThan(20_000);

    // 1. Current double-base64 chunk string overhead (`chunk:v1:0:<b64>` -> outer NIP-44 b64).
    const chunkText = `chunk:v1:0:${encodeBase64Url(raw)}`;
    const doubleBase64Chars = Math.ceil((chunkText.length * 4) / 3);
    expect(doubleBase64Chars / raw.length).toBeGreaterThan(1.75);

    // 2. Single-pass binary inner frame (`[ver(1B) | flags(1B) | idx(1B) | raw]`) + outer b64.
    const binaryFrameChars = Math.ceil(((raw.length + 3) * 4) / 3);
    expect(binaryFrameChars / raw.length).toBeLessThan(1.35);

    // 3. Compress BEFORE encryption (valid only for non-secret bulk chunks): strong reduction.
    const compressed = deflateRawSync(raw);
    expect(inflateRawSync(compressed)).toEqual(Buffer.from(raw));
    expect(compressed.length).toBeLessThan(raw.length * 0.25);

    // 4. Compress AFTER encryption (uniform random ciphertext): incompressible (>= raw size).
    const simulatedCiphertext = randomBytes(raw.length);
    const compressedAfter = deflateRawSync(simulatedCiphertext);
    expect(compressedAfter.length).toBeGreaterThanOrEqual(simulatedCiphertext.length);
  });

  test('real Nostr string-transport event sizes for hybrid k1+pq handshakes and chunks', () => {
    const senderSk = generateSecretKey();
    const recipientPk = getPublicKey(generateSecretKey());
    const now = Math.floor(Date.now() / 1_000);

    // 1. Real serialized Nostr event sizes for ML-KEM-768 and ML-KEM-1024 handshakes.
    for (const suite of PQ_SUITES) {
      const pair = generatePqKeyPair(suite);
      const { cipherText } = encapsulatePq(suite, pair.publicKey);
      const connectPayload = JSON.stringify({
        id: 1,
        method: 'session_connect',
        params: {
          secret: encodeBase64Url(randomBytes(32)),
          role: 'wallet',
          methods: ['eth_accounts', 'personal_sign', 'session_chunk', 'session_chunk_ready'],
          pq: { suite, ek: encodeBase64Url(pair.publicKey) },
        },
      });
      const acceptPayload = JSON.stringify({
        id: 1,
        result: {
          role: 'dapp',
          relays: ['wss://relay.damus.io/'],
          methods: ['session_chunk', 'session_chunk_ready'],
          pq: { suite, ct: encodeBase64Url(cipherText) },
        },
      });

      const directConnect = buildEvent({
        secretKey: senderSk, recipientPubkey: recipientPk,
        plaintext: connectPayload, envelope: 'nip44', retention: 0, now, maxPastSeconds: 300,
      });
      const nip59Connect = buildEvent({
        secretKey: senderSk, recipientPubkey: recipientPk,
        plaintext: connectPayload, envelope: 'nip59', retention: 0, now, maxPastSeconds: 300,
      });
      const nip59StoredAccept = buildEvent({
        secretKey: senderSk, recipientPubkey: recipientPk,
        plaintext: acceptPayload, envelope: 'nip59', retention: 60, now, maxPastSeconds: 300,
      });

      // All hybrid PQ handshakes fit comfortably inside standard 16 KB+ NIP-11 limits.
      expect(JSON.stringify(directConnect).length).toBeLessThan(6_000);
      expect(JSON.stringify(nip59Connect).length).toBeLessThan(8_000);
      expect(JSON.stringify(nip59StoredAccept).length).toBeLessThan(8_000);
    }

    // 2. Real serialized Nostr event sizes for 16 KB non-secret JSON ABI payload.
    const abiJson = JSON.stringify({
      contracts: Array.from({ length: 80 }, (_, i) => ({
        name: `VaultMethod${i}`,
        type: 'function',
        stateMutability: i % 2 === 0 ? 'view' : 'nonpayable',
        inputs: [
          { name: 'account', type: 'address' },
          { name: 'amount', type: 'uint256' },
        ],
        outputs: [{ name: 'ok', type: 'bool' }],
      })),
    });
    const raw = new TextEncoder().encode(abiJson);
    const compressed = deflateRawSync(raw);

    const chunkStringNip44 = buildEvent({
      secretKey: senderSk, recipientPubkey: recipientPk,
      plaintext: `chunk:v1:0:${encodeBase64Url(raw)}`,
      envelope: 'nip44', retention: 0, now, maxPastSeconds: 300,
    });
    const chunkStringNip59 = buildEvent({
      secretKey: senderSk, recipientPubkey: recipientPk,
      plaintext: `chunk:v1:0:${encodeBase64Url(raw)}`,
      envelope: 'nip59', retention: 0, now, maxPastSeconds: 300,
    });
    const compressedNip59 = buildEvent({
      secretKey: senderSk, recipientPubkey: recipientPk,
      plaintext: `chunk:v1:0:${encodeBase64Url(compressed)}`,
      envelope: 'nip59', retention: 0, now, maxPastSeconds: 300,
    });

    const nip44WireBytes = JSON.stringify(chunkStringNip44).length;
    const nip59WireBytes = JSON.stringify(chunkStringNip59).length;
    const compressedNip59WireBytes = JSON.stringify(compressedNip59).length;

    // NIP-59 double-wrap adds significant string expansion over direct NIP-44.
    expect(nip59WireBytes).toBeGreaterThan(nip44WireBytes);
    // Pre-encryption deflate-raw on non-secret bulk JSON cuts real NIP-59 event size by >70%.
    expect(compressedNip59WireBytes).toBeLessThan(nip59WireBytes * 0.3);
  });

  test('Noble XChaCha20-Poly1305 AEAD framing, URI pq/pqk round-trip, and binary chunk decompression bounds', () => {
    // 1. Inviter creates URI with pq + pqk commitment (compact QR, no raw 1.2KB key).
    const inviterPq = generatePqKeyPair('ml-kem-768');
    const inviterNostrSk = generateSecretKey();
    const inviterNostrPk = getPublicKey(inviterNostrSk);
    const uri = createConnectorUri({
      scheme: 'dapp',
      authority: 'app.wei',
      role: 'dapp',
      relays: ['wss://relay.damus.io/'],
      pubkey: inviterNostrPk,
      pq: ['ml-kem-768', 'ml-kem-1024'],
      pqk: inviterPq.digest,
    });
    expect(uri.length).toBeLessThan(340);
    expect(uri).toContain('pq=ml-kem-768&pq=ml-kem-1024');
    // Comma-separated pq lists are rejected per URI query rules.
    expect(() => parseConnectorUri(uri.replace('pq=ml-kem-768&pq=ml-kem-1024', 'pq=ml-kem-768,ml-kem-1024')))
      .toThrow('PQ suite list is invalid');

    // 2. Responder parses URI, verifies pqk against revealed public key, encapsulates, derives hybrid key.
    const parsed = parseConnectorUri(uri);
    expect(parsed.pq).toEqual(['ml-kem-768', 'ml-kem-1024']);
    expect(parsed.pqk).toBe(inviterPq.digest);
    expect(verifyPqKeyDigest('ml-kem-768', inviterPq.publicKey, parsed.pqk!)).toBe(true);

    const { cipherText, sharedSecret: responderPqSs } = encapsulatePq('ml-kem-768', inviterPq.publicKey);
    const inviterPqSs = decapsulatePq('ml-kem-768', cipherText, inviterPq.secretKey);
    const classical = randomBytes(32);
    const salt = hexToBytes(parsed.secret);
    const transcript = new TextEncoder().encode(uri);
    const keyR = deriveHybridKey({
      suite: 'ml-kem-768', classicalSecret: classical, pqSecret: responderPqSs, salt, transcript,
    });
    const keyI = deriveHybridKey({
      suite: 'ml-kem-768', classicalSecret: classical, pqSecret: inviterPqSs, salt, transcript,
    });
    expect(keyR).toEqual(keyI);

    // 3. Binary inner chunk frame + Noble XChaCha20-Poly1305 AEAD round-trip + tamper rejection.
    const payload = new TextEncoder().encode(JSON.stringify({ ok: true, items: Array.from({ length: 40 }, (_, i) => i) }));
    const compressed = compressBulkChunk(payload);
    const binFrame = encodeBinaryChunkFrame(0, compressed, CHUNK_FLAG_DEFLATE_RAW);
    const aad = new TextEncoder().encode('ercx-chunk:0');
    const sealed = sealPqFrame(keyR, binFrame, aad);

    const opened = openPqFrame(keyI, sealed, aad);
    const decoded = decodeBinaryChunkFrame(opened);
    expect(decoded.index).toBe(0);
    expect(decoded.flags).toBe(CHUNK_FLAG_DEFLATE_RAW);
    expect(decompressBoundedChunk(decoded.bytes, payload.length)).toEqual(payload);

    // Wrong AAD or tampered ciphertext rejects.
    expect(() => openPqFrame(keyI, sealed, new TextEncoder().encode('wrong-aad'))).toThrow();
    const tampered = Uint8Array.from(sealed);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
    expect(() => openPqFrame(keyI, tampered, aad)).toThrow();

    // Uncompressed binary frame works with CHUNK_FLAG_NONE.
    const rawFrame = encodeBinaryChunkFrame(2, payload, CHUNK_FLAG_NONE);
    expect(decodeBinaryChunkFrame(rawFrame).bytes).toEqual(payload);

    // Zip-bomb / excessive expansion ratio and overflow reject cleanly.
    const zeros = new Uint8Array(64 * 1024);
    const tinyBomb = compressBulkChunk(zeros);
    expect(() => decompressBoundedChunk(tinyBomb, zeros.length, 16)).toThrow('ratio');
    expect(() => decompressBoundedChunk(tinyBomb, 32, 1_000)).toThrow();

    // URI rejects pqk without pq.
    expect(() => createConnectorUri({
      scheme: 'dapp',
      authority: 'app.wei',
      role: 'dapp',
      relays: ['wss://relay.damus.io/'],
      pubkey: inviterNostrPk,
      pqk: inviterPq.digest,
    })).toThrow('pqk requires pq');
  });

  test('hybrid k1+pq handshake and reconnect rotation agree on keys and fail closed on mismatch', () => {
    expect(selectPqSuite(['ml-kem-1024', 'ml-kem-768'], ['ml-kem-768'])).toBe('ml-kem-768');
    expect(() => selectPqSuite(['ml-kem-1024'], ['ml-kem-768'])).toThrow('no mutually supported');

    const salt = randomBytes(32);
    const classical1 = randomBytes(32);
    const transcript1 = new TextEncoder().encode('connect=v1|epoch1');
    const suite = selectPqSuite(['ml-kem-768', 'ml-kem-1024']);

    // Initial session_connect -> Accept handshake.
    const { offer: offer1, secretKey: dk1 } = createPqConnectOffer(suite);
    const { reply: reply1, sessionKey: inviterKey1 } = acceptPqConnectOffer(offer1, {
      classicalSecret: classical1, salt, transcript: transcript1,
    });
    const responderKey1 = completePqConnectOffer(suite, dk1, reply1, {
      classicalSecret: classical1, salt, transcript: transcript1,
    });
    expect(responderKey1).toEqual(inviterKey1);

    // Reconnect rotates both classical and PQ keys -> distinct epoch key.
    const classical2 = randomBytes(32);
    const transcript2 = new TextEncoder().encode('connect=v1|epoch2');
    const { offer: offer2, secretKey: dk2 } = createPqConnectOffer(suite);
    const { reply: reply2, sessionKey: inviterKey2 } = acceptPqConnectOffer(offer2, {
      classicalSecret: classical2, salt, transcript: transcript2,
    });
    const responderKey2 = completePqConnectOffer(suite, dk2, reply2, {
      classicalSecret: classical2, salt, transcript: transcript2,
    });
    expect(responderKey2).toEqual(inviterKey2);
    expect(responderKey2).not.toEqual(responderKey1);

    // Cross-epoch frames cannot be decrypted with old keys.
    const msg = new TextEncoder().encode('{"id":1,"method":"eth_accounts"}');
    const epoch2Frame = sealPqFrame(responderKey2, msg);
    expect(openPqFrame(inviterKey2, epoch2Frame)).toEqual(msg);
    expect(() => openPqFrame(inviterKey1, epoch2Frame)).toThrow();
  });

  test('Session.createInvite emits 64-byte hybrid key (k1 || pq_digest) in URI and exposes state.pqSuite', async () => {
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const relays = ['wss://relay.example.test/'];
    const channel: Channel = {
      async send() {},
      subscribe() { return () => {}; },
      subscribeOn() { return () => {}; },
      subscribeWithMetadata() { return () => {}; },
      subscribeOnWithMetadata() { return () => {}; },
      async ready() {},
      async canSend() { return true; },
      async prepareEvent(): Promise<PreparedEvent> {
        return { id: '0'.repeat(64) };
      },
      async publishPrepared() {},
    };
    const session = new Session({ channel, publicKey: pk, role: 'dapp', relays });
    const uri = await session.createInvite({
      scheme: 'dapp',
      authority: 'example.com',
      pq: ['ml-kem-768'],
    });
    expect(uri).toMatch(/pubkey=[0-9a-f]{128}/);
    const parsed = parseConnectorUri(uri);
    expect(parsed.pq).toEqual(['ml-kem-768']);
    expect(parsed.pubkey).toBe(pk);
    expect(parsed.pqDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(parsed.pqk).toBeUndefined();
    expect(session.state.pqSuite).toBe('ml-kem-768');
    await session.close();
    expect(session.state.pqSuite).toBeUndefined();
  });

  test('end-to-end hybrid PQ session exchanges ML-KEM-768 keys and encrypts post-handshake frames with pq:v1:', async () => {
    const relays = ['wss://relay.example.test/'];
    const wireLog: string[] = [];
    const makeChannel = (pk: string) => {
      let peer: { deliver(sender: string, payload: string): void } | undefined;
      let listener: ((sender: string, payload: string) => void) | undefined;
      const ch: Channel & {
        connectPeer(other: { deliver(sender: string, payload: string): void }): void;
        deliver(sender: string, payload: string): void;
      } = {
        connectPeer(other) { peer = other; },
        deliver(sender, payload) { listener?.(sender, payload); },
        async send(_recipient, payload) {
          wireLog.push(payload);
          queueMicrotask(() => peer?.deliver(pk, payload));
        },
        subscribe(handler) {
          listener = handler;
          return () => { if (listener === handler) listener = undefined; };
        },
        subscribeOn(_r, handler) { return ch.subscribe(handler); },
        subscribeWithMetadata(handler) {
          return ch.subscribe((sender, payload) =>
            handler(sender, payload, { eventId: '1'.repeat(64), outerPubkey: sender }));
        },
        subscribeOnWithMetadata(_r, handler) { return ch.subscribeWithMetadata!(handler); },
        async ready() {},
        async canSend() { return true; },
        async prepareEvent(): Promise<PreparedEvent> { return { id: '0'.repeat(64) }; },
        async publishPrepared() {},
      };
      return ch;
    };

    const inviterPk = getPublicKey(generateSecretKey());
    const responderPk = getPublicKey(generateSecretKey());
    const inviterCh = makeChannel(inviterPk);
    const responderCh = makeChannel(responderPk);
    inviterCh.connectPeer(responderCh);
    responderCh.connectPeer(inviterCh);

    const inviter = new Session({ channel: inviterCh, publicKey: inviterPk, role: 'dapp', relays });
    const responder = new Session({ channel: responderCh, publicKey: responderPk, role: 'wallet', relays });
    responder.handle('eth_chainId', async () => '0x1');

    const uri = await inviter.createInvite({
      scheme: 'dapp',
      authority: 'example.com',
      pq: ['ml-kem-768'],
    });
    const waitInviter = inviter.waitForSession();
    const responderState = await responder.accept(uri);
    const inviterState = await waitInviter;

    expect(inviterState.status).toBe('active');
    expect(responderState.status).toBe('active');
    expect(inviterState.pqSuite).toBe('ml-kem-768');
    expect(responderState.pqSuite).toBe('ml-kem-768');

    const postHandshakeStart = wireLog.length;
    await inviter.select(['eth_chainId']);
    const chainId = await inviter.request('eth_chainId');
    expect(chainId).toBe('0x1');

    const postHandshakePayloads = wireLog.slice(postHandshakeStart);
    expect(postHandshakePayloads.length).toBeGreaterThanOrEqual(4);
    for (const frame of postHandshakePayloads) {
      expect(frame.startsWith('pq:v1:')).toBe(true);
      expect(frame).not.toContain('eth_chainId');
      expect(frame).not.toContain('0x1');
    }

    await inviter.close();
    await responder.close();
  });

  test('PQ rejects direct nip44 envelope and pqPolicy=required fails closed on classical peers', async () => {
    const pk = getPublicKey(generateSecretKey());
    expect(() => createConnectorUri({
      scheme: 'dapp',
      authority: 'example.com',
      role: 'dapp',
      relays: ['wss://relay.example.test/'],
      pubkey: pk,
      envelope: 'nip44',
      pq: ['ml-kem-768'],
    })).toThrow('PQ requires the nip59 envelope');

    const relays = ['wss://relay.example.test/'];
    const makeStub = (): Channel => ({
      async send() {},
      subscribe() { return () => {}; },
      subscribeOn() { return () => {}; },
      subscribeWithMetadata() { return () => {}; },
      subscribeOnWithMetadata() { return () => {}; },
      async ready() {},
      async canSend() { return true; },
      async prepareEvent(): Promise<PreparedEvent> { return { id: '0'.repeat(64) }; },
      async publishPrepared() {},
    });

    const strictInviter = new Session({
      channel: makeStub(),
      publicKey: pk,
      role: 'dapp',
      relays,
      pqPolicy: 'required',
    });
    const invite = await strictInviter.createInvite({ scheme: 'dapp', authority: 'example.com' });
    expect(parseConnectorUri(invite).pq).toEqual(['ml-kem-768']);
    await strictInviter.close();

    const classicalInvite = createConnectorUri({
      scheme: 'dapp',
      authority: 'example.com',
      role: 'dapp',
      relays,
      pubkey: pk,
    });
    const strictResponder = new Session({
      channel: makeStub(),
      publicKey: getPublicKey(generateSecretKey()),
      role: 'wallet',
      relays,
      pqPolicy: 'required',
    });
    await expect(strictResponder.accept(classicalInvite)).rejects.toThrow('invitation does not offer PQ');
    await strictResponder.close();
  });

  test('multi-suite PQ URI keeps 64-byte commitment and negotiates non-primary suite (ml-kem-1024) with sibling proof', async () => {
    const relays = ['wss://relay.example.test/'];
    const makeChannel = (pk: string) => {
      let peer: { deliver(sender: string, payload: string): void } | undefined;
      let listener: ((sender: string, payload: string) => void) | undefined;
      const ch: Channel & {
        connectPeer(other: { deliver(sender: string, payload: string): void }): void;
        deliver(sender: string, payload: string): void;
      } = {
        connectPeer(other) { peer = other; },
        deliver(sender, payload) { listener?.(sender, payload); },
        async send(_recipient, payload) {
          queueMicrotask(() => peer?.deliver(pk, payload));
        },
        subscribe(handler) {
          listener = handler;
          return () => { if (listener === handler) listener = undefined; };
        },
        subscribeOn(_r, handler) { return ch.subscribe(handler); },
        subscribeWithMetadata(handler) {
          return ch.subscribe((sender, payload) =>
            handler(sender, payload, { eventId: '2'.repeat(64), outerPubkey: sender }));
        },
        subscribeOnWithMetadata(_r, handler) { return ch.subscribeWithMetadata!(handler); },
        async ready() {},
        async canSend() { return true; },
        async prepareEvent(): Promise<PreparedEvent> { return { id: '0'.repeat(64) }; },
        async publishPrepared() {},
      };
      return ch;
    };

    const inviterPk = getPublicKey(generateSecretKey());
    const responderPk = getPublicKey(generateSecretKey());
    const inviterCh = makeChannel(inviterPk);
    const responderCh = makeChannel(responderPk);
    inviterCh.connectPeer(responderCh);
    responderCh.connectPeer(inviterCh);

    const inviter = new Session({ channel: inviterCh, publicKey: inviterPk, role: 'dapp', relays });
    const responder = new Session({
      channel: responderCh,
      publicKey: responderPk,
      role: 'wallet',
      relays,
      pqSuites: ['ml-kem-1024'],
    });
    responder.handle('eth_chainId', async () => '0x1');

    const uri = await inviter.createInvite({
      scheme: 'dapp',
      authority: 'example.com',
      pq: ['ml-kem-768', 'ml-kem-1024'],
    });
    expect(uri).toMatch(/pubkey=[0-9a-f]{128}/);
    const parsed = parseConnectorUri(uri);
    expect(parsed.pq).toEqual(['ml-kem-768', 'ml-kem-1024']);

    const waitInviter = inviter.waitForSession();
    const responderState = await responder.accept(uri);
    const inviterState = await waitInviter;

    expect(inviterState.pqSuite).toBe('ml-kem-1024');
    expect(responderState.pqSuite).toBe('ml-kem-1024');
    await inviter.select(['eth_chainId']);
    expect(await inviter.request('eth_chainId')).toBe('0x1');

    // Direct binary Merkle proof verification accepts valid proof and rejects tampered proof.
    const pair768 = generatePqKeyPair('ml-kem-768');
    const pair1024 = generatePqKeyPair('ml-kem-1024');
    const d768 = pqKeyDigestHex('ml-kem-768', pair768.publicKey);
    const d1024 = pqKeyDigestHex('ml-kem-1024', pair1024.publicKey);
    const root = pqMerkleRootHex([d768, d1024]);
    const proof = pqMerkleProofHex([d768, d1024], 1);
    expect(proof).toEqual([d768]);
    expect(verifyPqMerkleProofHex(
      ['ml-kem-768', 'ml-kem-1024'], 'ml-kem-1024', pair1024.publicKey, proof, root,
    )).toBe(true);
    expect(verifyPqMerkleProofHex(
      ['ml-kem-768', 'ml-kem-1024'], 'ml-kem-1024', pair1024.publicKey, ['0'.repeat(64)], root,
    )).toBe(false);

    await inviter.close();
    await responder.close();
  });
});
