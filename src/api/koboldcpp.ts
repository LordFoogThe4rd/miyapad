import { parseEventStream, mapStreamChunks, applyTemperatureToProbs } from './common';

export async function koboldCppTokenCount({ endpoint, endpointAPIKey, proxyEndpoint, signal, ...options }: TokenCounterParams) {
	const res = await fetch(`${proxyEndpoint ?? endpoint}/api/extra/tokencount`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(endpointAPIKey ? (proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}` } : { 'Authorization': `Bearer ${endpointAPIKey}` }) : {}),
			...(proxyEndpoint ? { 'X-Real-URL': endpoint } : {})
		},
		body: JSON.stringify({
			prompt: options.content
		}),
		signal,
	});
	if (!res.ok)
		throw new Error(`HTTP ${res.status}`);
	const { value } = await res.json();
	return value;
}

export async function koboldCppTokenize({ endpoint, endpointAPIKey, proxyEndpoint, signal, ...options }: TokenCounterParams) {
	const res = await fetch(`${proxyEndpoint ?? endpoint}/api/extra/tokencount`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(endpointAPIKey ? (proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}` } : { 'Authorization': `Bearer ${endpointAPIKey}` }) : {}),
			...(proxyEndpoint ? { 'X-Real-URL': endpoint } : {})
		},
		body: JSON.stringify({
			prompt: options.content
		}),
		signal,
	});
	if (!res.ok)
		throw new Error(`HTTP ${res.status}`);
	const { ids } = await res.json();
	ids.shift() // kobold automatically adds a token, so we need to remove it
	return {ids:ids,str:""};

}

export function koboldCppConvertOptions(options: SamplerOptions, endpoint: string) {
	const endpointHost = (() => { try { return new URL(endpoint).hostname; } catch { return ''; } })();
	const isHorde = endpointHost === "aihorde.net" || endpointHost.endsWith(".aihorde.net");
	const swapOption = (lhs: string, rhs: string) => {
		if (lhs in options) {
			options[rhs] = options[lhs];
			delete options[lhs];
		}
	};
	options.n_predict ??= isHorde ? 512 : 1024;
	if (options.n_predict === -1) {
		options.n_predict = isHorde ? 512 : 1024;
	}
	if ((options.n_predict ?? 0) < 16 && isHorde) {
		options.n_predict = 16;
	}
	swapOption("n_ctx", "max_context_length");
	swapOption("n_predict", "max_length");
	swapOption("n_probs", "logprobs");
	swapOption("repeat_penalty", "rep_pen");
	swapOption("repeat_last_n", "rep_pen_range");
	swapOption("tfs_z", "tfs");
	swapOption("typical_p", "typical");
	swapOption("seed", "sampler_seed");
	swapOption("stop", "stop_sequence");
	swapOption("ignore_eos", "use_default_badwordsids");
	return options;
}

export async function* koboldCppCompletion({ endpoint, endpointAPIKey, proxyEndpoint, signal, ...options }: ApiProviderParams & SamplerOptions): AsyncGenerator<CompletionChunk, void, unknown> {
	const res = await fetch(`${proxyEndpoint ?? endpoint}/api/${options.stream ? 'extra/generate/stream' : 'v1/generate'}`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(endpointAPIKey ? (proxyEndpoint ? { 'X-Real-Authorization': `Bearer ${endpointAPIKey}` } : { 'Authorization': `Bearer ${endpointAPIKey}` }) : {}),
			...(proxyEndpoint ? { 'X-Real-URL': endpoint } : {})
		},
		body: JSON.stringify({
			...koboldCppConvertOptions(options, endpoint)
		}),
		signal,
	});

	if (!res.ok) {
		throw new Error(`HTTP ${res.status}`);
	}

	interface KoboldCppChunk {
		token: string;
		top_logprobs?: Record<string, LogprobToken>;
	}

	function yieldTokens(chunks: AnyIterable<KoboldCppChunk>) {
		return mapStreamChunks('koboldcpp/generate/stream', chunks, (chunk) => {
			const { token, top_logprobs } = chunk;
			if (token !== undefined && token !== null && typeof token !== 'string') {
				throw new TypeError(`Expected token to be a string, got ${typeof token}`);
			}
			if (top_logprobs !== undefined && top_logprobs !== null && typeof top_logprobs !== 'object') {
				throw new TypeError(`Expected top_logprobs to be an object, got ${typeof top_logprobs}`);
			}

			let rawProbsArr = Object.values(top_logprobs ?? {}).map((entry) => {
				if (!entry || typeof entry !== 'object') {
					throw new TypeError(`Expected top_logprobs entry to be an object, got ${entry === null ? 'null' : typeof entry}`);
				}
				return { tok_str: entry.token, logprob: entry.logprob };
			});
			const res = applyTemperatureToProbs(rawProbsArr, token, options.temperature);
			const probs = res.probs;
			let prob = res.prob;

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
		yield* yieldTokens(parseEventStream(res.body, 'koboldcpp/generate/stream') as AsyncIterable<KoboldCppChunk>);
	} else {
		const { results } = await res.json();
		const probContent = results?.[0]?.logprobs?.content;
		if (probContent?.length) {
			yield* yieldTokens(probContent as KoboldCppChunk[]);
		} else if (results?.[0]?.text) {
			yield { content: results[0].text };
		}
	}
}

export async function koboldCppAbortCompletion({ endpoint, proxyEndpoint }: AbortParams) {
	try {
		await fetch(`${proxyEndpoint ?? endpoint}/api/extra/abort`, {
			method: 'POST',
			headers: {
				...(proxyEndpoint ? { 'X-Real-URL': endpoint } : {})
			},
		});
	} catch (e) {
		reportError(e);
	}
}
