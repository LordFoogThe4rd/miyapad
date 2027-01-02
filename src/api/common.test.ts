import { describe, it, expect, vi, afterEach } from 'vitest';
import { normalizeEndpoint, parseEventStream, mapStreamChunks, applyTemperatureToProbs, buildLogitBiasParam } from './common';
import { API_OPENAI_COMPAT, API_KOBOLD_CPP, API_AI_HORDE, API_LLAMA_CPP, API_DEEPSEEK } from '../constants';

describe('normalizeEndpoint', () => {
	describe('OpenAI Compat (strips /v1)', () => {
		it('strips trailing /v1', () => {
			expect(normalizeEndpoint('http://localhost:8080/v1', API_OPENAI_COMPAT)).toBe('http://localhost:8080');
		});

		it('strips trailing /v1/', () => {
			expect(normalizeEndpoint('http://localhost:8080/v1/', API_OPENAI_COMPAT)).toBe('http://localhost:8080');
		});

		it('preserves sub-paths like /v1/completions', () => {
			expect(normalizeEndpoint('http://localhost:8080/v1/completions', API_OPENAI_COMPAT)).toBe('http://localhost:8080/v1/completions');
		});

		it('preserves sub-paths like /v1/chat/completions', () => {
			expect(normalizeEndpoint('http://localhost:8080/v1/chat/completions', API_OPENAI_COMPAT)).toBe('http://localhost:8080/v1/chat/completions');
		});

		it('handles endpoint without /v1', () => {
			expect(normalizeEndpoint('http://localhost:8080/', API_OPENAI_COMPAT)).toBe('http://localhost:8080');
		});
	});

	describe('KoboldCPP (strips /api)', () => {
		it('strips trailing /api', () => {
			expect(normalizeEndpoint('http://localhost:5001/api', API_KOBOLD_CPP)).toBe('http://localhost:5001');
		});

		it('strips trailing /api/', () => {
			expect(normalizeEndpoint('http://localhost:5001/api/', API_KOBOLD_CPP)).toBe('http://localhost:5001');
		});

		it('does not strip /api from middle of path', () => {
			expect(normalizeEndpoint('http://localhost:5001/some/api/other', API_KOBOLD_CPP)).toBe('http://localhost:5001/some/api/other');
		});
	});

	describe('AI Horde (hardcoded URL)', () => {
		it('replaces any endpoint with the AI Horde URL', () => {
			expect(normalizeEndpoint('http://localhost:5000', API_AI_HORDE)).toBe('https://aihorde.net/api');
		});

		it('replaces any endpoint with the AI Horde URL even with trailing slash', () => {
			expect(normalizeEndpoint('http://localhost:5000/', API_AI_HORDE)).toBe('https://aihorde.net/api');
		});
	});

	describe('Other API types (no stripping)', () => {
		it('strips trailing slash only for llama.cpp', () => {
			expect(normalizeEndpoint('http://localhost:8080/', API_LLAMA_CPP)).toBe('http://localhost:8080');
		});

		it('passes endpoint through unchanged when no trailing slash', () => {
			expect(normalizeEndpoint('http://localhost:1234', API_LLAMA_CPP)).toBe('http://localhost:1234');
		});
	});

	describe('DeepSeek (no stripping)', () => {
		it('strips trailing slash only', () => {
			expect(normalizeEndpoint('http://localhost:8080/', API_DEEPSEEK)).toBe('http://localhost:8080');
		});

		it('passes endpoint through unchanged when no trailing slash', () => {
			expect(normalizeEndpoint('http://localhost:1234', API_DEEPSEEK)).toBe('http://localhost:1234');
		});
	});

	describe('error handling', () => {
		it('throws on malformed URL', () => {
			expect(() => normalizeEndpoint('not a url', API_OPENAI_COMPAT)).toThrow();
		});
	});

	describe('general normalization', () => {
		it('normalizes consecutive slashes in pathname', () => {
			expect(normalizeEndpoint('http://localhost:8080//v1', API_OPENAI_COMPAT)).toBe('http://localhost:8080');
		});

		it('normalizes consecutive slashes in pathname independently of API stripping', () => {
			expect(normalizeEndpoint('http://localhost:8080//foo', API_LLAMA_CPP)).toBe('http://localhost:8080/foo');
		});

		it('trims whitespace from endpoint', () => {
			expect(normalizeEndpoint('  http://localhost:8080/v1  ', API_OPENAI_COMPAT)).toBe('http://localhost:8080');
		});
	});
});

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks)
				controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

async function collect<T>(gen: AsyncGenerator<T, void, undefined>): Promise<T[]> {
	const out: T[] = [];
	for await (const value of gen)
		out.push(value);
	return out;
}

