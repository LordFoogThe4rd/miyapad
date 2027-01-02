import { parseEventStream, mapStreamChunks, applyTemperatureToProbs } from './common';

export async function llamaCppTokenCount({ endpoint, endpointAPIKey, proxyEndpoint, signal, ...options }: TokenCounterParams) {
	const res = await fetch(`${proxyEndpoint ?? endpoint}/tokenize`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(endpointAPIKey ? (proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}` } : { 'Authorization': `Bearer ${endpointAPIKey}` }) : {}),
			...(proxyEndpoint ? { 'X-Real-URL': endpoint } : {})
		},
		body: JSON.stringify(options),
		signal,
	});
	if (!res.ok)
		throw new Error(`HTTP ${res.status}`);
	const { tokens } = await res.json();
	return tokens.length + 1; // + 1 for BOS, I guess.
}

export async function llamaCppTokenize({ endpoint, endpointAPIKey, proxyEndpoint, signal, ...options }: TokenCounterParams) {
	const res = await fetch(`${proxyEndpoint ?? endpoint}/tokenize`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(endpointAPIKey ? (proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}` } : { 'Authorization': `Bearer ${endpointAPIKey}` }) : {}),
			...(proxyEndpoint ? { 'X-Real-URL': endpoint } : {})
		},
		body: JSON.stringify(options),
		signal,
	});
	if (!res.ok)
		throw new Error(`HTTP ${res.status}`);
	const { tokens } = await res.json();

	const strings = await Promise.all(tokens.map((token: number) =>
		llamaCppDetokenize({
			endpoint,
			endpointAPIKey,
			proxyEndpoint,
			signal,
			tokens: [token],
		})
	));

	return { ids: tokens, str: strings };
}

async function llamaCppDetokenize({ endpoint, endpointAPIKey, proxyEndpoint, signal, ...options }: ApiProviderParams & { tokens: number[] }) {
	const res = await fetch(`${proxyEndpoint ?? endpoint}/detokenize`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(endpointAPIKey ? (proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}` } : { 'Authorization': `Bearer ${endpointAPIKey}` }) : {}),
			...(proxyEndpoint ? { 'X-Real-URL': endpoint } : {})
		},
		body: JSON.stringify(options),
		signal,
	});
	if (!res.ok)
		throw new Error(`HTTP ${res.status}`);
	const { content } = await res.json();
	return content
}

export async function* llamaCppCompletion({ endpoint, endpointAPIKey, proxyEndpoint, signal, ...options }: ApiProviderParams & SamplerOptions): AsyncGenerator<CompletionChunk, void, unknown> {
	const res = await fetch(`${proxyEndpoint ?? endpoint}/completion`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(endpointAPIKey ? (proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}` } : { 'Authorization': `Bearer ${endpointAPIKey}` }) : {}),
			...(proxyEndpoint ? { 'X-Real-URL': endpoint } : {})
		},
		body: JSON.stringify({
			...options,
			cache_prompt: true,
		}),
		signal,
	});

	if (!res.ok) {
		throw new Error(`HTTP ${res.status}`);
	}

	interface LLamaCppChunk {
		content?: string;
		token?: string;
		top_logprobs?: Record<string, LogprobToken>;
		completion_probabilities?: Array<{
			top_probs?: LLamaCppProb[];
			probs?: LLamaCppProbItem[];
			top_logprobs?: Record<string, LogprobToken>;
		}>;
	}

	function yieldTokens(chunks: AnyIterable<LLamaCppChunk>) {
		return mapStreamChunks('llamacpp/completion', chunks, (chunk) => {
			const token = chunk.content || chunk.token;
			if (token !== undefined && token !== null && typeof token !== 'string') {
				throw new TypeError(`Expected token content to be a string, got ${typeof token}`);
			}
			if (!token) return null;
			if (chunk.completion_probabilities !== undefined && !Array.isArray(chunk.completion_probabilities)) {
				throw new TypeError(`Expected completion_probabilities to be an array, got ${typeof chunk.completion_probabilities}`);
			}
			const choice = chunk.completion_probabilities?.[0];

			let prob;
			let probs;
			if (choice?.top_probs) { // post_sampling_probs: true
				probs = choice.top_probs.map(({ token: t, prob: p }) => {
					if (t === token) prob = p;
					return { tok_str: t, prob: p };
				});
			} else {  // post_sampling_probs: false
				let rawProbsArr: ProbItem[] = [];
				if (choice?.probs) {
					rawProbsArr = choice.probs.map((p) => ({ tok_str: p.tok_str, prob: p.prob }));
				} else {
					const topLogprobs = choice?.top_logprobs || chunk.top_logprobs;
					if (topLogprobs !== undefined && (typeof topLogprobs !== 'object' || topLogprobs === null)) {
						throw new TypeError(`Expected top_logprobs to be an object, got ${typeof topLogprobs}`);
					}
					rawProbsArr = Object.values(topLogprobs || {} as Record<string, LogprobToken>).map(({ token: t, logprob }) => ({ tok_str: t, logprob }));
				}
				const res = applyTemperatureToProbs(rawProbsArr, token, options.temperature);
				probs = res.probs;
				prob = res.prob;
			}

			return {
				content: token,
				...(probs.length > 0 ? {
					prob: prob ?? -1,
					completion_probabilities: [{
						content: token,
						probs
					}]
				} : {})
			};
		});
	}

	if (options.stream) {
		yield* yieldTokens(parseEventStream(res.body, 'llamacpp/completion') as AsyncIterable<LLamaCppChunk>);
	} else {
		const data = await res.json();
		const { completion_probabilities = [] } = data;
		if (completion_probabilities.length > 0) {
			yield* yieldTokens(completion_probabilities as LLamaCppChunk[]);
		} else if (data.content) {
			yield { content: data.content };
		}
	}
}
