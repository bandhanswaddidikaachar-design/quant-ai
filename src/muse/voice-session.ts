// ============================================================================
// Quanti Muse — Real-Time Bidirectional Voice Conversation Hub
//           (100% clean-room, MIT/Apache-2.0 only)
// ============================================================================
//
// CAPABILITIES:
//   1. Permissive speech-engine allowlist (Apache-2.0 / MIT / browser-native).
//   2. Strict privacy defaults (no raw microphone audio retention) and a
//      deterministic SHA-256 provenance watermark on every spoken reply.
//   3. Tenant-scoped voice consent registry for preset and cloned voices.
//   4. Voice-to-device intent detection across English, Hindi, and Hinglish.
//   5. Instant barge-in interruption with an auditable turn lifecycle.

import { createHash, randomUUID } from 'node:crypto';
import { createQuantAiError } from '../errors.js';

// ============================================================================
// Engine allowlists (strictly permissive licenses only)
// ============================================================================

export const ALLOWED_ASR_ENGINES = Object.freeze(['qwen3-asr', 'browser-native'] as const);
export const ALLOWED_TTS_ENGINES = Object.freeze([
  'qwen3-tts',
  'voxcpm',
  'ming-3.0-tts',
  'browser-native',
] as const);
export const DENIED_VOICE_ENGINES = Object.freeze([
  'fish-speech',
  'omnivoice',
  'index-tts',
] as const);

export type AsrEngine = (typeof ALLOWED_ASR_ENGINES)[number];
export type TtsEngine = (typeof ALLOWED_TTS_ENGINES)[number];
export type DeniedVoiceEngine = (typeof DENIED_VOICE_ENGINES)[number];

// ============================================================================
// Public types
// ============================================================================

export type VoiceSessionState =
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'interrupted'
  | 'closed';

export type VoiceTurnRole = 'user' | 'assistant';

export interface VoiceTurn {
  readonly turnId: string;
  readonly role: VoiceTurnRole;
  readonly transcript: string;
  readonly language: string;
  readonly targetDeviceAlias?: string;
  readonly interrupted: boolean;
  readonly watermark?: string;
  /** SHA-256 digest of the canonical `quantvoice:v1:...` watermark string. */
  readonly watermarkSha256?: string;
  readonly latencyMs?: number;
  readonly createdAt: string;
}

