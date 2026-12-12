// ============================================================================
// QuantAI Safety — Public Safety Primitives
// ============================================================================

export {
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_PATH_LENGTH,
  validateRelativePath,
  type LexicalDecision,
  type LexicalPolicyOptions,
  type PathDecision,
  type PathDenial,
  type PathDenialCode,
} from './path-policy.js';

export {
  nodeFsOps,
  resolveSafePath,
  type FsOps,
  type FsStatsLike,
  type ResolveSafePathOptions,
} from './fs-safe-guard.js';

export {
  DEFAULT_MAX_ARCHIVE_ENTRIES,
  DEFAULT_MAX_ARCHIVE_RATIO,
  DEFAULT_MAX_TOTAL_UNCOMPRESSED,
  inspectZipBuffer,
  inspectZipFile,
  type ArchiveInspection,
  type ArchiveInspectionFailure,
  type ArchiveInspectionSuccess,
  type ArchiveLimits,
  type ZipEntrySummary,
} from './archive-admission.js';