describe('parseEventStream', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('yields nothing and logs an error for a null stream', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await collect(parseEventStream(null, 'test/source'))).toEqual([]);
		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining('Missing response body stream'),
			expect.objectContaining({ source: 'test/source' }),
		);
	});

	it('parses each data line as its own JSON event', async () => {
		const events = await collect(parseEventStream(streamOf(
			'data: {"content":"a"}\n\ndata: {"content":"b"}\n\n'
		)));
		expect(events).toEqual([{ content: 'a' }, { content: 'b' }]);
	});

	it('accepts a data line with no space after the colon', async () => {
		expect(await collect(parseEventStream(streamOf('data:{"content":"a"}\n\n'))))
			.toEqual([{ content: 'a' }]);
	});

	it('buffers an event split across chunk boundaries', async () => {
		const events = await collect(parseEventStream(streamOf(
			'data: {"con', 'tent":"split"}\n', '\ndata: {"content":"next"}\n\n'
		)));
		expect(events).toEqual([{ content: 'split' }, { content: 'next' }]);
	});

	it('does not emit a spurious event when a CRLF is split across chunks', async () => {
		const events = await collect(parseEventStream(streamOf(
			'data: {"content":"a"}\r', '\ndata: {"content":"b"}\r\n'
		)));
		expect(events).toEqual([{ content: 'a' }, { content: 'b' }]);
	});

	it('skips events whose type is not "message"', async () => {
		const events = await collect(parseEventStream(streamOf(
			'event: ping\ndata: {"content":"ignored"}\n\ndata: {"content":"kept"}\n\n'
		)));
		expect(events).toEqual([{ content: 'kept' }]);
	});

	it('stops yielding at the [DONE] sentinel', async () => {
		const events = await collect(parseEventStream(streamOf(
			'data: {"content":"a"}\n\ndata: [DONE]\n\ndata: {"content":"never"}\n\n'
		)));
		expect(events).toEqual([{ content: 'a' }]);
	});

	it('throws and logs full error details when the payload carries an error', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		await expect(collect(parseEventStream(streamOf('data: {"error":{"message":"boom","code":500}}\n\n'), 'openai/completions')))
			.rejects.toThrow('boom');
		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining('Server error in SSE payload'),
			expect.objectContaining({
				source: 'openai/completions',
				lineNumber: 1,
				rawData: '{"error":{"message":"boom","code":500}}',
				error: { message: 'boom', code: 500 },
				payload: { error: { message: 'boom', code: 500 } },
			}),
		);

		consoleError.mockClear();
		await expect(collect(parseEventStream(streamOf('data: {"error":"rate limited"}\n\n'))))
			.rejects.toThrow('rate limited');
		expect(consoleError).toHaveBeenCalledTimes(1);

		consoleError.mockClear();
		await expect(collect(parseEventStream(streamOf('data: {"error":{"code":503}}\n\n'))))
			.rejects.toThrow('{"code":503}');
		expect(consoleError).toHaveBeenCalledTimes(1);
	});

	it('skips a malformed payload instead of aborting the stream and logs full details', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const events = await collect(parseEventStream(streamOf(
			'data: not json\n\ndata: {"content":"after"}\n\n'
		), 'openai/chat/completions'));
		expect(events).toEqual([{ content: 'after' }]);
		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining('Failed to parse SSE JSON payload'),
			expect.objectContaining({
				source: 'openai/chat/completions',
				chunkIndex: 1,
				lineNumber: 1,
				eventIndex: 0,
				eventType: 'message',
				rawLine: 'data: not json',
				rawData: 'not json',
				error: expect.any(SyntaxError),
			}),
		);
	});

	it('logs truncated trailing JSON when the stream closes without a trailing newline', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const events = await collect(parseEventStream(streamOf(
			'data: {"content":"ok"}\n\ndata: {"content":"cut'
		), 'llamacpp/completion'));
		expect(events).toEqual([{ content: 'ok' }]);
		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining('Failed to parse SSE JSON payload'),
			expect.objectContaining({
				source: 'llamacpp/completion',
				rawLine: 'data: {"content":"cut',
				rawData: '{"content":"cut',
				atStreamEnd: true,
				error: expect.any(SyntaxError),
			}),
		);
	});

	it('parses a complete final data line even without a trailing newline', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const events = await collect(parseEventStream(streamOf('data: {"content":"last"}')));
		expect(events).toEqual([{ content: 'last' }]);
		expect(consoleError).not.toHaveBeenCalled();
	});

	it('logs unrecognized non-SSE lines and ignores valid SSE comments, id, and retry fields', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const events = await collect(parseEventStream(streamOf(
			': keep-alive\nid: 1\nretry: 1000\n{"detail":"not sse"}\ndata: {"content":"ok"}\n\n'
		), 'openai/completions'));
		expect(events).toEqual([{ content: 'ok' }]);
		expect(consoleError).toHaveBeenCalledTimes(1);
		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining('Unrecognized SSE line'),
			expect.objectContaining({
				source: 'openai/completions',
				lineNumber: 4,
				rawLine: '{"detail":"not sse"}',
			}),
		);
	});

	it('logs SSE error events including when split across chunks', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const events = await collect(parseEventStream(streamOf(
			'event: error\n',
			'data: {"message":"overloaded"}\n\ndata: {"content":"ok"}\n\n'
		), 'deepseek/chat/completions'));
		expect(events).toEqual([{ content: 'ok' }]);
		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining('SSE error event'),
			expect.objectContaining({
				source: 'deepseek/chat/completions',
				eventType: 'error',
				rawData: '{"message":"overloaded"}',
				parsed: { message: 'overloaded' },
			}),
		);
	});

	it('logs and skips non-object JSON payloads instead of throwing', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const events = await collect(parseEventStream(streamOf(
			'data: null\n\ndata: 42\n\ndata: [1,2]\n\ndata: {"content":"ok"}\n\n'
		)));
		expect(events).toEqual([{ content: 'ok' }]);
		expect(consoleError).toHaveBeenCalledTimes(3);
		expect(consoleError).toHaveBeenNthCalledWith(
			1,
			expect.stringContaining('Unexpected non-object SSE JSON payload'),
			expect.objectContaining({ rawData: 'null', parsed: null }),
		);
	});

	it('logs stream read errors with parser state and skips logging AbortError', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const encoder = new TextEncoder();
		const failingStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode('data: {"content":"a"}\n\ndata: {"partial'));
			},
			pull(controller) {
				controller.error(new TypeError('connection reset'));
			},
		});

		await expect(collect(parseEventStream(failingStream, 'openai/completions')))
			.rejects.toThrow('connection reset');
		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining('Error reading event stream'),
			expect.objectContaining({
				source: 'openai/completions',
				chunkIndex: 1,
				eventIndex: 1,
				bufferedLine: 'data: {"partial',
				error: expect.any(TypeError),
			}),
		);

		consoleError.mockClear();
		const abortedStream = new ReadableStream<Uint8Array>({
			pull(controller) {
				controller.error(new DOMException('aborted', 'AbortError'));
			},
		});
		await expect(collect(parseEventStream(abortedStream))).rejects.toThrow('aborted');
		expect(consoleError).not.toHaveBeenCalled();
	});
});

