// ============================================================================
// Quanti Muse — Living Persona, Avatar & Editable Markdown Brain
//           (100% clean-room, MIT/Apache-2.0 only)
// ============================================================================
//
// CAPABILITIES:
//   1. Per-(tenantId, ownerId) persona with clean Quanti defaults.
//   2. Four editable Markdown brain files: SOUL.md, USER.md, MEMORY.md, GOALS.md.
//   3. Versioned + SHA-256-fingerprinted edits with a strict 64 KiB ceiling.
//   4. Automatic bullet-to-memory sync into HermesMemoryAndSkills with
//      deterministic topic keys, so semantic recall sees user edits at once.
//   5. Concise system-prompt context assembly for `/v1` inference.

import { createHash } from 'node:crypto';
import { createQuantAiError } from '../errors.js';
import { HermesMemoryAndSkills, type MemoryCategory } from '../hermes-brain.js';

// ============================================================================
// Public types
// ============================================================================

export const MARKDOWN_BRAIN_FILE_NAMES = Object.freeze([
  'SOUL.md',
  'USER.md',
  'MEMORY.md',
  'GOALS.md',
] as const);

export type MarkdownBrainFileName = (typeof MARKDOWN_BRAIN_FILE_NAMES)[number];

export const AVATAR_PRESETS = Object.freeze([
  'iridescent-orb',
  'solar-spark',
  'cyber-dragon',
  'minimal-ring',
] as const);

export type AvatarPreset = (typeof AVATAR_PRESETS)[number];

export const PROACTIVITY_LEVELS = Object.freeze([
  'quiet',
  'balanced',
  'proactive',
] as const);

export type ProactivityLevel = (typeof PROACTIVITY_LEVELS)[number];

export interface AgentPersona {
  readonly tenantId: string;
  readonly ownerId: string;
  readonly name: string;
  readonly tagline: string;
  readonly avatarPreset: AvatarPreset;
  readonly accentColor: string;
  readonly voiceId: string;
  readonly language: string;
  readonly proactivity: ProactivityLevel;
  readonly updatedAt: string;
}

export interface AgentPersonaPatch {
  readonly name?: string;
  readonly tagline?: string;
  readonly avatarPreset?: AvatarPreset;
  readonly accentColor?: string;
  readonly voiceId?: string;
  readonly language?: string;
  readonly proactivity?: ProactivityLevel;
}

export interface MarkdownBrainFile {
  readonly name: MarkdownBrainFileName;
  readonly content: string;
  readonly version: number;
  readonly updatedAt: string;
  readonly sha256: string;
}

export interface QuantiPersonaMemoryStoreOptions {
  /** Clock provider for deterministic testing (default: () => new Date()). */
  readonly now?: () => Date;
}

// ============================================================================
// Constants & helpers
// ============================================================================

const MAX_MARKDOWN_BYTES = 64 * 1024;
const DEFAULT_PERSONA_NAME = 'Quanti';
const DEFAULT_TAGLINE = 'A calm, curious, and capable personal AI companion.';
const DEFAULT_ACCENT_COLOR = '#7C5CFF';
const DEFAULT_VOICE_ID = 'preset:nova';
const DEFAULT_LANGUAGE = 'en-IN';

const PERSONA_BLOCK_START = '<!-- quanti:persona:start -->';
const PERSONA_BLOCK_END = '<!-- quanti:persona:end -->';

const VALID_MEMORY_CATEGORIES: ReadonlySet<string> = new Set<MemoryCategory>([
  'fact',
  'preference',
  'episode',
  'procedure',
  'contact',
  'project',
]);

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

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

function assertMarkdownFileName(value: string): MarkdownBrainFileName {
  if ((MARKDOWN_BRAIN_FILE_NAMES as readonly string[]).includes(value)) {
    return value as MarkdownBrainFileName;
  }
  throw createQuantAiError(
    `Unknown markdown brain file "${String(value)}" (expected SOUL.md, USER.md, MEMORY.md or GOALS.md)`,
    400,
    'INVALID_REQUEST',
  );
}

