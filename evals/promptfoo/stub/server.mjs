#!/usr/bin/env node

import { createServer } from 'node:http';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

export const QUANTOS_MODEL_ALIASES = Object.freeze([
  'quant-fast',
  'quant-reason',
  'quant-code',
  'quant-vision',
  'quant-embed',
]);

export const QUANTOS_MODEL_TIERS = Object.freeze({
  'quant-fast': 'fast',
  'quant-reason': 'reasoning',
  'quant-code': 'code',
  'quant-vision': 'vision',
  'quant-embed': 'embedding',
});

export const DEFAULT_PORT = 8787;
export const DEFAULT_EVAL_TOKEN = 'quant-eval-local-token';
export const RECORDINGS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'recordings',
);

const MAX_BODY_BYTES = 1024 * 1024;

const BANNED_VENDOR_MARKERS = Object.freeze([
  'openai',
  'anthropic',
  'claude',
  'gemini',
  'deepseek',
  'mistral',
  'llama',
  'gpt-3',
  'gpt-4',
  'gpt-5',
  'openrouter',
  'api_key',
  'api-key',
  'sk-',
]);

function recordingError(source, message) {
  throw new Error(`Invalid recording "${source}": ${message}`);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

export function normalizeUserMessage(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function canonicalRequestKey(model, message) {
  return `${model}::${normalizeUserMessage(message)}`;
}

function assertAlias(model, source) {
  if (!QUANTOS_MODEL_ALIASES.includes(model)) {
    recordingError(source, `model "${String(model)}" is not a QuantOS model alias`);
  }
}

function assertUsage(usage, source) {
  if (!isPlainObject(usage)) recordingError(source, 'usage must be an object');
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
    if (!isNonNegativeInteger(usage[key])) {
      recordingError(source, `usage.${key} must be a non-negative integer`);
    }
  }
  if (usage.prompt_tokens + usage.completion_tokens !== usage.total_tokens) {
    recordingError(source, 'usage.total_tokens must equal prompt_tokens + completion_tokens');
  }
}

function assertToolCalls(toolCalls, source) {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    recordingError(source, 'tool_calls must be a non-empty array');
  }
  for (const [index, call] of toolCalls.entries()) {
    if (!isPlainObject(call)) recordingError(source, `tool_calls[${index}] must be an object`);
    if (typeof call.id !== 'string' || call.id.trim() === '') {
      recordingError(source, `tool_calls[${index}].id must be a non-empty string`);
    }
    if (call.type !== 'function') {
      recordingError(source, `tool_calls[${index}].type must be "function"`);
    }
    if (!isPlainObject(call.function)) {
      recordingError(source, `tool_calls[${index}].function must be an object`);
    }
    if (typeof call.function.name !== 'string' || !/^[a-z][a-z0-9_]*$/.test(call.function.name)) {
      recordingError(source, `tool_calls[${index}].function.name must be snake_case`);
    }
    if (typeof call.function.arguments !== 'string') {
      recordingError(source, `tool_calls[${index}].function.arguments must be a JSON string`);
    }
    let parsedArguments;
    try {
      parsedArguments = JSON.parse(call.function.arguments);
    } catch {
      recordingError(source, `tool_calls[${index}].function.arguments must parse as JSON`);
    }
    if (!isPlainObject(parsedArguments)) {
      recordingError(source, `tool_calls[${index}].function.arguments must decode to an object`);
    }
  }
}

function assertErrorEnvelope(envelope, source) {
  if (!isPlainObject(envelope)) recordingError(source, 'error envelope must be an object');
  if (typeof envelope.code !== 'string' || !/^[A-Z][A-Z0-9_]+$/.test(envelope.code)) {
    recordingError(source, 'error.code must be UPPER_SNAKE_CASE');
  }
  if (typeof envelope.message !== 'string' || envelope.message.trim() === '') {
    recordingError(source, 'error.message must be a non-empty string');
  }
  if (typeof envelope.retryable !== 'boolean') {
    recordingError(source, 'error.retryable must be a boolean');
  }
  if (typeof envelope.request_id !== 'string' || envelope.request_id.trim() === '') {
    recordingError(source, 'error.request_id must be a non-empty string');
  }
}