describe('mapStreamChunks', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('logs detailed chunk context when parseChunk throws and does not double-log upstream errors', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const badChunk = { choices: [null] };

		await expect(collect(mapStreamChunks('openai/completions', [{ ok: true }, badChunk], (chunk) => {
			if ('choices' in chunk) throw new TypeError('bad choice');
			return { content: 'a' };
		}))).rejects.toThrow('bad choice');

		expect(consoleError).toHaveBeenCalledTimes(1);
		expect(consoleError).toHaveBeenCalledWith(
			'[stream] Failed to parse openai/completions chunk',
			expect.objectContaining({
				source: 'openai/completions',
				chunkIndex: 1,
				chunk: badChunk,
				error: expect.any(TypeError),
			}),
		);

		consoleError.mockClear();
		async function* failingUpstream() {
			throw new Error('upstream boom');
		}
		await expect(collect(mapStreamChunks('openai/completions', failingUpstream(), () => null)))
			.rejects.toThrow('upstream boom');
		expect(consoleError).not.toHaveBeenCalled();
	});
});

describe('applyTemperatureToProbs', () => {
	it('converts logprobs to probs and reports the chosen token at temperature 1', () => {
		const probs: ProbItem[] = [{ tok_str: 'a', logprob: Math.log(0.6) }, { tok_str: 'b', logprob: Math.log(0.4) }];
		const { probs: out, prob } = applyTemperatureToProbs(probs, 'b', 1);
		expect(out[0].prob).toBeCloseTo(0.6, 10);
		expect(out[1].prob).toBeCloseTo(0.4, 10);
		expect(prob).toBeCloseTo(0.4, 10);
	});

	it('treats a missing or non-finite temperature as 1', () => {
		const base: ProbItem[] = [{ tok_str: 'a', logprob: Math.log(0.6) }, { tok_str: 'b', logprob: Math.log(0.4) }];
		for (const temperature of [undefined, NaN, Infinity]) {
			const { probs } = applyTemperatureToProbs(structuredClone(base), 'a', temperature);
			expect(probs[0].prob).toBeCloseTo(0.6, 10);
			expect(probs[1].prob).toBeCloseTo(0.4, 10);
		}
	});

	it('leaves an existing prob untouched at temperature 1', () => {
		const { probs, prob } = applyTemperatureToProbs([{ tok_str: 'a', prob: 0.25, logprob: Math.log(0.9) }], 'a', 1);
		expect(probs[0].prob).toBe(0.25);
		expect(prob).toBe(0.25);
	});

	it('returns an undefined prob when the sampled token is absent from the list', () => {
		expect(applyTemperatureToProbs([{ tok_str: 'a', prob: 1 }], 'z', 1).prob).toBeUndefined();
	});

	it('sharpens the distribution below temperature 1 while preserving total mass', () => {
		const { probs, prob } = applyTemperatureToProbs(
			[{ tok_str: 'a', prob: 0.6 }, { tok_str: 'b', prob: 0.4 }], 'a', 0.5);
		expect(probs[0].prob).toBeCloseTo(0.36 / 0.52, 10);
		expect(probs[1].prob).toBeCloseTo(0.16 / 0.52, 10);
		expect(probs[0].prob! + probs[1].prob!).toBeCloseTo(1, 10);
		expect(prob).toBeCloseTo(0.36 / 0.52, 10);
	});

	it('flattens the distribution above temperature 1', () => {
		const { probs } = applyTemperatureToProbs(
			[{ tok_str: 'a', prob: 0.6 }, { tok_str: 'b', prob: 0.4 }], 'a', 2);
		expect(probs[0].prob!).toBeLessThan(0.6);
		expect(probs[1].prob!).toBeGreaterThan(0.4);
		expect(probs[0].prob! + probs[1].prob!).toBeCloseTo(1, 10);
	});

	it('clamps temperature to 0.01 rather than dividing by zero', () => {
		const { probs } = applyTemperatureToProbs(
			[{ tok_str: 'a', prob: 0.6 }, { tok_str: 'b', prob: 0.4 }], 'a', 0);
		expect(probs[0].prob).toBeCloseTo(1, 10);
		expect(probs[1].prob).toBeCloseTo(0, 10);
	});

	it('zeroes entries that carry neither prob nor logprob and drops the temp scratch key', () => {
		const { probs } = applyTemperatureToProbs(
			[{ tok_str: 'a', prob: 0.6 }, { tok_str: 'b' }], 'a', 0.5);
		expect(probs[1].prob).toBe(0);
		expect(probs.every(p => !Object.hasOwn(p, 'temp_p'))).toBe(true);
	});

	it('mutates and returns the array it was given', () => {
		const input: ProbItem[] = [{ tok_str: 'a', logprob: Math.log(0.5) }];
		const { probs } = applyTemperatureToProbs(input, 'a', 1);
		expect(probs).toBe(input);
		expect(input[0].prob).toBeCloseTo(0.5, 10);
	});
});