function assertAvatarPreset(value: unknown): AvatarPreset {
  if (typeof value === 'string' && (AVATAR_PRESETS as readonly string[]).includes(value)) {
    return value as AvatarPreset;
  }
  throw createQuantAiError(
    `avatarPreset must be one of: ${AVATAR_PRESETS.join(', ')}`,
    400,
    'INVALID_REQUEST',
  );
}

function assertProactivity(value: unknown): ProactivityLevel {
  if (typeof value === 'string' && (PROACTIVITY_LEVELS as readonly string[]).includes(value)) {
    return value as ProactivityLevel;
  }
  throw createQuantAiError(
    `proactivity must be one of: ${PROACTIVITY_LEVELS.join(', ')}`,
    400,
    'INVALID_REQUEST',
  );
}

function optionalString(
  value: unknown,
  field: string,
  maxLength: number,
  allowEmpty: boolean,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw createQuantAiError(`${field} must be a string`, 400, 'INVALID_REQUEST');
  }
  const trimmed = value.trim();
  if (!allowEmpty && trimmed.length === 0) {
    throw createQuantAiError(`${field} must be a non-empty string`, 400, 'INVALID_REQUEST');
  }
  if (trimmed.length > maxLength) {
    throw createQuantAiError(
      `${field} must be at most ${maxLength} characters`,
      400,
      'INVALID_REQUEST',
    );
  }
  return trimmed;
}

function assertAccentColor(value: unknown): string {
  if (typeof value !== 'string') {
    throw createQuantAiError('accentColor must be a string', 400, 'INVALID_REQUEST');
  }
  const trimmed = value.trim();
  if (!/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) {
    throw createQuantAiError(
      'accentColor must be a hex color such as #7C5CFF',
      400,
      'INVALID_REQUEST',
    );
  }
  return trimmed;
}

function hermesOwnerId(tenantId: string, ownerId: string): string {
  return `${tenantId}::${ownerId}`;
}

function slugifyLabel(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/**
 * Deterministic topic key for a markdown bullet. Editing the value of the same
 * labelled bullet reuses the key so Hermes supersedes the old memory instead of
 * accumulating duplicates.
 */
function deriveTopicKey(name: MarkdownBrainFileName, bullet: string): string {
  const labelMatch = /^([^:]{1,80}):/.exec(bullet);
  const label = labelMatch?.[1]?.trim() ?? '';
  const slug = slugifyLabel(label);
  const key = slug.length > 0 ? slug : `b-${sha256Hex(bullet.toLowerCase()).slice(0, 12)}`;
  return `markdown:${name.toLowerCase()}:${key}`;
}

/** Extract durable facts from `- ...` / `* ...` bullets, skipping code fences. */
function extractBulletFacts(content: string): string[] {
  const facts: string[] = [];
  const seen = new Set<string>();
  let inFence = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = /^[-*]\s+(.+)$/.exec(line);
    if (!match) continue;

    const fact = (match[1] ?? '').trim().replace(/\s+/g, ' ');
    if (fact.length === 0) continue;
    if (fact.startsWith('<!--')) continue;

    const lower = fact.toLowerCase();
    if (lower === '(empty)' || lower === 'none' || lower === 'n/a') continue;
    if (seen.has(lower)) continue;

    seen.add(lower);
    facts.push(fact);
  }

  return facts;
}

function renderPersonaBlock(persona: AgentPersona): string {
  return [
    PERSONA_BLOCK_START,
    '## Identity',
    `- Name: ${persona.name}`,
    `- Tagline: ${persona.tagline}`,
    `- Voice: ${persona.voiceId}`,
    `- Language: ${persona.language}`,
    `- Proactivity: ${persona.proactivity}`,
    `- Avatar: ${persona.avatarPreset}`,
    `- Accent: ${persona.accentColor}`,
    PERSONA_BLOCK_END,
  ].join('\n');
}