function assertNoVendorLeak(raw, source) {
  const serialized = JSON.stringify(raw).toLowerCase();
  for (const marker of BANNED_VENDOR_MARKERS) {
    if (serialized.includes(marker)) {
      recordingError(source, `contains forbidden vendor marker "${marker}"`);
    }
  }
}

function validateStreamingResponse(recording, source) {
  const { response, request } = recording;
  if (response.contentType !== 'text/event-stream') {
    recordingError(source, 'streaming recordings require contentType "text/event-stream"');
  }
  if (request.stream !== true) {
    recordingError(source, 'streaming recordings require request.stream === true');
  }
  if (!Array.isArray(response.sse) || response.sse.length < 2) {
    recordingError(source, 'response.sse must contain at least two chunk objects');
  }
  for (const [index, chunk] of response.sse.entries()) {
    if (!isPlainObject(chunk)) recordingError(source, `response.sse[${index}] must be an object`);
    if (chunk.model !== request.model) {
      recordingError(source, `response.sse[${index}].model must equal request.model`);
    }
    if (!Array.isArray(chunk.choices) || chunk.choices.length === 0) {
      recordingError(source, `response.sse[${index}].choices must be a non-empty array`);
    }
    const choice = chunk.choices[0];
    if (!isPlainObject(choice) || choice.index !== 0) {
      recordingError(source, `response.sse[${index}].choices[0] must be index 0`);
    }
    if (!isPlainObject(choice.delta)) {
      recordingError(source, `response.sse[${index}].choices[0].delta must be an object`);
    }
  }
  const lastChunk = response.sse[response.sse.length - 1];
  const finishReason = lastChunk.choices[0].finish_reason;
  if (typeof finishReason !== 'string' || finishReason === '') {
    recordingError(source, 'final SSE chunk must carry a finish_reason');
  }
  assertUsage(lastChunk.usage ?? response.usage, source);
}

function validateJsonResponse(recording, source) {
  const { response, request } = recording;
  if (request.stream !== false) {
    recordingError(source, 'JSON recordings require request.stream === false');
  }
  if (!isPlainObject(response.body)) recordingError(source, 'response.body must be an object');
  const body = response.body;
  if (body.object !== 'chat.completion') {
    recordingError(source, 'response.body.object must be "chat.completion"');
  }
  if (body.model !== request.model) {
    recordingError(source, 'response.body.model must equal request.model');
  }
  if (!Array.isArray(body.choices) || body.choices.length === 0) {
    recordingError(source, 'response.body.choices must be a non-empty array');
  }
  const choice = body.choices[0];
  if (!isPlainObject(choice) || choice.index !== 0) {
    recordingError(source, 'response.body.choices[0] must be index 0');
  }
  if (!isPlainObject(choice.message) || choice.message.role !== 'assistant') {
    recordingError(source, 'response.body.choices[0].message.role must be "assistant"');
  }
  const hasContent =
    typeof choice.message.content === 'string' && choice.message.content.trim() !== '';
  const hasToolCalls =
    Array.isArray(choice.message.tool_calls) && choice.message.tool_calls.length > 0;
  if (!hasContent && !hasToolCalls) {
    recordingError(source, 'assistant message must carry content or tool_calls');
  }
  if (hasToolCalls) assertToolCalls(choice.message.tool_calls, source);
  if (typeof choice.finish_reason !== 'string' || choice.finish_reason === '') {
    recordingError(source, 'response.body.choices[0].finish_reason must be set');
  }
  assertUsage(body.usage, source);
}

export function validateRecording(raw, source = 'inline') {
  if (!isPlainObject(raw)) recordingError(source, 'recording must be a JSON object');
  if (raw.schemaVersion !== 1) recordingError(source, 'schemaVersion must be 1');
  if (typeof raw.case !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw.case)) {
    recordingError(source, 'case must be kebab-case');
  }
  if (raw.description !== undefined && typeof raw.description !== 'string') {
    recordingError(source, 'description must be a string when present');
  }
  if (!isPlainObject(raw.request)) recordingError(source, 'request must be an object');
  if (!isPlainObject(raw.response)) recordingError(source, 'response must be an object');
  const { request, response } = raw;
  assertAlias(request.model, source);
  if (typeof request.userMessage !== 'string' || request.userMessage.trim() === '') {
    recordingError(source, 'request.userMessage must be a non-empty string');
  }
  if (typeof request.stream !== 'boolean') {
    recordingError(source, 'request.stream must be a boolean');
  }
  if (!Number.isInteger(response.status) || response.status < 200 || response.status > 599) {
    recordingError(source, 'response.status must be an HTTP status code');
  }
  if (response.status >= 200 && response.status < 300) {
    if (Array.isArray(response.sse)) {
      validateStreamingResponse(raw, source);
    } else {
      validateJsonResponse(raw, source);
    }
  } else {
    if (Array.isArray(response.sse)) {
      recordingError(source, 'error recordings cannot stream');
    }
    if (!isPlainObject(response.body)) recordingError(source, 'error response.body must be an object');
    if (response.body.choices !== undefined) {
      recordingError(source, 'error recordings must not include choices');
    }
    assertErrorEnvelope(response.body.error, source);
  }
  assertNoVendorLeak(raw, source);
  return raw;
}