describe('buildLogitBiasParam', () => {
	const bias = { bias: {
		hello: { ids: [1, 2], strings: ['hello'], power: 55 },
		banned: { ids: [3], strings: ['banned'], power: -100 },
	}, model: 'none' };

	it('sends llama.cpp pairs, banned tokens as false and the rest scaled down', () => {
		expect(buildLogitBiasParam(bias, API_LLAMA_CPP)).toEqual([[1, 5.5], [2, 5.5], [3, false]]);
	});

	it('clamps to KoboldCpp/Horde range keyed by token id', () => {
		expect(buildLogitBiasParam(bias, API_KOBOLD_CPP)).toEqual({ 1: 55, 2: 55, 3: -100 });
		expect(buildLogitBiasParam(bias, API_AI_HORDE)).toEqual({ 1: 55, 2: 55, 3: -100 });
	});

	it('rounds to one decimal for OpenAI-compatible endpoints', () => {
		const odd = { bias: { x: { ids: [7], strings: ['x'], power: 12.345 } }, model: 'none' };
		expect(buildLogitBiasParam(odd, API_OPENAI_COMPAT)).toEqual({ 7: 12.3 });
		expect(buildLogitBiasParam(odd, API_DEEPSEEK)).toEqual({ 7: 12.3 });
	});

	it('is empty when there is no bias set', () => {
		expect(buildLogitBiasParam({ bias: {}, model: 'none' }, API_LLAMA_CPP)).toEqual([]);
		expect(buildLogitBiasParam(bias, -1)).toEqual({});
	});
});
