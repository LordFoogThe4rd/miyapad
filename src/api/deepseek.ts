import { parseEventStream, mapStreamChunks, applyTemperatureToProbs } from './common';

export async function deepseekModels({ endpoint, endpointAPIKey, proxyEndpoint, signal }: ApiProviderParams) {
  const finalEndpoint = proxyEndpoint ?? endpoint;
  const url = `${finalEndpoint}/models`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}`, 'X-Real-URL': endpoint } : { 'Authorization': `Bearer ${endpointAPIKey}` }),
    },
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const { data } = await res.json();
  return data.map((item: { id: string }) => item.id);
}

interface DeepseekConvertedOpts {
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string[];
  stream?: boolean;
  seed?: number;
}

function deepseekConvertOptions(options: SamplerOptions): DeepseekConvertedOpts {
  const out: DeepseekConvertedOpts = {};
  if (options.n_predict === -1) {
    out.max_tokens = 1024;
  } else if (options.n_predict !== undefined) {
    out.max_tokens = options.n_predict;
  }
  if (options.temperature !== undefined) out.temperature = options.temperature;
  if (options.top_p !== undefined) out.top_p = options.top_p;
  if (options.stop !== undefined) out.stop = options.stop;
  if (options.stream !== undefined) out.stream = options.stream;
  if (options.seed !== undefined && options.seed !== -1) out.seed = options.seed;
  return out;
}

export async function* deepseekChatCompletion({ endpoint, endpointAPIKey, proxyEndpoint, signal, ...options }: ApiProviderParams & SamplerOptions): AsyncGenerator<CompletionChunk, void, unknown> {
  const opts = {...options};
  const finalEndpoint = proxyEndpoint ?? endpoint;
  const res = await fetch(`${finalEndpoint}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}`, 'X-Real-URL': endpoint } : { 'Authorization': `Bearer ${endpointAPIKey}` }),
    },
    body: JSON.stringify({
      ...deepseekConvertOptions(opts),
      model: opts.model || 'deepseek-v4-flash',
      messages: opts.messages,
      ...(opts.n_probs && opts.n_probs > 0 ? { logprobs: true, top_logprobs: Math.min(opts.n_probs, 20) } : {}),
      thinking: { type: "disabled" },
    }),
    signal,
  });

  if (!res.ok) {
    let json;
    try { json = await res.json(); } catch {}
    if (json?.error?.message) throw new Error(json.error.message);
    throw new Error(`HTTP ${res.status}`);
  }

  interface DeepseekChatChunk {
    choices?: Array<{
      delta?: { content?: string };
      text?: string;
      logprobs?: {
        content?: Array<{ top_logprobs: LogprobToken[] }>;
      };
    }>;
  }

  function yieldTokens(chunks: AnyIterable<DeepseekChatChunk>) {
    return mapStreamChunks('deepseek/chat/completions', chunks, (chunk) => {
      if (chunk.choices !== undefined && !Array.isArray(chunk.choices)) {
        throw new TypeError(`Expected choices to be an array, got ${typeof chunk.choices}`);
      }
      if (!chunk.choices || chunk.choices.length === 0) return null;
      const choice = chunk.choices[0];
      if (!choice || typeof choice !== 'object') {
        throw new TypeError(`Expected choices[0] to be an object, got ${choice === null ? 'null' : typeof choice}`);
      }
      if (choice.delta !== undefined && choice.delta !== null && typeof choice.delta !== 'object') {
        throw new TypeError(`Expected choices[0].delta to be an object, got ${typeof choice.delta}`);
      }
      const token = choice.delta?.content || choice.text;
      if (token !== undefined && token !== null && typeof token !== 'string') {
        throw new TypeError(`Expected token content to be a string, got ${typeof token}`);
      }
      if (!token) return null;

      const topLogprobs = choice.logprobs?.content?.[0]?.top_logprobs;
      let probs: ProbItem[] = [];
      let prob: number | undefined;
      if (topLogprobs?.length) {
        const rawProbsArr = topLogprobs.map(({ token: t, logprob }) => ({ tok_str: t, logprob }));
        const res = applyTemperatureToProbs(rawProbsArr, token, opts.temperature);
        probs = res.probs;
        prob = res.prob;
      }

      return {
        content: token,
        ...(probs.length > 0 ? { prob: prob ?? -1, completion_probabilities: [{ content: token, probs }] } : {}),
      };
    });
  }

  if (opts.stream) {
    yield* yieldTokens(parseEventStream(res.body, 'deepseek/chat/completions') as AsyncIterable<DeepseekChatChunk>);
  } else {
    const { choices } = await res.json();
    if (choices?.[0]?.message?.content) {
      yield { content: choices[0].message.content };
    }
  }
}

export async function* deepseekCompletion({ endpoint, endpointAPIKey, proxyEndpoint, signal, ...options }: ApiProviderParams & SamplerOptions): AsyncGenerator<CompletionChunk, void, unknown> {
  const opts = {...options};
  const finalEndpoint = proxyEndpoint ?? endpoint;
  const res = await fetch(`${finalEndpoint}/beta/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}`, 'X-Real-URL': endpoint } : { 'Authorization': `Bearer ${endpointAPIKey}` }),
    },
    body: JSON.stringify({
      ...deepseekConvertOptions(opts),
      model: opts.model || 'deepseek-v4-flash',
      prompt: opts.prompt,
      ...(opts.n_probs && opts.n_probs > 0 ? { logprobs: Math.min(opts.n_probs, 20) } : {}),
    }),
    signal,
  });

  if (!res.ok) {
    let json;
    try { json = await res.json(); } catch {}
    if (json?.error?.message) throw new Error(json.error.message);
    throw new Error(`HTTP ${res.status}`);
  }

  interface DeepseekCompletionChunk {
    choices?: Array<{
      text?: string;
      logprobs?: {
        content?: Array<{ top_logprobs: LogprobToken[] }>;
        top_logprobs?: Array<Record<string, number>>;
      };
    }>;
  }

  function yieldTokens(chunks: AnyIterable<DeepseekCompletionChunk>) {
    return mapStreamChunks('deepseek/completions', chunks, (chunk) => {
      if (chunk.choices !== undefined && !Array.isArray(chunk.choices)) {
        throw new TypeError(`Expected choices to be an array, got ${typeof chunk.choices}`);
      }
      if (!chunk.choices || chunk.choices.length === 0) return null;
      const choice = chunk.choices[0];
      if (!choice || typeof choice !== 'object') {
        throw new TypeError(`Expected choices[0] to be an object, got ${choice === null ? 'null' : typeof choice}`);
      }
      const text = choice.text;
      if (text !== undefined && text !== null && typeof text !== 'string') {
        throw new TypeError(`Expected choices[0].text to be a string, got ${typeof text}`);
      }
      if (!text) return null;

      const logprobsData = choice.logprobs;
      let probs: ProbItem[] = [];
      let prob: number | undefined;
      let rawProbsArr: ProbItem[] = [];

      if (logprobsData?.content?.[0]?.top_logprobs) {
        rawProbsArr = logprobsData.content[0].top_logprobs.map(({ token, logprob }) => ({ tok_str: token, logprob }));
      } else if (logprobsData?.top_logprobs?.[0]) {
        const top_logprobs_obj = logprobsData.top_logprobs[0];
        if (typeof top_logprobs_obj !== 'object' || Array.isArray(top_logprobs_obj)) {
          throw new TypeError(`Expected logprobs.top_logprobs[0] to be an object, got ${Array.isArray(top_logprobs_obj) ? 'array' : typeof top_logprobs_obj}`);
        }
        rawProbsArr = Object.entries(top_logprobs_obj).map(([tok, logprob]) => ({ tok_str: tok, logprob }));
      }

      if (rawProbsArr.length > 0) {
        const res = applyTemperatureToProbs(rawProbsArr, text, opts.temperature);
        probs = res.probs;
        prob = res.prob;
      }

      return {
        content: text,
        ...(probs.length > 0 ? { prob: prob ?? -1, completion_probabilities: [{ content: text, probs }] } : {}),
      };
    });
  }

  if (opts.stream) {
    yield* yieldTokens(parseEventStream(res.body, 'deepseek/completions') as AsyncIterable<DeepseekCompletionChunk>);
  } else {
    const data = await res.json();
    if (data.choices?.[0]?.text) {
      yield { content: data.choices[0].text };
    }
  }
}

export async function deepseekAbortCompletion() {}