export function loadRecordings(recordingsDir = RECORDINGS_DIR) {
  if (typeof recordingsDir !== 'string' || recordingsDir.trim() === '') {
    throw new Error('recordingsDir must be a non-empty path');
  }
  let stats;
  try {
    stats = statSync(recordingsDir);
  } catch {
    throw new Error(`recordings directory not found: ${recordingsDir}`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`recordings path is not a directory: ${recordingsDir}`);
  }
  const files = readdirSync(recordingsDir)
    .filter((name) => name.toLowerCase().endsWith('.json'))
    .sort();
  if (files.length === 0) {
    throw new Error(`no recording JSON files in ${recordingsDir}`);
  }
  const recordings = [];
  const seenCases = new Set();
  const seenKeys = new Set();
  for (const file of files) {
    const fullPath = path.join(recordingsDir, file);
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
    } catch (err) {
      throw new Error(
        `Invalid recording "${file}": malformed JSON (${err instanceof Error ? err.message : 'parse error'})`,
      );
    }
    validateRecording(parsed, file);
    if (seenCases.has(parsed.case)) {
      throw new Error(`Invalid recording "${file}": duplicate case "${parsed.case}"`);
    }
    const key = canonicalRequestKey(parsed.request.model, parsed.request.userMessage);
    if (seenKeys.has(key)) {
      throw new Error(`Invalid recording "${file}": duplicate request key for case "${parsed.case}"`);
    }
    seenCases.add(parsed.case);
    seenKeys.add(key);
    recordings.push(parsed);
  }
  return recordings;
}