function applyPersonaBlock(content: string, persona: AgentPersona): string {
  const block = renderPersonaBlock(persona);
  const startIndex = content.indexOf(PERSONA_BLOCK_START);
  const endIndex = content.indexOf(PERSONA_BLOCK_END);

  if (startIndex !== -1 && endIndex > startIndex) {
    return (
      content.slice(0, startIndex) +
      block +
      content.slice(endIndex + PERSONA_BLOCK_END.length)
    );
  }

  const values: Readonly<Record<string, string>> = {
    name: persona.name,
    tagline: persona.tagline,
    voice: persona.voiceId,
    language: persona.language,
    proactivity: persona.proactivity,
    avatar: persona.avatarPreset,
    accent: persona.accentColor,
  };

  const lines = content.split('\n');
  let changed = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) continue;
    const match = /^(\s*)-\s+(Name|Tagline|Voice|Language|Proactivity|Avatar|Accent):\s*(.*)$/i.exec(
      line,
    );
    if (!match) continue;
    const indent = match[1] ?? '';
    const rawLabel = match[2] ?? '';
    const value = values[rawLabel.toLowerCase()];
    if (value === undefined) continue;
    lines[i] = `${indent}- ${rawLabel}: ${value}`;
    changed = true;
  }

  if (changed) return lines.join('\n');
  return content.trim().length > 0 ? `${block}\n\n${content}` : block;
}

function buildSoulContent(persona: AgentPersona): string {
  return `# SOUL.md — Quanti's Living Character

> This file is yours to edit. Quanti reads it before every reply.

${renderPersonaBlock(persona)}

## Character
- Warm, direct, and grounded. Speak like a trusted friend who happens to be brilliant.
- Prefer short, useful sentences over lectures.
- Admit uncertainty plainly; never invent facts or pretend to have done work.

## Operating Rules
- Protect privacy by default. Never store raw microphone audio unless explicitly asked.
- Ask before irreversible, destructive, or public actions.
- Use tools only when they clearly help; otherwise just answer.
- Respect the user's language: English, Hindi, or natural Hinglish (for example, "phone pe kholo").
`;
}

function buildUserContent(): string {
  return `# USER.md — What Quanti Knows About You

> This file is yours. Quanti treats it as durable, editable knowledge.
> Add one fact per bullet line, for example:
> \`- Favorite tea: masala chai\`

## Basics
<!-- preferred name, city, timezone, languages -->

## Preferences
<!-- tone, routines, formats, tools you love -->

## Boundaries
<!-- things Quanti must always ask before doing -->
`;
}

function buildMemoryContent(): string {
  return `# MEMORY.md — Long-Term Memory

> Quanti appends durable facts here and reads them back with semantic recall.
> Add one memory per bullet line, for example:
> \`- Project Aurora ships in March\`

## Facts

## People

## Projects
`;
}

function buildGoalsContent(): string {
  return `# GOALS.md — What We're Building Together

> Goals guide Quanti's proactivity. Keep them current.

## Now
- Ship the Quanti Muse personal agent with a clean, MIT-licensed core.

## Next
- Make voice conversations feel instant, private, and multilingual.

## Someday
- Turn Quanti into a calm daily companion across every device.
`;
}

function buildDefaultMarkdown(
  name: MarkdownBrainFileName,
  persona: AgentPersona,
): string {
  switch (name) {
    case 'SOUL.md':
      return buildSoulContent(persona);
    case 'USER.md':
      return buildUserContent();
    case 'MEMORY.md':
      return buildMemoryContent();
    case 'GOALS.md':
      return buildGoalsContent();
  }
}

