/**
 * Deterministic Promptfoo custom HTTP provider for the QuantAI /v1 replay stub.
 * Calls the real loopback `/v1/chat/completions` endpoint directly without
 * Promptfoo's built-in 429 exponential-backoff retry loop so HTTP 429
 * `TENANT_BUDGET_EXCEEDED` and 404 `RECORDING_NOT_FOUND` envelopes are verified immediately.
 */
export default class QuantV1ReplayProvider {
  id() {
    return 'quant-ai-v1-replay';
  }

  async callApi(prompt, context) {
    const baseUrl = String(process.env.QUANT_V1_BASE_URL || 'http://127.0.0.1:8787/v1').replace(/\/+$/, '');
    const token = String(process.env.QUANT_EVAL_TOKEN || '');
    const vars = (context && context.vars) || {};
    const model = typeof vars.model === 'string' && vars.model ? vars.model : 'quant-fast';

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    const text = await res.text();
    let body = {};
    try {
      body = JSON.parse(text);
    } catch {
      body = {};
    }

    const choice = Array.isArray(body.choices) ? body.choices[0] : undefined;
    const message = choice && typeof choice.message === 'object' && choice.message !== null ? choice.message : {};
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const usage = body.usage && typeof body.usage === 'object' ? body.usage : {};
    const error = body.error && typeof body.error === 'object' ? body.error : null;

    let output;
    if (typeof message.content === 'string' && message.content.trim() !== '') {
      output = message.content;
    } else if (toolCalls.length > 0) {
      output = JSON.stringify({ content: message.content ?? null, tool_calls: toolCalls });
    } else if (error) {
      output = JSON.stringify({ error });
    } else {
      output = text;
    }

    return {
      output,
      tokenUsage: {
        prompt: Number.isInteger(usage.prompt_tokens) ? usage.prompt_tokens : 0,
        completion: Number.isInteger(usage.completion_tokens) ? usage.completion_tokens : 0,
        total: Number.isInteger(usage.total_tokens) ? usage.total_tokens : 0,
      },
      metadata: {
        status: res.status,
        model_alias: body.model ?? res.headers.get('x-quant-model-alias'),
        request_id: res.headers.get('x-quant-request-id'),
        tool_calls: toolCalls,
        error,
        usage,
      },
    };
  }
}