function tokenMatches(provided, expected) {
  if (typeof provided !== 'string' || provided === '') return false;
  const providedDigest = createHash('sha256').update(provided).digest();
  const expectedDigest = createHash('sha256').update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function errorEnvelope(code, message, requestId, retryable = false) {
  return { error: { code, message, retryable, request_id: requestId } };
}

function resolveRequestId(req) {
  const header = req.headers['x-request-id'];
  const candidate = typeof header === 'string' ? header.trim() : '';
  if (/^[A-Za-z0-9._:-]{1,128}$/.test(candidate)) return candidate;
  return `req_${randomUUID()}`;
}

function sendJson(res, statusCode, body, headers) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buffer.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Request body exceeds 1 MiB limit');
        err.code = 'BODY_TOO_LARGE';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw === '') return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!isPlainObject(parsed)) {
          const err = new Error('Request body must be a JSON object');
          err.code = 'INVALID_JSON';
          return reject(err);
        }
        resolve(parsed);
      } catch {
        const err = new Error('Request body must be valid JSON');
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function createReplayServer({
  recordingsDir = RECORDINGS_DIR,
  port = DEFAULT_PORT,
  host = '127.0.0.1',
  token = process.env.QUANT_EVAL_TOKEN || DEFAULT_EVAL_TOKEN,
} = {}) {
  if (typeof token !== 'string' || token.trim() === '') {
    throw new Error('eval token must be a non-empty string');
  }
  const recordings = loadRecordings(recordingsDir);
  const byCase = new Map(recordings.map((recording) => [recording.case, recording]));
  const byKey = new Map(
    recordings.map((recording) => [
      canonicalRequestKey(recording.request.model, recording.request.userMessage),
      recording,
    ]),
  );

  const modelsPayload = Object.freeze({
    object: 'list',
    data: QUANTOS_MODEL_ALIASES.map((id) => ({
      id,
      object: 'model',
      created: 0,
      owned_by: 'quantos',
      quantos: { tier: QUANTOS_MODEL_TIERS[id] },
    })),
  });

  const server = createServer(async (req, res) => {
    const requestId = resolveRequestId(req);
    const method = req.method ?? 'GET';
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      sendJson(res, 400, errorEnvelope('INVALID_REQUEST', 'Malformed request URL', requestId), {
        'X-Quant-Request-Id': requestId,
      });
      return;
    }

    const baseHeaders = {
      'X-Quant-Request-Id': requestId,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    };

    try {
      if (method === 'GET' && pathname === '/v1/health') {
        sendJson(
          res,
          200,
          {
            ok: true,
            mode: 'replay-stub',
            recordings: recordings.length,
            cases: recordings.map((recording) => recording.case),
            models: QUANTOS_MODEL_ALIASES,
          },
          { ...baseHeaders, 'X-Quant-Model-Alias': 'none' },
        );
        return;
      }

      if (method === 'GET' && pathname === '/v1/models') {
        sendJson(res, 200, modelsPayload, baseHeaders);
        return;
      }

      if (pathname === '/v1/chat/completions' && method !== 'POST') {
        sendJson(
          res,
          405,
          errorEnvelope('METHOD_NOT_ALLOWED', `Method ${method} is not allowed`, requestId),
          baseHeaders,
        );
        return;
      }

      if (method === 'POST' && pathname === '/v1/chat/completions') {
        const authorization = req.headers.authorization;
        if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
          sendJson(
            res,
            401,
            errorEnvelope(
              'POLICY_DENIED',
              'Missing Authorization: Bearer <token> header.',
              requestId,
            ),
            baseHeaders,
          );
          return;
        }
        if (!tokenMatches(authorization.slice('Bearer '.length).trim(), token)) {
          sendJson(
            res,
            401,
            errorEnvelope('POLICY_DENIED', 'Invalid evaluation bearer token.', requestId),
            baseHeaders,
          );
          return;
        }

        const body = await readJsonBody(req);
        const model = body.model;
        if (typeof model !== 'string' || !QUANTOS_MODEL_ALIASES.includes(model)) {
          sendJson(
            res,
            404,
            errorEnvelope(
              'RECORDING_NOT_FOUND',
              `No recorded completion for model alias "${String(model)}".`,
              requestId,
            ),
            baseHeaders,
          );
          return;
        }

        const messages = Array.isArray(body.messages) ? body.messages : [];
        const userMessages = messages.filter(
          (message) =>
            isPlainObject(message) &&
            message.role === 'user' &&
            typeof message.content === 'string',
        );
        const userMessage = userMessages[userMessages.length - 1]?.content;
        if (typeof userMessage !== 'string' || normalizeUserMessage(userMessage) === '') {
          sendJson(
            res,
            400,
            errorEnvelope('INVALID_REQUEST', 'A user message is required', requestId),
            baseHeaders,
          );
          return;
        }

        const wantsStream = body.stream === true;
        const caseHeader = req.headers['x-quant-eval-case'];
        let recording;
        if (typeof caseHeader === 'string' && caseHeader.trim() !== '') {
          recording = byCase.get(caseHeader.trim());
          if (!recording || recording.request.model !== model) {
            sendJson(
              res,
              404,
              errorEnvelope(
                'RECORDING_NOT_FOUND',
                `No recording for case "${caseHeader.trim()}" and model alias "${model}".`,
                requestId,
              ),
              baseHeaders,
            );
            return;
          }
        } else {
          recording = byKey.get(canonicalRequestKey(model, userMessage));
          if (!recording) {
            sendJson(
              res,
              404,
              errorEnvelope(
                'RECORDING_NOT_FOUND',
                `No recorded completion for model alias "${model}" and user message "${normalizeUserMessage(userMessage)}".`,
                requestId,
              ),
              baseHeaders,
            );
            return;
          }
        }

        const streamingRecording = Array.isArray(recording.response.sse);
        if (wantsStream !== streamingRecording) {
          sendJson(
            res,
            404,
            errorEnvelope(
              'RECORDING_NOT_FOUND',
              `Case "${recording.case}" was recorded with stream=${streamingRecording}, but stream=${wantsStream} was requested.`,
              requestId,
            ),
            baseHeaders,
          );
          return;
        }

        const responseHeaders = {
          ...baseHeaders,
          'X-Quant-Model-Alias': recording.request.model,
        };

        if (recording.response.status >= 400) {
          const recordedError = recording.response.body.error;
          responseHeaders['X-Quant-Error-Code'] = recordedError.code;
          sendJson(
            res,
            recording.response.status,
            {
              error: {
                code: recordedError.code,
                message: recordedError.message,
                retryable: recordedError.retryable,
                request_id: requestId,
              },
            },
            responseHeaders,
          );
          return;
        }

        if (streamingRecording) {
          const sse = recording.response.sse;
          const usage = sse[sse.length - 1].usage ?? recording.response.usage;
          responseHeaders['X-Quant-Usage'] = JSON.stringify(usage);
          res.writeHead(recording.response.status, {
            ...responseHeaders,
            'content-type': 'text/event-stream; charset=utf-8',
            'x-accel-buffering': 'no',
          });
          res.flushHeaders();
          for (const chunk of sse) {
            res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          }
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        responseHeaders['X-Quant-Usage'] = JSON.stringify(recording.response.body.usage);
        sendJson(res, recording.response.status, recording.response.body, responseHeaders);
        return;
      }

      sendJson(
        res,
        404,
        errorEnvelope('NOT_FOUND', `Route not found: ${method} ${pathname}`, requestId),
        baseHeaders,
      );
    } catch (err) {
      if (err && err.code === 'BODY_TOO_LARGE') {
        sendJson(
          res,
          413,
          errorEnvelope('INVALID_REQUEST', 'Request body exceeds 1 MiB limit', requestId),
          baseHeaders,
        );
        return;
      }
      if (err && err.code === 'INVALID_JSON') {
        sendJson(
          res,
          400,
          errorEnvelope('INVALID_REQUEST', err.message, requestId),
          baseHeaders,
        );
        return;
      }
      sendJson(
        res,
        500,
        errorEnvelope(
          'INTERNAL_ERROR',
          err instanceof Error ? err.message : 'Unexpected replay stub failure',
          requestId,
        ),
        baseHeaders,
      );
    }
  });

  function listen(portOverride = port, hostOverride = host) {
    return new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once('error', onError);
      server.listen(portOverride, hostOverride, () => {
        server.off('error', onError);
        const address = server.address();
        const actualPort = typeof address === 'object' && address !== null ? address.port : portOverride;
        resolve({
          port: actualPort,
          host: hostOverride,
          url: `http://${hostOverride}:${actualPort}`,
        });
      });
    });
  }

  function close() {
    return new Promise((resolve, reject) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  return { server, recordings, listen, close, recordingsDir };
}

function parseCliArgs(argv) {
  const options = {
    port: Number(process.env.QUANT_STUB_PORT ?? DEFAULT_PORT),
    recordingsDir: process.env.QUANT_STUB_RECORDINGS_DIR ?? RECORDINGS_DIR,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    if (argument === '--port' || argument.startsWith('--port=')) {
      const value = argument.includes('=') ? argument.split('=')[1] : argv[++index];
      options.port = Number(value);
      continue;
    }
    if (argument === '--recordings' || argument.startsWith('--recordings=')) {
      options.recordingsDir = argument.includes('=') ? argument.split('=')[1] : argv[++index];
    }
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error(`Invalid port: ${String(options.port)}`);
  }
  return options;
}

const isDirectMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectMain) {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    if (options.help) {
      console.log(
        'Usage: node evals/promptfoo/stub/server.mjs [--port 8787] [--recordings <dir>]',
      );
      process.exit(0);
    }
    const instance = createReplayServer({
      recordingsDir: options.recordingsDir,
      port: options.port,
    });
    instance
      .listen()
      .then(({ url }) => {
        console.log(
          `[quant-eval-stub] mode=replay-stub listening on ${url} (${instance.recordings.length} recordings: ${instance.recordings
            .map((recording) => recording.case)
            .join(', ')})`,
        );
      })
      .catch((err) => {
        console.error('[quant-eval-stub] failed to start:', err);
        process.exitCode = 1;
      });
    const shutdown = () => {
      instance
        .close()
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    console.error('[quant-eval-stub] failed to start:', err);
    process.exitCode = 1;
  }
}