function clip(content: string, maxChars: number): string {
  const trimmed = content.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars).trimEnd()}\n…`;
}

// ============================================================================
// QuantiPersonaMemoryStore
// ============================================================================

/**
 * Living persona + editable Markdown brain, strictly partitioned by
 * `(tenantId, ownerId)` and backed by Hermes tenant-isolated memory.
 */
export class QuantiPersonaMemoryStore {
  private readonly brain: HermesMemoryAndSkills;
  private readonly now: () => Date;

  private readonly personas = new Map<string, AgentPersona>();
  private readonly files = new Map<string, Map<MarkdownBrainFileName, MarkdownBrainFile>>();
  private readonly syncedFactHashes = new Map<
    string,
    Map<MarkdownBrainFileName, Map<string, string>>
  >();

  constructor(brain: HermesMemoryAndSkills, options: QuantiPersonaMemoryStoreOptions = {}) {
    this.brain = brain;
    this.now = options.now ?? (() => new Date());
  }

  private assertScope(
    tenantId: string,
    ownerId: string,
  ): { tenantId: string; ownerId: string; scope: string } {
    const tenant = requireIdentifier(tenantId, 'tenantId');
    const owner = requireIdentifier(ownerId, 'ownerId');
    return { tenantId: tenant, ownerId: owner, scope: `${tenant}\u0000${owner}` };
  }

  // --------------------------------------------------------------------------
  // Persona
  // --------------------------------------------------------------------------

  public getPersona(tenantId: string, ownerId: string): AgentPersona {
    const { tenantId: tenant, ownerId: owner, scope } = this.assertScope(tenantId, ownerId);
    const existing = this.personas.get(scope);
    if (existing !== undefined) return existing;

    const persona: AgentPersona = Object.freeze({
      tenantId: tenant,
      ownerId: owner,
      name: DEFAULT_PERSONA_NAME,
      tagline: DEFAULT_TAGLINE,
      avatarPreset: 'iridescent-orb' as const,
      accentColor: DEFAULT_ACCENT_COLOR,
      voiceId: DEFAULT_VOICE_ID,
      language: DEFAULT_LANGUAGE,
      proactivity: 'balanced' as const,
      updatedAt: this.now().toISOString(),
    });
    this.personas.set(scope, persona);
    return persona;
  }

  public updatePersona(
    tenantId: string,
    ownerId: string,
    patch: AgentPersonaPatch,
  ): AgentPersona {
    const { tenantId: tenant, ownerId: owner, scope } = this.assertScope(tenantId, ownerId);
    const current = this.getPersona(tenant, owner);
    const raw = patch as unknown;

    if (raw === null || typeof raw !== 'object') {
      throw createQuantAiError('persona patch must be an object', 400, 'INVALID_REQUEST');
    }
    const candidate = raw as AgentPersonaPatch;

    const nextName =
      candidate.name !== undefined ? optionalString(candidate.name, 'name', 80, false) : undefined;
    const nextTagline =
      candidate.tagline !== undefined
        ? optionalString(candidate.tagline, 'tagline', 240, true)
        : undefined;
    const nextAvatar =
      candidate.avatarPreset !== undefined
        ? assertAvatarPreset(candidate.avatarPreset)
        : undefined;
    const nextAccent =
      candidate.accentColor !== undefined ? assertAccentColor(candidate.accentColor) : undefined;
    const nextVoice =
      candidate.voiceId !== undefined
        ? optionalString(candidate.voiceId, 'voiceId', 120, false)
        : undefined;
    const nextLanguage =
      candidate.language !== undefined
        ? optionalString(candidate.language, 'language', 32, false)
        : undefined;
    const nextProactivity =
      candidate.proactivity !== undefined
        ? assertProactivity(candidate.proactivity)
        : undefined;

    const changed =
      (nextName !== undefined && nextName !== current.name) ||
      (nextTagline !== undefined && nextTagline !== current.tagline) ||
      (nextAvatar !== undefined && nextAvatar !== current.avatarPreset) ||
      (nextAccent !== undefined && nextAccent !== current.accentColor) ||
      (nextVoice !== undefined && nextVoice !== current.voiceId) ||
      (nextLanguage !== undefined && nextLanguage !== current.language) ||
      (nextProactivity !== undefined && nextProactivity !== current.proactivity);

    if (!changed) return current;

    const persona: AgentPersona = Object.freeze({
      tenantId: tenant,
      ownerId: owner,
      name: nextName ?? current.name,
      tagline: nextTagline ?? current.tagline,
      avatarPreset: nextAvatar ?? current.avatarPreset,
      accentColor: nextAccent ?? current.accentColor,
      voiceId: nextVoice ?? current.voiceId,
      language: nextLanguage ?? current.language,
      proactivity: nextProactivity ?? current.proactivity,
      updatedAt: this.now().toISOString(),
    });
    this.personas.set(scope, persona);
    this.syncPersonaIntoSoul(tenant, owner, scope, persona);
    return persona;
  }

  private syncPersonaIntoSoul(
    tenantId: string,
    ownerId: string,
    scope: string,
    persona: AgentPersona,
  ): void {
    const soul = this.ensureMarkdownFile(tenantId, ownerId, scope, 'SOUL.md');
    const nextContent = applyPersonaBlock(soul.content, persona);
    if (nextContent === soul.content) return;
    this.writeMarkdownFile(scope, tenantId, ownerId, 'SOUL.md', nextContent, {
      syncFacts: false,
    });
  }

  // --------------------------------------------------------------------------
  // Markdown brain files
  // --------------------------------------------------------------------------

  public getMarkdownFile(
    tenantId: string,
    ownerId: string,
    name: MarkdownBrainFileName,
  ): MarkdownBrainFile {
    const { tenantId: tenant, ownerId: owner, scope } = this.assertScope(tenantId, ownerId);
    const fileName = assertMarkdownFileName(name);
    return this.ensureMarkdownFile(tenant, owner, scope, fileName);
  }

  public listMarkdownFiles(tenantId: string, ownerId: string): MarkdownBrainFile[] {
    const { tenantId: tenant, ownerId: owner, scope } = this.assertScope(tenantId, ownerId);
    return MARKDOWN_BRAIN_FILE_NAMES.map((name) =>
      this.ensureMarkdownFile(tenant, owner, scope, name),
    );
  }

  public saveMarkdownFile(
    tenantId: string,
    ownerId: string,
    name: MarkdownBrainFileName,
    content: string,
  ): MarkdownBrainFile {
    const { tenantId: tenant, ownerId: owner, scope } = this.assertScope(tenantId, ownerId);
    const fileName = assertMarkdownFileName(name);

    if (typeof content !== 'string') {
      throw createQuantAiError('markdown content must be a string', 400, 'INVALID_REQUEST');
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_MARKDOWN_BYTES) {
      throw createQuantAiError(
        `markdown file exceeds the ${MAX_MARKDOWN_BYTES} byte (64 KiB) limit`,
        400,
        'INVALID_REQUEST',
        { name: fileName, maxBytes: MAX_MARKDOWN_BYTES },
      );
    }

    this.ensureMarkdownFile(tenant, owner, scope, fileName);
    return this.writeMarkdownFile(scope, tenant, owner, fileName, content);
  }

  public appendMemoryBullet(
    tenantId: string,
    ownerId: string,
    bullet: string,
    category: MemoryCategory = 'fact',
  ): MarkdownBrainFile {
    const { tenantId: tenant, ownerId: owner, scope } = this.assertScope(tenantId, ownerId);

    if (typeof bullet !== 'string') {
      throw createQuantAiError('bullet must be a string', 400, 'INVALID_REQUEST');
    }
    const normalized = bullet.trim().replace(/^[-*]\s+/, '').trim();
    if (normalized.length === 0) {
      throw createQuantAiError('bullet must be a non-empty string', 400, 'INVALID_REQUEST');
    }
    if (!VALID_MEMORY_CATEGORIES.has(category)) {
      throw createQuantAiError(
        `Invalid memory category "${String(category)}"`,
        400,
        'INVALID_REQUEST',
      );
    }

    const file = this.ensureMarkdownFile(tenant, owner, scope, 'MEMORY.md');
    const base = file.content.endsWith('\n') ? file.content : `${file.content}\n`;
    const nextContent = `${base}- ${normalized}\n`;
    return this.writeMarkdownFile(scope, tenant, owner, 'MEMORY.md', nextContent, {
      memoryCategory: category,
    });
  }

  private ensureMarkdownFile(
    tenantId: string,
    ownerId: string,
    scope: string,
    name: MarkdownBrainFileName,
  ): MarkdownBrainFile {
    const existing = this.files.get(scope)?.get(name);
    if (existing !== undefined) return existing;

    let bucket = this.files.get(scope);
    if (bucket === undefined) {
      bucket = new Map<MarkdownBrainFileName, MarkdownBrainFile>();
      this.files.set(scope, bucket);
    }

    const persona = this.getPersona(tenantId, ownerId);
    const content = buildDefaultMarkdown(name, persona);
    const timestamp = this.now().toISOString();
    const file: MarkdownBrainFile = Object.freeze({
      name,
      content,
      version: 1,
      updatedAt: timestamp,
      sha256: sha256Hex(content),
    });
    bucket.set(name, file);
    return file;
  }

  private writeMarkdownFile(
    scope: string,
    tenantId: string,
    ownerId: string,
    name: MarkdownBrainFileName,
    content: string,
    options: { syncFacts?: boolean; memoryCategory?: MemoryCategory } = {},
  ): MarkdownBrainFile {
    const existing = this.ensureMarkdownFile(tenantId, ownerId, scope, name);
    const file: MarkdownBrainFile = Object.freeze({
      name,
      content,
      version: existing.version + 1,
      updatedAt: this.now().toISOString(),
      sha256: sha256Hex(content),
    });

    const bucket = this.files.get(scope);
    if (bucket === undefined) {
      throw createQuantAiError('markdown brain bucket is missing', 500, 'INTERNAL_ERROR');
    }
    bucket.set(name, file);

    if (options.syncFacts !== false && (name === 'MEMORY.md' || name === 'USER.md')) {
      this.syncMarkdownFacts(tenantId, ownerId, scope, name, content, options.memoryCategory);
    }
    return file;
  }

  private syncMarkdownFacts(
    tenantId: string,
    ownerId: string,
    scope: string,
    name: MarkdownBrainFileName,
    content: string,
    categoryOverride?: MemoryCategory,
  ): void {
    const facts = extractBulletFacts(content);
    if (facts.length === 0) return;

    let scopeHashes = this.syncedFactHashes.get(scope);
    if (scopeHashes === undefined) {
      scopeHashes = new Map<MarkdownBrainFileName, Map<string, string>>();
      this.syncedFactHashes.set(scope, scopeHashes);
    }
    let fileHashes = scopeHashes.get(name);
    if (fileHashes === undefined) {
      fileHashes = new Map<string, string>();
      scopeHashes.set(name, fileHashes);
    }

    const category: MemoryCategory =
      categoryOverride ?? (name === 'USER.md' ? 'preference' : 'fact');
    const owner = hermesOwnerId(tenantId, ownerId);

    for (const fact of facts) {
      const topicKey = deriveTopicKey(name, fact);
      const factHash = sha256Hex(fact.toLowerCase());
      if (fileHashes.get(topicKey) === factHash) continue;

      this.brain.remember({
        ownerId: owner,
        content: fact,
        category,
        tags: ['markdown', name.toLowerCase(), 'user-edit'],
        topicKey,
        importance: 0.7,
        source: `muse:${name}`,
        metadata: { markdownFile: name },
      });
      fileHashes.set(topicKey, factHash);
    }
  }

  // --------------------------------------------------------------------------
  // Prompt context for `/v1` inference
  // --------------------------------------------------------------------------

  public buildSystemPromptContext(tenantId: string, ownerId: string, query?: string): string {
    const { tenantId: tenant, ownerId: owner } = this.assertScope(tenantId, ownerId);

    if (query !== undefined && typeof query !== 'string') {
      throw createQuantAiError('query must be a string when provided', 400, 'INVALID_REQUEST');
    }
    const queryText = query?.trim() ?? '';

    const persona = this.getPersona(tenant, owner);
    const soul = this.getMarkdownFile(tenant, owner, 'SOUL.md');
    const user = this.getMarkdownFile(tenant, owner, 'USER.md');
    const recalled = this.brain.recall({
      ownerId: hermesOwnerId(tenant, owner),
      query: queryText,
      limit: 5,
    });

    const lines: string[] = [
      '# Quanti system context',
      '',
      '## Persona',
      `- Name: ${persona.name}`,
      `- Tagline: ${persona.tagline}`,
      `- Avatar: ${persona.avatarPreset}`,
      `- Accent: ${persona.accentColor}`,
      `- Voice: ${persona.voiceId}`,
      `- Language: ${persona.language}`,
      `- Proactivity: ${persona.proactivity}`,
      '',
      '## SOUL.md — character and operating rules',
      clip(soul.content, 2000),
      '',
      '## USER.md — user preferences and boundaries',
      clip(user.content, 2000),
    ];

    if (recalled.length > 0) {
      lines.push('', '## Recalled memories');
      for (const result of recalled) {
        lines.push(`- ${result.memory.content}`);
      }
    }

    return lines.join('\n');
  }
}