export interface VoiceSession {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly ownerId: string;
  readonly state: VoiceSessionState;
  readonly asrEngine: AsrEngine;
  readonly ttsEngine: TtsEngine;
  readonly voiceId: string;
  readonly language: string;
  readonly retainMicAudio: boolean;
  readonly bargeInCount: number;
  readonly turns: readonly VoiceTurn[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt?: string;
  readonly lastInterruptReason?: string;
}

export interface DetectedDeviceCommand {
  readonly alias: string;
  readonly instruction: string;
}

export interface VoiceConsentRecord {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly voiceId: string;
  readonly isPublicFigure: boolean;
  readonly consentGranted: boolean;
  readonly registeredAt: string;
  readonly note?: string;
}

export interface RegisterVoiceConsentInput {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly voiceId: string;
  readonly consentGranted?: boolean;
  readonly isPublicFigure?: boolean;
  readonly note?: string;
}

export interface StartVoiceSessionInput {
  readonly tenantId: string;
  readonly ownerId: string;
  /** Runtime-validated string so denied engines can be rejected explicitly. */
  readonly asrEngine?: string;
  /** Runtime-validated string so denied engines can be rejected explicitly. */
  readonly ttsEngine?: string;
  readonly voiceId?: string;
  readonly language?: string;
  readonly retainMicAudio?: boolean;
}

export interface VoiceReplyContext {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly sessionId: string;
  readonly transcript: string;
  readonly language: string;
  readonly session: VoiceSession;
  readonly userTurn: VoiceTurn;
  readonly detectedDeviceCommand?: DetectedDeviceCommand;
}

export type VoiceReplyGenerator = (
  context: VoiceReplyContext,
) => string | Promise<string>;

export interface SubmitUserTurnInput {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly sessionId: string;
  readonly transcript: string;
  readonly language?: string;
  /** Optional Bifrost `/v1` wiring. Failures fall back to a local reply. */
  readonly replyGenerator?: VoiceReplyGenerator;
}

export interface SubmitUserTurnResult {
  readonly session: VoiceSession;
  readonly userTurn: VoiceTurn;
  readonly assistantTurn: VoiceTurn;
  readonly detectedDeviceCommand?: DetectedDeviceCommand;
}

export interface InterruptVoiceSessionInput {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly sessionId: string;
  readonly reason?: string;
}

export interface VoicePreset {
  readonly voiceId: string;
  readonly name: string;
  readonly description: string;
  readonly languages: readonly string[];
  readonly engine: TtsEngine;
}

export interface QuantiVoiceHubOptions {
  /** Clock provider for deterministic testing (default: () => new Date()). */
  readonly now?: () => Date;
}

// ============================================================================
// Internal mutable records
// ============================================================================

interface MutableVoiceTurn {
  turnId: string;
  role: VoiceTurnRole;
  transcript: string;
  language: string;
  targetDeviceAlias?: string;
  interrupted: boolean;
  watermark?: string;
  watermarkSha256?: string;
  latencyMs?: number;
  createdAt: string;
}

interface MutableVoiceSession {
  sessionId: string;
  tenantId: string;
  ownerId: string;
  state: VoiceSessionState;
  asrEngine: AsrEngine;
  ttsEngine: TtsEngine;
  voiceId: string;
  language: string;
  retainMicAudio: boolean;
  bargeInCount: number;
  turns: MutableVoiceTurn[];
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  lastInterruptReason?: string;
}

const VOICE_PRESETS: readonly VoicePreset[] = Object.freeze([
  Object.freeze({
    voiceId: 'preset:nova',
    name: 'Nova',
    description: 'Warm, calm, and equally at home in English and Hindi.',
    languages: Object.freeze(['en-IN', 'hi-IN', 'hi-Latn']),
    engine: 'browser-native' as const,
  }),
  Object.freeze({
    voiceId: 'preset:aria',
    name: 'Aria',
    description: 'Bright and expressive, with a natural Hinglish cadence.',
    languages: Object.freeze(['en-IN', 'hi-IN', 'hi-Latn']),
    engine: 'browser-native' as const,
  }),
  Object.freeze({
    voiceId: 'preset:rohan',
    name: 'Rohan',
    description: 'Grounded and reassuring, switching smoothly between Hindi and English.',
    languages: Object.freeze(['hi-IN', 'en-IN', 'hi-Latn']),
    engine: 'browser-native' as const,
  }),
  Object.freeze({
    voiceId: 'preset:priya',
    name: 'Priya',
    description: 'Friendly and precise, made for everyday Hinglish conversations.',
    languages: Object.freeze(['hi-Latn', 'hi-IN', 'en-IN']),
    engine: 'browser-native' as const,
  }),
]);

/**
 * ONLY these built-in presets receive automatic preset consent. Any other
 * `voiceId` — including a lookalike such as `preset:celebrity` — must be
 * registered with explicit consent and is subject to public-figure checks.
 */
export const BUILT_IN_PRESET_VOICE_IDS: ReadonlySet<string> = new Set<string>([
  'preset:nova',
  'preset:aria',
  'preset:rohan',
  'preset:priya',
]);

// ============================================================================
// Validation & formatting helpers
// ============================================================================

function requireIdentifier(value: string, field: string): string {
  if (typeof value !== 'string') {
    throw createQuantAiError(`${field} must be a string`, 400, 'INVALID_REQUEST');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw createQuantAiError(`${field} must be a non-empty string`, 400, 'INVALID_REQUEST');
  }
  return trimmed;
}

function assertEngineAllowed(
  kind: 'ASR' | 'TTS',
  value: string,
  allowed: readonly string[],
  denied: readonly string[],
): void {
  if (denied.includes(value)) {
    throw createQuantAiError(
      `${kind} engine "${value}" is denied: only permissive MIT/Apache-2.0 engines are allowed`,
      400,
      'INVALID_REQUEST',
      { engine: value, kind, reason: 'LICENSE_FIREWALL' },
    );
  }
  if (!allowed.includes(value)) {
    throw createQuantAiError(
      `${kind} engine "${value}" is not in the permissive allowlist (${allowed.join(', ')})`,
      400,
      'INVALID_REQUEST',
      { engine: value, kind, allowed },
    );
  }
}

function freezeTurn(turn: MutableVoiceTurn): VoiceTurn {
  return Object.freeze({
    turnId: turn.turnId,
    role: turn.role,
    transcript: turn.transcript,
    language: turn.language,
    ...(turn.targetDeviceAlias !== undefined
      ? { targetDeviceAlias: turn.targetDeviceAlias }
      : {}),
    interrupted: turn.interrupted,
    ...(turn.watermark !== undefined ? { watermark: turn.watermark } : {}),
    ...(turn.watermarkSha256 !== undefined
      ? { watermarkSha256: turn.watermarkSha256 }
      : {}),
    ...(turn.latencyMs !== undefined ? { latencyMs: turn.latencyMs } : {}),
    createdAt: turn.createdAt,
  });
}

function freezeSession(session: MutableVoiceSession): VoiceSession {
  return Object.freeze({
    sessionId: session.sessionId,
    tenantId: session.tenantId,
    ownerId: session.ownerId,
    state: session.state,
    asrEngine: session.asrEngine,
    ttsEngine: session.ttsEngine,
    voiceId: session.voiceId,
    language: session.language,
    retainMicAudio: session.retainMicAudio,
    bargeInCount: session.bargeInCount,
    turns: Object.freeze(session.turns.map(freezeTurn)),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(session.closedAt !== undefined ? { closedAt: session.closedAt } : {}),
    ...(session.lastInterruptReason !== undefined
      ? { lastInterruptReason: session.lastInterruptReason }
      : {}),
  });
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Canonical provenance watermark embedded in every assistant spoken turn.
 * Format is stable and deterministic for audit/replay.
 */
export function createVoiceWatermark(parts: {
  readonly tenantId: string;
  readonly ttsEngine: TtsEngine;
  readonly ownerId: string;
  readonly voiceId: string;
  readonly turnId: string;
}): string {
  return `quantvoice:v1:${parts.tenantId}:${parts.ttsEngine}:${parts.ownerId}:${parts.voiceId}:${parts.turnId}`;
}

/** SHA-256 digest of a canonical voice watermark (deterministic). */
export function hashVoiceWatermark(watermark: string): string {
  return sha256Hex(watermark);
}

// ============================================================================
// Voice-to-device intent detection (English / Hindi / Hinglish)
// ============================================================================

const HINGLISH_VERB_RULES: readonly {
  readonly pattern: RegExp;
  readonly verb: string;
}[] = Object.freeze([
  { pattern: /\s+(?:kholo|khol\s+do|khol\s+de|kholna|khol)$/i, verb: 'open' },
  { pattern: /\s+(?:band\s+karo|band\s+kar|band\s+do|band)$/i, verb: 'close' },
  {
    pattern: /\s+(?:check\s+karo|check\s+kar|check\s+lo|check\s+le|dekho|dekh\s+lo)$/i,
    verb: 'check',
  },
  { pattern: /\s+(?:bhejo|bhej\s+do|bhej\s+de)$/i, verb: 'send' },
  { pattern: /\s+(?:chalao|chala\s+do|chala\s+de|play\s+karo)$/i, verb: 'play' },
  { pattern: /\s+(?:dikhao|dikha\s+do|show\s+karo)$/i, verb: 'show' },
  { pattern: /\s+(?:likho|likh\s+do|type\s+karo)$/i, verb: 'write' },
  { pattern: /\s+(?:call\s+karo|call\s+kar)$/i, verb: 'call' },
  { pattern: /\s+(?:dhundo|search\s+karo|khojo)$/i, verb: 'search' },
]);

function normalizeDeviceInstruction(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[.!?,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length === 0) return cleaned;

  for (const rule of HINGLISH_VERB_RULES) {
    const match = rule.pattern.exec(cleaned);
    if (!match) continue;
    const objectPart = cleaned.slice(0, match.index).trim();
    return objectPart.length > 0 ? `${rule.verb} ${objectPart}` : rule.verb;
  }
  return cleaned;
}

function buildDetectedCommand(alias: string, instruction: string): DetectedDeviceCommand | undefined {
  const cleanAlias = alias.trim().slice(0, 64);
  const cleanInstruction = normalizeDeviceInstruction(instruction).slice(0, 500);
  if (cleanAlias.length === 0 || cleanInstruction.length === 0) return undefined;
  return Object.freeze({ alias: cleanAlias, instruction: cleanInstruction });
}

/**
 * Detect voice-to-device phrasing such as:
 *   "@Phone open QuantMail"
 *   "on my phone open QuantMail"
 *   "phone pe QuantMail kholo"
 *   "on my pc check git status"
 */
export function detectDeviceCommand(transcript: string): DetectedDeviceCommand | undefined {
  if (typeof transcript !== 'string') return undefined;
  const text = transcript.trim();
  if (text.length === 0) return undefined;

  const atMatch = /(?:^|\s)@([A-Za-z][A-Za-z0-9_-]*)\s+(.+)$/.exec(text);
  if (atMatch) {
    const alias = atMatch[1];
    const instruction = atMatch[2];
    if (alias !== undefined && instruction !== undefined) {
      const command = buildDetectedCommand(alias, instruction);
      if (command) return command;
    }
  }

  const onMyMatch = /\bon\s+(?:my|the)\s+([A-Za-z0-9_-]+)\s+(.+)$/i.exec(text);
  if (onMyMatch) {
    const alias = onMyMatch[1];
    const instruction = onMyMatch[2];
    if (alias !== undefined && instruction !== undefined) {
      const command = buildDetectedCommand(alias.toLowerCase(), instruction);
      if (command) return command;
    }
  }

  const hinglishMatch = /\b([A-Za-z0-9_-]+)\s+(?:pe|par|mein|me)\s+(.+)$/i.exec(text);
  if (hinglishMatch) {
    const alias = hinglishMatch[1];
    const instruction = hinglishMatch[2];
    if (alias !== undefined && instruction !== undefined) {
      const command = buildDetectedCommand(alias.toLowerCase(), instruction);
      if (command) return command;
    }
  }

  return undefined;
}

// ============================================================================
// QuantiVoiceHub
// ============================================================================

/**
 * Tenant- and owner-isolated voice session hub. Every session and consent
 * lookup requires `tenantId` AND `ownerId`; a known session id presented with
 * a different tenant/owner is rejected with 403 FORBIDDEN.
 */
export class QuantiVoiceHub {
  private readonly now: () => Date;
  private readonly sessions = new Map<string, MutableVoiceSession>();
  private readonly consents = new Map<string, VoiceConsentRecord>();

  constructor(options: QuantiVoiceHubOptions = {}) {
    this.now = options.now ?? (() => new Date());
  }

  private consentKey(tenantId: string, ownerId: string, voiceId: string): string {
    return `${tenantId}::${ownerId}::${voiceId}`;
  }

  private findSession(tenantId: string, ownerId: string, sessionId: string): MutableVoiceSession {
    const tenant = requireIdentifier(tenantId, 'tenantId');
    const owner = requireIdentifier(ownerId, 'ownerId');
    const id = requireIdentifier(sessionId, 'sessionId');

    const session = this.sessions.get(id);
    if (!session) {
      throw createQuantAiError(`Voice session "${id}" not found`, 404, 'NOT_FOUND');
    }
    if (session.tenantId !== tenant || session.ownerId !== owner) {
      throw createQuantAiError(
        'Cross-tenant voice session access is forbidden',
        403,
        'FORBIDDEN',
        { sessionId: id, tenantId: tenant, ownerId: owner },
      );
    }
    return session;
  }

  // --------------------------------------------------------------------------
  // Voice consent registry
  // --------------------------------------------------------------------------

  public registerVoiceConsent(input: RegisterVoiceConsentInput): VoiceConsentRecord {
    const tenantId = requireIdentifier(input.tenantId, 'tenantId');
    const ownerId = requireIdentifier(input.ownerId, 'ownerId');
    const voiceId = requireIdentifier(input.voiceId, 'voiceId');
    const isPublicFigure = input.isPublicFigure === true;
    const consentGranted = input.consentGranted !== false;

    if (isPublicFigure) {
      throw createQuantAiError(
        'Public-figure voice cloning is forbidden',
        403,
        'FORBIDDEN',
        { voiceId },
      );
    }

    const record: VoiceConsentRecord = Object.freeze({
      tenantId,
      ownerId,
      voiceId,
      isPublicFigure,
      consentGranted,
      registeredAt: this.now().toISOString(),
      ...(typeof input.note === 'string' && input.note.trim().length > 0
        ? { note: input.note.trim() }
        : {}),
    });
    this.consents.set(this.consentKey(tenantId, ownerId, voiceId), record);
    return record;
  }

  public hasVoiceConsent(tenantId: string, ownerId: string, voiceId: string): boolean {
    const tenant = requireIdentifier(tenantId, 'tenantId');
    const owner = requireIdentifier(ownerId, 'ownerId');
    const voice = requireIdentifier(voiceId, 'voiceId');

    if (BUILT_IN_PRESET_VOICE_IDS.has(voice)) return true;

    const record = this.consents.get(this.consentKey(tenant, owner, voice));
    return record !== undefined && record.consentGranted && !record.isPublicFigure;
  }

  // --------------------------------------------------------------------------
  // Session lifecycle
  // --------------------------------------------------------------------------

  public startSession(input: StartVoiceSessionInput): VoiceSession {
    const tenantId = requireIdentifier(input.tenantId, 'tenantId');
    const ownerId = requireIdentifier(input.ownerId, 'ownerId');

    const requestedAsr = (input.asrEngine ?? 'qwen3-asr').trim();
    const requestedTts = (input.ttsEngine ?? 'browser-native').trim();
    assertEngineAllowed('ASR', requestedAsr, ALLOWED_ASR_ENGINES, DENIED_VOICE_ENGINES);
    assertEngineAllowed('TTS', requestedTts, ALLOWED_TTS_ENGINES, DENIED_VOICE_ENGINES);

    const voiceId = requireIdentifier(input.voiceId ?? 'preset:nova', 'voiceId');
    const language = requireIdentifier(input.language ?? 'en-IN', 'language');

    if (input.retainMicAudio !== undefined && typeof input.retainMicAudio !== 'boolean') {
      throw createQuantAiError('retainMicAudio must be a boolean', 400, 'INVALID_REQUEST');
    }
    const retainMicAudio = input.retainMicAudio ?? false;

    if (BUILT_IN_PRESET_VOICE_IDS.has(voiceId)) {
      this.registerVoiceConsent({
        tenantId,
        ownerId,
        voiceId,
        consentGranted: true,
        isPublicFigure: false,
      });
    } else {
      const record = this.consents.get(this.consentKey(tenantId, ownerId, voiceId));
      if (record?.isPublicFigure === true) {
        throw createQuantAiError(
          'Public-figure voice cloning is forbidden',
          403,
          'FORBIDDEN',
          { voiceId },
        );
      }
      if (record === undefined || !record.consentGranted) {
        throw createQuantAiError(
          `Explicit consent is required for custom/cloned voice "${voiceId}"`,
          403,
          'FORBIDDEN',
          { voiceId, reason: 'VOICE_CONSENT_REQUIRED' },
        );
      }
    }

    const timestamp = this.now().toISOString();
    const session: MutableVoiceSession = {
      sessionId: `vses_${randomUUID()}`,
      tenantId,
      ownerId,
      state: 'listening',
      asrEngine: requestedAsr as AsrEngine,
      ttsEngine: requestedTts as TtsEngine,
      voiceId,
      language,
      retainMicAudio,
      bargeInCount: 0,
      turns: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.sessions.set(session.sessionId, session);
    return freezeSession(session);
  }

  public getSession(tenantId: string, ownerId: string, sessionId: string): VoiceSession {
    return freezeSession(this.findSession(tenantId, ownerId, sessionId));
  }

  public listSessions(tenantId: string, ownerId: string): VoiceSession[] {
    const tenant = requireIdentifier(tenantId, 'tenantId');
    const owner = requireIdentifier(ownerId, 'ownerId');

    return Array.from(this.sessions.values())
      .filter((session) => session.tenantId === tenant && session.ownerId === owner)
      .sort((a, b) => {
        const delta = Date.parse(b.createdAt) - Date.parse(a.createdAt);
        return delta !== 0 ? delta : b.sessionId.localeCompare(a.sessionId);
      })
      .map(freezeSession);
  }

  public async submitUserTurn(input: SubmitUserTurnInput): Promise<SubmitUserTurnResult> {
    const session = this.findSession(input.tenantId, input.ownerId, input.sessionId);

    if (session.state === 'closed') {
      throw createQuantAiError(
        'Cannot submit a turn to a closed voice session',
        400,
        'INVALID_REQUEST',
        { sessionId: session.sessionId },
      );
    }

    const transcript = typeof input.transcript === 'string' ? input.transcript.trim() : '';
    if (transcript.length === 0) {
      throw createQuantAiError('transcript must be a non-empty string', 400, 'INVALID_REQUEST');
    }

    const language = requireIdentifier(input.language ?? session.language, 'language');
    const detectedDeviceCommand = detectDeviceCommand(transcript);
    const userTurn: MutableVoiceTurn = {
      turnId: `turn_${randomUUID()}`,
      role: 'user',
      transcript,
      language,
      ...(detectedDeviceCommand !== undefined
        ? { targetDeviceAlias: detectedDeviceCommand.alias }
        : {}),
      interrupted: false,
      createdAt: this.now().toISOString(),
    };
    session.turns.push(userTurn);
    session.state = 'thinking';
    session.updatedAt = userTurn.createdAt;

    const replyContext: VoiceReplyContext = Object.freeze({
      tenantId: session.tenantId,
      ownerId: session.ownerId,
      sessionId: session.sessionId,
      transcript,
      language,
      session: freezeSession(session),
      userTurn: freezeTurn(userTurn),
      ...(detectedDeviceCommand !== undefined ? { detectedDeviceCommand } : {}),
    });

    const startedAtMs = this.now().getTime();
    let replyText: string;
    try {
      const generated = input.replyGenerator
        ? await input.replyGenerator(replyContext)
        : this.fallbackReply(replyContext);
      replyText =
        typeof generated === 'string' && generated.trim().length > 0
          ? generated.trim()
          : this.fallbackReply(replyContext);
    } catch {
      // Offline/unit-test safety: never fail a voice turn because Bifrost is down.
      replyText = this.fallbackReply(replyContext);
    }

    const generatedAtMs = this.now().getTime();
    const latencyMs = Math.max(0, Math.round(generatedAtMs - startedAtMs));
    const assistantTurnId = `turn_${randomUUID()}`;
    const watermark = createVoiceWatermark({
      tenantId: session.tenantId,
      ttsEngine: session.ttsEngine,
      ownerId: session.ownerId,
      voiceId: session.voiceId,
      turnId: assistantTurnId,
    });
    const assistantTurn: MutableVoiceTurn = {
      turnId: assistantTurnId,
      role: 'assistant',
      transcript: replyText,
      language,
      interrupted: false,
      watermark,
      watermarkSha256: hashVoiceWatermark(watermark),
      latencyMs,
      createdAt: new Date(generatedAtMs).toISOString(),
    };
    session.turns.push(assistantTurn);
    session.state = 'speaking';
    session.updatedAt = assistantTurn.createdAt;

    return Object.freeze({
      session: freezeSession(session),
      userTurn: freezeTurn(userTurn),
      assistantTurn: freezeTurn(assistantTurn),
      ...(detectedDeviceCommand !== undefined ? { detectedDeviceCommand } : {}),
    });
  }

  public interruptSession(input: InterruptVoiceSessionInput): VoiceSession {
    const session = this.findSession(input.tenantId, input.ownerId, input.sessionId);

    if (session.state === 'closed') {
      throw createQuantAiError(
        'Cannot interrupt a closed voice session',
        400,
        'INVALID_REQUEST',
        { sessionId: session.sessionId },
      );
    }

    let speakingTurn: MutableVoiceTurn | undefined;
    for (let i = session.turns.length - 1; i >= 0; i -= 1) {
      const turn = session.turns[i];
      if (turn !== undefined && turn.role === 'assistant') {
        speakingTurn = turn;
        break;
      }
    }

    if (session.state === 'speaking' && speakingTurn !== undefined && !speakingTurn.interrupted) {
      speakingTurn.interrupted = true;
      session.bargeInCount += 1;
      if (typeof input.reason === 'string' && input.reason.trim().length > 0) {
        session.lastInterruptReason = input.reason.trim();
      }
    }

    // Barge-in is instant: the microphone is hot again immediately.
    session.state = 'listening';
    session.updatedAt = this.now().toISOString();
    return freezeSession(session);
  }

  public closeSession(tenantId: string, ownerId: string, sessionId: string): VoiceSession {
    const session = this.findSession(tenantId, ownerId, sessionId);
    if (session.state === 'closed') return freezeSession(session);

    const timestamp = this.now().toISOString();
    session.state = 'closed';
    session.closedAt = timestamp;
    session.updatedAt = timestamp;
    return freezeSession(session);
  }

  public listVoicePresets(): VoicePreset[] {
    return VOICE_PRESETS.map((preset) =>
      Object.freeze({
        voiceId: preset.voiceId,
        name: preset.name,
        description: preset.description,
        languages: Object.freeze([...preset.languages]),
        engine: preset.engine,
      }),
    );
  }

  private fallbackReply(context: VoiceReplyContext): string {
    const command = context.detectedDeviceCommand;
    if (command !== undefined) {
      return `On it — ${command.instruction} on ${command.alias}.`;
    }
    return `I'm here. You said: "${context.transcript}".`;
  }
}
