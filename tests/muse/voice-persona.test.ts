import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { HermesMemoryAndSkills } from '../../src/hermes-brain.js';
import {
  QuantiPersonaMemoryStore,
  type AvatarPreset,
  type MarkdownBrainFileName,
  type ProactivityLevel,
} from '../../src/muse/persona-memory.js';
import {
  ALLOWED_ASR_ENGINES,
  ALLOWED_TTS_ENGINES,
  DENIED_VOICE_ENGINES,
  QuantiVoiceHub,
  createVoiceWatermark,
  detectDeviceCommand,
  hashVoiceWatermark,
} from '../../src/muse/voice-session.js';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

interface ExpectedQuantAiError {
  statusCode: number;
  code: string;
}

function expectQuantAiError(fn: () => unknown, expected: ExpectedQuantAiError): void {
  try {
    fn();
  } catch (error) {
    expect(error).toMatchObject(expected);
    return;
  }
  throw new Error('Expected QuantAiError but the call succeeded');
}

async function expectQuantAiRejection(
  promise: Promise<unknown>,
  expected: ExpectedQuantAiError,
): Promise<void> {
  await expect(promise).rejects.toMatchObject(expected);
}

// ============================================================================
// Voice sessions
// ============================================================================

describe('Quanti Muse — real-time voice sessions', () => {
  it('publishes only permissive ASR/TTS engines and denies non-commercial engines', () => {
    expect(ALLOWED_ASR_ENGINES).toEqual(['qwen3-asr', 'browser-native']);
    expect(ALLOWED_TTS_ENGINES).toEqual([
      'qwen3-tts',
      'voxcpm',
      'ming-3.0-tts',
      'browser-native',
    ]);
    expect(DENIED_VOICE_ENGINES).toEqual(['fish-speech', 'omnivoice', 'index-tts']);

    const hub = new QuantiVoiceHub();
    for (const engine of DENIED_VOICE_ENGINES) {
      expectQuantAiError(
        () => hub.startSession({ tenantId: 't1', ownerId: 'u1', ttsEngine: engine }),
        { statusCode: 400, code: 'INVALID_REQUEST' },
      );
      expectQuantAiError(
        () => hub.startSession({ tenantId: 't1', ownerId: 'u1', asrEngine: engine }),
        { statusCode: 400, code: 'INVALID_REQUEST' },
      );
    }
    expectQuantAiError(
      () => hub.startSession({ tenantId: 't1', ownerId: 'u1', ttsEngine: 'gpl-voice' }),
      { statusCode: 400, code: 'INVALID_REQUEST' },
    );
  });

  it('starts private sessions with retainMicAudio=false and isolates them by tenant+owner', () => {
    const hub = new QuantiVoiceHub({
      now: () => new Date('2026-03-01T00:00:00.000Z'),
    });

    const session = hub.startSession({ tenantId: 't1', ownerId: 'u1' });
    expect(session).toMatchObject({
      tenantId: 't1',
      ownerId: 'u1',
      state: 'listening',
      asrEngine: 'qwen3-asr',
      ttsEngine: 'browser-native',
      voiceId: 'preset:nova',
      language: 'en-IN',
      retainMicAudio: false,
      bargeInCount: 0,
      turns: [],
    });
    expect(session.sessionId).toMatch(/^vses_/);
    expect(session).not.toHaveProperty('micAudio');
    expect(session).not.toHaveProperty('audioBuffer');

    expect(hub.getSession('t1', 'u1', session.sessionId).sessionId).toBe(session.sessionId);
    expect(hub.listSessions('t1', 'u1')).toHaveLength(1);
    expect(hub.listSessions('t2', 'u1')).toHaveLength(0);
    expect(hub.listSessions('t1', 'u2')).toHaveLength(0);

    expectQuantAiError(() => hub.getSession('t2', 'u1', session.sessionId), {
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expectQuantAiError(() => hub.getSession('t1', 'u2', session.sessionId), {
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expectQuantAiError(() => hub.getSession('t1', 'u1', 'vses_missing'), {
      statusCode: 404,
      code: 'NOT_FOUND',
    });

    const optedIn = hub.startSession({
      tenantId: 't1',
      ownerId: 'u1',
      retainMicAudio: true,
      voiceId: 'preset:aria',
    });
    expect(optedIn.retainMicAudio).toBe(true);
    expect(optedIn.turns).toEqual([]);
  });

  it('auto-consents presets but gates cloned voices behind explicit consent and public-figure blocks', () => {
    const hub = new QuantiVoiceHub({
      now: () => new Date('2026-03-01T01:00:00.000Z'),
    });

    expect(hub.hasVoiceConsent('t1', 'u1', 'preset:nova')).toBe(true);
    const presetSession = hub.startSession({
      tenantId: 't1',
      ownerId: 'u1',
      voiceId: 'preset:priya',
      ttsEngine: 'qwen3-tts',
    });
    expect(presetSession.voiceId).toBe('preset:priya');
    expect(hub.hasVoiceConsent('t1', 'u1', 'preset:priya')).toBe(true);

    expectQuantAiError(
      () => hub.startSession({ tenantId: 't1', ownerId: 'u1', voiceId: 'clone:alice' }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );

    const consent = hub.registerVoiceConsent({
      tenantId: 't1',
      ownerId: 'u1',
      voiceId: 'clone:alice',
      consentGranted: true,
      note: 'recorded in settings',
    });
    expect(consent).toMatchObject({
      tenantId: 't1',
      ownerId: 'u1',
      voiceId: 'clone:alice',
      isPublicFigure: false,
      consentGranted: true,
    });
    expect(hub.hasVoiceConsent('t1', 'u1', 'clone:alice')).toBe(true);
    expect(hub.hasVoiceConsent('t1', 'u2', 'clone:alice')).toBe(false);
    expect(hub.hasVoiceConsent('t2', 'u1', 'clone:alice')).toBe(false);

    const cloneSession = hub.startSession({
      tenantId: 't1',
      ownerId: 'u1',
      voiceId: 'clone:alice',
      ttsEngine: 'qwen3-tts',
    });
    expect(cloneSession.voiceId).toBe('clone:alice');

    expectQuantAiError(
      () =>
        hub.registerVoiceConsent({
          tenantId: 't1',
          ownerId: 'u1',
          voiceId: 'clone:celebrity',
          isPublicFigure: true,
        }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
    expectQuantAiError(
      () =>
        hub.startSession({
          tenantId: 't1',
          ownerId: 'u2',
          voiceId: 'clone:alice',
          ttsEngine: 'qwen3-tts',
        }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );

    // A lookalike preset id is NOT a built-in preset: it gets no automatic
    // consent, must be explicitly registered, and is public-figure checked.
    expect(hub.hasVoiceConsent('t1', 'u1', 'preset:public-figure')).toBe(false);
    expectQuantAiError(
      () =>
        hub.startSession({
          tenantId: 't1',
          ownerId: 'u1',
          voiceId: 'preset:public-figure',
          ttsEngine: 'qwen3-tts',
        }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
    expectQuantAiError(
      () =>
        hub.registerVoiceConsent({
          tenantId: 't1',
          ownerId: 'u1',
          voiceId: 'preset:public-figure',
          isPublicFigure: true,
        }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
    expect(hub.hasVoiceConsent('t1', 'u1', 'preset:public-figure')).toBe(false);
  });

  it('detects English, Hinglish and @device phrasing and watermarks every spoken reply', async () => {
    const hub = new QuantiVoiceHub({
      now: () => new Date('2026-03-02T10:00:00.000Z'),
    });
    const session = hub.startSession({
      tenantId: 't1',
      ownerId: 'u1',
      voiceId: 'preset:nova',
      ttsEngine: 'qwen3-tts',
    });

    let seenTranscript = '';
    const first = await hub.submitUserTurn({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      transcript: 'phone pe QuantMail kholo',
      replyGenerator: (context) => {
        seenTranscript = context.transcript;
        return `Opening ${context.detectedDeviceCommand?.instruction ?? 'it'}`;
      },
    });

    expect(seenTranscript).toBe('phone pe QuantMail kholo');
    expect(first.detectedDeviceCommand).toEqual({
      alias: 'phone',
      instruction: 'open QuantMail',
    });
    expect(first.userTurn).toMatchObject({
      role: 'user',
      transcript: 'phone pe QuantMail kholo',
      targetDeviceAlias: 'phone',
      interrupted: false,
    });
    expect(first.assistantTurn).toMatchObject({
      role: 'assistant',
      transcript: 'Opening open QuantMail',
      interrupted: false,
    });
    expect(first.assistantTurn.latencyMs).toBeGreaterThanOrEqual(0);
    expect(first.session.state).toBe('speaking');

    const expectedWatermark = createVoiceWatermark({
      tenantId: 't1',
      ttsEngine: 'qwen3-tts',
      ownerId: 'u1',
      voiceId: 'preset:nova',
      turnId: first.assistantTurn.turnId,
    });
    expect(expectedWatermark).toBe(
      `quantvoice:v1:t1:qwen3-tts:u1:preset:nova:${first.assistantTurn.turnId}`,
    );
    expect(first.assistantTurn.watermark).toBe(expectedWatermark);
    expect(first.assistantTurn.watermarkSha256).toBe(hashVoiceWatermark(expectedWatermark));
    expect(first.assistantTurn.watermarkSha256).toBe(sha256(expectedWatermark));
    expect(first.userTurn.watermark).toBeUndefined();

    const atPc = await hub.submitUserTurn({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      transcript: '@PC check builds',
    });
    expect(atPc.detectedDeviceCommand).toEqual({ alias: 'PC', instruction: 'check builds' });
    expect(atPc.userTurn.targetDeviceAlias).toBe('PC');

    const onMyPhone = await hub.submitUserTurn({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      transcript: 'on my phone open QuantMail',
    });
    expect(onMyPhone.detectedDeviceCommand).toEqual({
      alias: 'phone',
      instruction: 'open QuantMail',
    });

    const onMyPc = await hub.submitUserTurn({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      transcript: 'on my pc check git status',
    });
    expect(onMyPc.detectedDeviceCommand).toEqual({ alias: 'pc', instruction: 'check git status' });

    const plain = await hub.submitUserTurn({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      transcript: 'hello Quanti, how are you?',
    });
    expect(plain.detectedDeviceCommand).toBeUndefined();
    expect(plain.userTurn.targetDeviceAlias).toBeUndefined();
    expect(plain.assistantTurn.watermark).toMatch(/^quantvoice:v1:/);

    expect(detectDeviceCommand('phone pe QuantMail kholo')).toEqual({
      alias: 'phone',
      instruction: 'open QuantMail',
    });
    expect(detectDeviceCommand('on my pc check git status')).toEqual({
      alias: 'pc',
      instruction: 'check git status',
    });
    expect(detectDeviceCommand('nothing actionable here')).toBeUndefined();
  });

  it('supports instant barge-in, counts interruptions and reopens listening immediately', async () => {
    const hub = new QuantiVoiceHub({
      now: () => new Date('2026-03-02T11:00:00.000Z'),
    });
    const session = hub.startSession({
      tenantId: 't1',
      ownerId: 'u1',
      ttsEngine: 'qwen3-tts',
    });

    const first = await hub.submitUserTurn({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      transcript: 'on my phone open QuantMail',
    });
    expect(first.session.state).toBe('speaking');

    const interrupted = hub.interruptSession({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      reason: 'user started talking',
    });
    expect(interrupted.state).toBe('listening');
    expect(interrupted.bargeInCount).toBe(1);
    expect(interrupted.lastInterruptReason).toBe('user started talking');
    const lastAssistant = interrupted.turns.filter((turn) => turn.role === 'assistant').at(-1);
    const userTurn = interrupted.turns.find((turn) => turn.role === 'user');
    expect(lastAssistant?.interrupted).toBe(true);
    expect(userTurn?.interrupted).toBe(false);
    expect(interrupted.updatedAt).toBe('2026-03-02T11:00:00.000Z');

    const noop = hub.interruptSession({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
    });
    expect(noop.bargeInCount).toBe(1);
    expect(noop.state).toBe('listening');

    const second = await hub.submitUserTurn({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      transcript: 'continue',
    });
    expect(second.session.state).toBe('speaking');
    const secondInterrupt = hub.interruptSession({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
    });
    expect(secondInterrupt.bargeInCount).toBe(2);
    expect(secondInterrupt.state).toBe('listening');
  });

  it('falls back cleanly when the reply generator is offline and closes sessions explicitly', async () => {
    const hub = new QuantiVoiceHub({
      now: () => new Date('2026-03-02T12:00:00.000Z'),
    });
    const session = hub.startSession({ tenantId: 't1', ownerId: 'u1' });

    const offline = await hub.submitUserTurn({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      transcript: 'are you there?',
      replyGenerator: async () => {
        throw new Error('Bifrost offline');
      },
    });
    expect(offline.session.state).toBe('speaking');
    expect(offline.assistantTurn.transcript.length).toBeGreaterThan(0);

    const empty = await hub.submitUserTurn({
      tenantId: 't1',
      ownerId: 'u1',
      sessionId: session.sessionId,
      transcript: 'still there?',
      replyGenerator: () => '   ',
    });
    expect(empty.assistantTurn.transcript.length).toBeGreaterThan(0);

    const closed = hub.closeSession('t1', 'u1', session.sessionId);
    expect(closed.state).toBe('closed');
    expect(typeof closed.closedAt).toBe('string');
    expect(hub.closeSession('t1', 'u1', session.sessionId).state).toBe('closed');
    expect(hub.getSession('t1', 'u1', session.sessionId).state).toBe('closed');
    expect(closedTurnsAreImmutable(hub, session.sessionId)).toBe(true);

    await expectQuantAiRejection(
      hub.submitUserTurn({
        tenantId: 't1',
        ownerId: 'u1',
        sessionId: session.sessionId,
        transcript: 'after close',
      }),
      { statusCode: 400, code: 'INVALID_REQUEST' },
    );
    expectQuantAiError(
      () =>
        hub.interruptSession({
          tenantId: 't1',
          ownerId: 'u1',
          sessionId: session.sessionId,
        }),
      { statusCode: 400, code: 'INVALID_REQUEST' },
    );
  });

  it('lists four multilingual Hinglish-ready presets', () => {
    const hub = new QuantiVoiceHub();
    const presets = hub.listVoicePresets();
    expect(presets.map((preset) => preset.voiceId)).toEqual([
      'preset:nova',
      'preset:aria',
      'preset:rohan',
      'preset:priya',
    ]);

    for (const preset of presets) {
      expect(preset.languages).toEqual(expect.arrayContaining(['en-IN', 'hi-IN', 'hi-Latn']));
      expect(ALLOWED_TTS_ENGINES).toContain(preset.engine);
      expect(preset.description.length).toBeGreaterThan(10);
    }
  });
});

function closedTurnsAreImmutable(hub: QuantiVoiceHub, sessionId: string): boolean {
  const session = hub.getSession('t1', 'u1', sessionId);
  return Object.isFrozen(session) && Object.isFrozen(session.turns);
}

// ============================================================================
// Persona + Markdown brain
// ============================================================================

interface PersonaTestHarness {
  brain: HermesMemoryAndSkills;
  store: QuantiPersonaMemoryStore;
  advance: (ms?: number) => void;
}

function createPersonaHarness(): PersonaTestHarness {
  let clock = Date.parse('2026-04-01T00:00:00.000Z');
  const brain = new HermesMemoryAndSkills({ now: () => new Date(clock) });
  const store = new QuantiPersonaMemoryStore(brain, { now: () => new Date(clock) });
  return {
    brain,
    store,
    advance: (ms = 1000) => {
      clock += ms;
    },
  };
}

describe('Quanti Muse — living persona and editable markdown brain', () => {
  it('auto-initializes clean Quanti defaults per tenant+owner', () => {
    const { store } = createPersonaHarness();

    const persona = store.getPersona('t1', 'u1');
    expect(persona).toMatchObject({
      tenantId: 't1',
      ownerId: 'u1',
      name: 'Quanti',
      tagline: 'A calm, curious, and capable personal AI companion.',
      avatarPreset: 'iridescent-orb',
      accentColor: '#7C5CFF',
      voiceId: 'preset:nova',
      language: 'en-IN',
      proactivity: 'balanced',
    });
    expect(typeof persona.updatedAt).toBe('string');

    const otherTenant = store.getPersona('t2', 'u1');
    const otherOwner = store.getPersona('t1', 'u2');
    expect(otherTenant.name).toBe('Quanti');
    expect(otherOwner.name).toBe('Quanti');
    expect(otherTenant.tenantId).toBe('t2');
    expect(otherOwner.ownerId).toBe('u2');
  });

  it('updates persona, validates fields and syncs identity into SOUL.md', () => {
    const { store, advance } = createPersonaHarness();
    const before = store.getPersona('t1', 'u1');
    const initialSoul = store.getMarkdownFile('t1', 'u1', 'SOUL.md');
    expect(initialSoul.version).toBe(1);
    advance(2000);

    const updated = store.updatePersona('t1', 'u1', {
      name: 'Muse',
      tagline: 'A private, voice-first companion.',
      avatarPreset: 'cyber-dragon',
      accentColor: '#00FFAA',
      voiceId: 'preset:priya',
      language: 'hi-Latn',
      proactivity: 'proactive',
    });

    expect(updated).toMatchObject({
      name: 'Muse',
      tagline: 'A private, voice-first companion.',
      avatarPreset: 'cyber-dragon',
      accentColor: '#00FFAA',
      voiceId: 'preset:priya',
      language: 'hi-Latn',
      proactivity: 'proactive',
    });
    expect(updated.updatedAt).not.toBe(before.updatedAt);
    expect(store.getPersona('t1', 'u1').name).toBe('Muse');

    const soul = store.getMarkdownFile('t1', 'u1', 'SOUL.md');
    expect(soul.version).toBe(2);
    expect(soul.content).toContain('- Name: Muse');
    expect(soul.content).toContain('- Tagline: A private, voice-first companion.');
    expect(soul.content).toContain('- Proactivity: proactive');
    expect(soul.content).toContain('- Voice: preset:priya');
    expect(soul.content).toContain('- Avatar: cyber-dragon');

    expectQuantAiError(() => store.updatePersona('t1', 'u1', { name: '  ' }), {
      statusCode: 400,
      code: 'INVALID_REQUEST',
    });
    expectQuantAiError(
      () =>
        store.updatePersona('t1', 'u1', {
          avatarPreset: 'not-an-avatar' as AvatarPreset,
        }),
      { statusCode: 400, code: 'INVALID_REQUEST' },
    );
    expectQuantAiError(() => store.updatePersona('t1', 'u1', { accentColor: 'purple' }), {
      statusCode: 400,
      code: 'INVALID_REQUEST',
    });
    expectQuantAiError(
      () =>
        store.updatePersona('t1', 'u1', {
          proactivity: 'loud' as ProactivityLevel,
        }),
      { statusCode: 400, code: 'INVALID_REQUEST' },
    );
  });

  it('exposes all four markdown files with versioning, sha256 fingerprints and isolation', () => {
    const { store, advance } = createPersonaHarness();
    const names: readonly MarkdownBrainFileName[] = [
      'SOUL.md',
      'USER.md',
      'MEMORY.md',
      'GOALS.md',
    ];

    for (const name of names) {
      const file = store.getMarkdownFile('t1', 'u1', name);
      expect(file.name).toBe(name);
      expect(file.version).toBe(1);
      expect(file.content.length).toBeGreaterThan(40);
      expect(file.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(file.sha256).toBe(sha256(file.content));
    }

    const listed = store.listMarkdownFiles('t1', 'u1');
    expect(listed.map((file) => file.name)).toEqual([...names]);

    advance(5000);
    const initialGoals = store.getMarkdownFile('t1', 'u1', 'GOALS.md');
    const editedGoals = store.saveMarkdownFile(
      't1',
      'u1',
      'GOALS.md',
      '# GOALS.md\n\n## Now\n- Finish voice parity across web and mobile.\n',
    );
    expect(editedGoals.version).toBe(initialGoals.version + 1);
    expect(editedGoals.sha256).not.toBe(initialGoals.sha256);
    expect(editedGoals.updatedAt).not.toBe(initialGoals.updatedAt);
    expect(editedGoals.content).toContain('Finish voice parity');

    const otherTenantGoals = store.getMarkdownFile('t2', 'u1', 'GOALS.md');
    const otherOwnerGoals = store.getMarkdownFile('t1', 'u2', 'GOALS.md');
    expect(otherTenantGoals.content).not.toContain('Finish voice parity');
    expect(otherOwnerGoals.content).not.toContain('Finish voice parity');
    expect(otherTenantGoals.version).toBe(1);
    expect(otherOwnerGoals.version).toBe(1);

    expectQuantAiError(
      () =>
        store.saveMarkdownFile(
          't1',
          'u1',
          'NOTES.md' as MarkdownBrainFileName,
          'not allowed',
        ),
      { statusCode: 400, code: 'INVALID_REQUEST' },
    );
    expectQuantAiError(
      () => store.saveMarkdownFile('t1', 'u1', 'MEMORY.md', 'x'.repeat(64 * 1024 + 1)),
      { statusCode: 400, code: 'INVALID_REQUEST' },
    );
  });

  it('syncs USER.md bullets into Hermes preferences, supersedes edits and dedupes unchanged saves', () => {
    const { store, brain } = createPersonaHarness();
    const owner = 't1::u1';
    const content = `# USER.md

## Favorites
- Favorite tea: masala chai
- Home city: Pune
- Favorite tea: masala chai
`;

    const saved = store.saveMarkdownFile('t1', 'u1', 'USER.md', content);
    expect(saved.version).toBe(2);

    const preferences = brain.listMemories(owner, { category: 'preference' });
    expect(preferences).toHaveLength(2);
    expect(preferences.map((memory) => memory.content)).toEqual(
      expect.arrayContaining(['Favorite tea: masala chai', 'Home city: Pune']),
    );
    for (const memory of preferences) {
      expect(memory.source).toBe('muse:USER.md');
      expect(memory.topicKey?.startsWith('markdown:user.md:')).toBe(true);
      expect(memory.tags).toEqual(expect.arrayContaining(['markdown', 'user.md', 'user-edit']));
    }

    const recall = brain.recall({ ownerId: owner, query: 'masala chai' });
    expect(recall.some((result) => result.memory.content.includes('masala chai'))).toBe(true);

    store.saveMarkdownFile('t1', 'u1', 'USER.md', content);
    expect(brain.listMemories(owner, { category: 'preference' })).toHaveLength(2);

    const edited = content.replaceAll('masala chai', 'filter coffee');
    store.saveMarkdownFile('t1', 'u1', 'USER.md', edited);

    const allPreferences = brain.listMemories(owner, {
      category: 'preference',
      includeSuperseded: true,
    });
    expect(allPreferences).toHaveLength(3);
    const teaMemories = allPreferences.filter((memory) =>
      memory.content.includes('Favorite tea'),
    );
    expect(
      teaMemories.some(
        (memory) => memory.status === 'superseded' && memory.content.includes('masala chai'),
      ),
    ).toBe(true);
    expect(
      teaMemories.some(
        (memory) => memory.status === 'active' && memory.content.includes('filter coffee'),
      ),
    ).toBe(true);

    const editedRecall = brain.recall({ ownerId: owner, query: 'filter coffee' });
    expect(editedRecall.some((result) => result.memory.content.includes('filter coffee'))).toBe(
      true,
    );
    expect(brain.listMemories('t2::u1')).toHaveLength(0);
    expect(brain.listMemories('t1::u2')).toHaveLength(0);
  });

  it('syncs MEMORY.md facts and appends category-specific bullets to file and recall', () => {
    const { store, brain } = createPersonaHarness();
    const owner = 't1::u1';

    store.saveMarkdownFile(
      't1',
      'u1',
      'MEMORY.md',
      '# MEMORY.md\n\n## Projects\n- Project Codename: Aurora\n',
    );
    const facts = brain.listMemories(owner, { category: 'fact' });
    expect(facts.some((memory) => memory.content.includes('Aurora'))).toBe(true);

    const appended = store.appendMemoryBullet(
      't1',
      'u1',
      'Loves filter coffee after lunch',
      'preference',
    );
    expect(appended.content).toContain('- Loves filter coffee after lunch');
    expect(appended.version).toBeGreaterThanOrEqual(2);

    const preferences = brain.listMemories(owner, { category: 'preference' });
    expect(preferences.some((memory) => memory.content.includes('filter coffee'))).toBe(true);
    const recall = brain.recall({ ownerId: owner, query: 'filter coffee' });
    expect(recall.some((result) => result.memory.content.includes('filter coffee'))).toBe(true);

    expectQuantAiError(() => store.appendMemoryBullet('t1', 'u1', '   '), {
      statusCode: 400,
      code: 'INVALID_REQUEST',
    });
    expectQuantAiError(
      () => store.getPersona('', 'u1'),
      { statusCode: 400, code: 'INVALID_REQUEST' },
    );
    expectQuantAiError(
      () => store.getMarkdownFile('t1', '', 'SOUL.md'),
      { statusCode: 400, code: 'INVALID_REQUEST' },
    );
  });

  it('builds a concise /v1 prompt context from persona, SOUL, USER and recalled memories', () => {
    const { store } = createPersonaHarness();
    store.updatePersona('t1', 'u1', {
      name: 'Muse',
      tagline: 'A private, voice-first companion.',
    });
    store.saveMarkdownFile(
      't1',
      'u1',
      'USER.md',
      '# USER.md\n\n## Favorites\n- Favorite tea: masala chai\n',
    );

    const context = store.buildSystemPromptContext('t1', 'u1', 'masala chai');
    expect(context).toContain('Quanti system context');
    expect(context).toContain('Name: Muse');
    expect(context).toContain('Tagline: A private, voice-first companion.');
    expect(context).toContain('SOUL.md');
    expect(context).toContain('USER.md');
    expect(context).toContain('Recalled memories');
    expect(context).toContain('masala chai');
    expect(context).toContain('Character');

    const withoutQuery = store.buildSystemPromptContext('t2', 'u9');
    expect(withoutQuery).toContain('Name: Quanti');
    expect(withoutQuery).not.toContain('Name: Muse');
  });
});
