import { useEffect, useMemo } from 'react';
import { useSettings } from '../contexts/SettingsContext';
import { useGeneration } from '../contexts/GenerationContext';
import { usePromptBuilder } from './usePromptBuilder';
import { useTTS } from './useTTS';
import { getTokenCount, serverTokenCount, abortCompletion } from '../api/index';
import { buildLogitBiasParam } from '../api/common';
import { streamGeneration } from '../api/request';
import { API_LLAMA_CPP, API_OPENAI_COMPAT, API_AI_HORDE, API_DEEPSEEK } from '../constants';
import { replaceNewlines } from '../utils/strings';
import { regexLastIndexOf, createLenientRegex } from '../utils/regex';
import { isAbortError } from '../utils/errors';
import { createHookRunState, runMessagesHooks, runOutputHooks, runPromptHooks } from '../plugins';
import { pluginEvents, type GenerationMode } from '../plugins/events';

type PredictionCallback = (chunk: CompletionChunk) => boolean;

/**
 * Tokens in a chunk that carries no per-token probabilities. A streaming provider sends one
 * token per chunk, but a non-streaming one returns the whole completion as a single chunk,
 * and counting that as one token would put the session totals out by the length of the reply.
 *
 * ponytail: four characters per token, the usual rough ratio for English. Chunks that do
 * carry probabilities are still counted exactly, so this only covers the providers that
 * report nothing. Read the provider's own count (llama.cpp's `tokens_predicted`, OpenAI's
 * `usage.completion_tokens`) if it ever becomes worth threading through every api module.
 */
function estimateTokens(content: string): number {
	return Math.max(1, Math.round(content.length / 4));
}

export function useGenerationLogic() {
	const { endpoint, endpointAPI, endpointAPIKey, endpointModel, seed, maxPredictTokens, temperature, dynaTempRange, dynaTempExp, repeatPenalty, repeatLastN, penalizeNl, presencePenalty, frequencyPenalty, topK, topP, typicalP, minP, tfsZ, mirostat, mirostatTau, mirostatEta, xtcThreshold, xtcProbability, dryMultiplier, dryBase, dryAllowedLength, dryPenaltyRange, drySequenceBreakers, bannedTokens, ignoreEos, openaiPresets, stoppingStrings, useBasicStoppingMode, basicStoppingModeType, logitBias, enabledSamplers, grammar, useChatAPI, useTokenStreaming, disableLogprobs, postSamplingProbs, templates, selectedTemplate, chatMode, setChatMode, setUseChatAPI, setSelectedTemplate, isMiyapadEndpoint, sessionStorage, ttsEnabled, useServerTokenization, historyBeforeGenerate } = useSettings();
	const { promptEditorView, undoStack, redoStack, lastEditMsRef, probsDelayTimer, keyState, sessionReconnectTimer, useScrollSmoothing, hordeTaskId, promptChunks, setPromptChunks, currentPromptChunk, setCurrentPromptChunk, undoHovered, setUndoHovered, showProbs, setShowProbs, cancel, setCancel, sessionEndpointConnecting, setSessionEndpointConnecting, sessionEndpointError, setSessionEndpointError, rejectedAPIKey, setRejectedAPIKey, openaiModels, setOpenaiModels, tokens, setTokens, tokensPerSec, setTokensPerSec, predictStartTokens, setPredictStartTokens, lastError, setLastError, modalState, setModalState, contextMenuState, setContextMenuState, instructModalState, setInstructModalState, hordeQueuePos, setHordeQueuePos, hordeProcessing, setHordeProcessing, ttsAvailable, setTTSAvailable, ttsNewText, ttsLastChunk, ttsQueue, ttsVoices, ttsPaused, activeGenId, abortControllerRef, triggerPredict, setTriggerPredict, restartedPredict, setRestartedPredict } = useGeneration();
	const { fimPromptInfo, finalPromptText, convertChatToJSON } = usePromptBuilder();
	const logitBiasParam = useMemo(() => buildLogitBiasParam(logitBias, endpointAPI), [logitBias, endpointAPI]);
	const { ttsProcessQueue, ttsStop, ttsPushUserInput, ttsAddChunk, listTTSVoices } = useTTS();

	// predicts one {fill} placeholder
	async function fillPredict() {
		if (fimPromptInfo === undefined)
			return false;

		const { fimLeftChunks, fimRightChunks } = fimPromptInfo!;
		// No generation-id check here: predict() takes a new id itself and stops once a newer generation replaces it.
		predict(finalPromptText, fimLeftChunks!.length, (chunk: CompletionChunk) => {
			fimLeftChunks!.push(chunk);
			setPromptChunks((p: PromptChunk[]) => [
				...fimLeftChunks!,
				...fimRightChunks!
			]);
			setTokens((t: number) => t + (chunk?.completion_probabilities?.length ?? 1));
			return true;
		}, undefined, true, {}, 'fill');

		return true;
	}

	async function predict(prompt = finalPromptText, chunkCount = promptChunks.length, callback: PredictionCallback | undefined = undefined, abortController: AbortController | undefined = undefined, invalidatesUndo = false, customParams: Record<string, unknown> = {}, explicitMode?: GenerationMode) {
		const myId = ++activeGenId.current;

		if (!abortController && cancel) {
			cancel?.();

			// llama.cpp server sometimes generates gibberish if we stop and
			// restart right away (???)
			let cancelled = false;
			setCancel(() => () => cancelled = true);
			await new Promise(resolve => setTimeout(resolve, 500));
			if (cancelled)
				return false;
		}

		// predict the fill placeholder if it is present in the prompt.
		if (!callback && !restartedPredict && await fillPredict())
			return true;

		// Off by default: each generation would use up a slot of the kept versions.
		if (historyBeforeGenerate)
			sessionStorage.snapshot('generation');

		// Register the generation boundary after the early returns so cancel/fill
		// paths don't push a phantom entry, but still before the (possibly slow)
		// token-count request. The finally block pops it if no tokens are produced.
		if (!callback) {
			while (undoStack.current.length > 0) {
				const last = undoStack.current[undoStack.current.length - 1];
				if (typeof last === 'number' && last >= chunkCount) undoStack.current.pop();
				else break;
			}
			if (Array.isArray(undoStack.current)) undoStack.current.push(chunkCount);
		}

		let ac: AbortController;
		let cancelThis: (() => void) | null = null;
		if (!abortController) {
			ac = new AbortController();
			abortControllerRef.current = ac;
			cancelThis = () => {
				abortCompletion({
					endpoint,
					endpointAPI,
					...(endpointAPI == API_AI_HORDE ? { hordeTaskId: hordeTaskId.current } : {}),
					...(isMiyapadEndpoint ? { proxyEndpoint: sessionStorage.proxyEndpoint } : {})
				});
				ac.abort();
			};
			setCancel(() => cancelThis);
		} else {
			ac = abortController;
			cancelThis = () => {
				abortCompletion({
					endpoint,
					endpointAPI,
					...(endpointAPI == API_AI_HORDE ? { hordeTaskId: hordeTaskId.current } : {}),
					...(isMiyapadEndpoint ? { proxyEndpoint: sessionStorage.proxyEndpoint } : {})
				});
			};
			ac.signal.addEventListener('abort', cancelThis);
		}
		setLastError(undefined);

		let predictCount = 0;
		// Session counters, flushed once in the finally rather than per token.
		let predictTokens = 0;
		let predictChars = 0;
		// Everything this generation produced, for the plugins' output hooks.
		let predictText = '';
		let streamEnded = false;
		let generationStarted = false;
		let caughtAbort = false;
		const mode: GenerationMode = explicitMode ?? ((useChatAPI || chatMode) ? 'chat' : 'completion');
		// Separate from the tok/s startTime below, which is nudged backwards to compensate
		// for the first token and so no longer marks when streaming actually began.
		let streamStartMs = 0;
		ttsPushUserInput(); ttsPaused.current = false;
		try {
			// sometimes "getTokenCount" can take a while because the server is busy
			// so let's set the predictStartTokens beforehand.
			setPredictStartTokens(tokens);

			if (!callback) {
				const tokenCount = await (useServerTokenization && isMiyapadEndpoint && sessionStorage?.sessionEndpoint
					? serverTokenCount({ sessionEndpoint: sessionStorage.sessionEndpoint, content: prompt, signal: ac.signal })
				: getTokenCount({
						endpoint,
						endpointAPI,
						...(endpointAPI == API_OPENAI_COMPAT || endpointAPI == API_LLAMA_CPP || endpointAPI == API_DEEPSEEK ? { endpointAPIKey } : {}),
						content: prompt,
						signal: ac.signal,
						...(isMiyapadEndpoint ? { proxyEndpoint: sessionStorage.proxyEndpoint } : {})
				})
				);
				if (myId !== activeGenId.current) return;
				setTokens(tokenCount);
				setPredictStartTokens(tokenCount);

				// Chat Mode
				if ((chatMode || useChatAPI) && !restartedPredict && templates[selectedTemplate]) {
					// add user EOT template (instruct suffix) if not switch completion
					const { instSuf, instPre } = replaceNewlines(templates[selectedTemplate]);
					const instSufIndex = instSuf ? regexLastIndexOf(prompt, createLenientRegex(instSuf)) : -1;
					const instPreIndex = instPre ? regexLastIndexOf(prompt, createLenientRegex(instPre)) : -1;
					if (instSufIndex <= instPreIndex) {
						setPromptChunks((p: PromptChunk[]) => [...p, { type: 'user', content: instSuf }])
						prompt += instSuf;
					}
				}
				setRestartedPredict(false)
			}
			if (invalidatesUndo && myId === activeGenId.current) {
				undoStack.current = [];
			}
			if (myId === activeGenId.current) {
				redoStack.current = [];
				setUndoHovered(false);
				setRejectedAPIKey(false);
				useScrollSmoothing.current = true;
			}

			let stopParam: string[] = [];
			if (useBasicStoppingMode) {
				switch (basicStoppingModeType) {
					case 'new_line':
						stopParam = ['\n'];
						break;
					case 'fill_suffix':
						if (fimPromptInfo !== undefined) {
							const { fimLeftChunks, fimRightChunks } = fimPromptInfo!;
							const suffix = fimRightChunks![0]?.content;
							if (suffix && suffix.length > 0) {
								stopParam = [suffix.trim().substring(0, 2)];
							}
						}
						break;
				}
			} else {
				try {
				const parsed = JSON.parse(stoppingStrings);
				stopParam = Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : [];
			} catch (e: unknown) {
				console.error('Failed to parse stopping strings', stoppingStrings, e);
				stopParam = [];
			}
			}

			if (useChatAPI && !templates[selectedTemplate]) {
				const defaultTemplateKey = "Mistral" in templates ? "Mistral" : Object.keys(templates)[0];
				if (!defaultTemplateKey) {
					// this is bad...
					setChatMode(false);
					setUseChatAPI(false);
				} else {
					setSelectedTemplate(defaultTemplateKey);
				}
				setTriggerPredict(true);
				return;
			}

			// After the token count and the instruct suffix, so plugins see exactly what goes out.
			// The token counter keeps showing the count from before they changed it.
			const hookState = createHookRunState({ dryRun: false, mode });
			const raceAbort = <T,>(promise: Promise<T>): Promise<T | undefined> => {
				if (ac.signal.aborted) {
					hookState.aborted = true;
					return Promise.resolve(undefined);
				}
				return new Promise<T | undefined>((resolve, reject) => {
					const onAbort = () => {
						hookState.aborted = true;
						resolve(undefined);
					};
					ac.signal.addEventListener('abort', onAbort, { once: true });
					promise.then(
						value => {
							ac.signal.removeEventListener('abort', onAbort);
							resolve(value);
						},
						err => {
							ac.signal.removeEventListener('abort', onAbort);
							reject(err);
						},
					);
				});
			};

			const hookedPrompt = await raceAbort(runPromptHooks(prompt, hookState));
			if (ac.signal.aborted || myId !== activeGenId.current) return;
			if (hookState.aborted || hookedPrompt === undefined) return false;
			prompt = hookedPrompt;

			let messages: ChatMessage[] | undefined;
			if (useChatAPI) {
				const hookedMessages = await raceAbort(runMessagesHooks(convertChatToJSON(prompt, templates[selectedTemplate]), hookState));
				if (ac.signal.aborted || myId !== activeGenId.current) return;
				if (hookState.aborted || hookedMessages === undefined) return false;
				messages = hookedMessages;
			}

			let startTime = 0;
			setTokensPerSec(0.0);
			generationStarted = true;
			pluginEvents.emit('generationStart', { mode, sessionId: sessionStorage.selectedSession });

			for await (const chunk of streamGeneration({
				endpoint,
				endpointAPI,
				endpointAPIKey,
				endpointModel,
				useChatAPI,
				openaiPresets,
				postSamplingProbs,
				useTokenStreaming,
				disableLogprobs,
				proxyEndpoint: isMiyapadEndpoint ? sessionStorage.proxyEndpoint : undefined,
				prompt,
				messages,
				seed,
				maxPredictTokens,
				temperature,
				dynaTempRange,
				dynaTempExp,
				repeatPenalty,
				repeatLastN,
				penalizeNl,
				presencePenalty,
				frequencyPenalty,
				topK,
				topP,
				typicalP,
				minP,
				tfsZ,
				mirostat,
				mirostatTau,
				mirostatEta,
				xtcThreshold,
				xtcProbability,
				dryMultiplier,
				dryBase,
				dryAllowedLength,
				dryPenaltyRange,
				drySequenceBreakers,
				bannedTokens,
				ignoreEos,
				enabledSamplers,
				grammar,
				logitBias,
				logitBiasParam,
				stop: stopParam,
				signal: ac.signal,
				customParams: { ...customParams, ...hookState.params },
			})) {
				if (myId !== activeGenId.current) break;
				ac.signal.throwIfAborted();
				if (endpointAPI === API_AI_HORDE) {
					const hordeChunk = chunk as AIHordeChunk;
					switch (hordeChunk.status) {
					case 'queue_init':
						hordeTaskId.current = hordeChunk.taskId;
						continue;
					case 'queue_status':
						setHordeQueuePos(hordeChunk.position);
						setHordeProcessing(hordeChunk.processing ?? false);
						continue;
					}
				}
				const compChunk = chunk as CompletionChunk;
				if (compChunk.stopping_word)
					compChunk.content = compChunk.stopping_word;
				if (!compChunk.content) {
					continue;
				}
				if (startTime === 0) {
					startTime = performance.now();
				} else {
					if (predictCount === 1) {
						startTime -= performance.now() - startTime; // compensate for the first token
					}
					const elapsedTime = (performance.now() - startTime) / 1000; // in seconds
					setTokensPerSec((predictCount + 1) / elapsedTime);
				}
				if (callback) {
					if (!callback(compChunk))
						break;
				} else {
					if (myId !== activeGenId.current) break;
					setPromptChunks((p: PromptChunk[]) => [...p, compChunk]);
					setTokens((t: number) => t + (compChunk?.completion_probabilities?.length ?? 1));
				}
				predictCount += 1;
				predictTokens += compChunk?.completion_probabilities?.length ?? estimateTokens(compChunk.content);
				predictChars += compChunk.content.length;
				predictText += compChunk.content;
				if (streamStartMs === 0) streamStartMs = performance.now();
				pluginEvents.emit('generationChunk', { text: compChunk.content, chunk: compChunk });
				ttsAddChunk(compChunk.content);
			}
			streamEnded = true;
		} catch (e: unknown) {
			if (isAbortError(e)) {
				caughtAbort = true;
			} else {
				reportError(e);
				const errStr = String(e);
				if ((endpointAPI == API_OPENAI_COMPAT || endpointAPI == API_LLAMA_CPP || endpointAPI == API_DEEPSEEK) && errStr.includes("401")) {
					setLastError("Error: Rejected API Key");
					setRejectedAPIKey(true);
				} else if ((endpointAPI == API_OPENAI_COMPAT || endpointAPI == API_DEEPSEEK) && errStr.includes("403")) {
					setLastError("Error: Proxy access denied — check your endpoint URL");
				} else if ((endpointAPI == API_OPENAI_COMPAT || endpointAPI == API_DEEPSEEK) && errStr.includes("429")) {
					setLastError("Error: Insufficient Quota");
				} else {
					setLastError(errStr);
				}
			}
			return false;
		} finally {
			if (generationStarted) {
				const complete = streamEnded && myId === activeGenId.current;
				const aborted = caughtAbort || ac.signal.aborted || myId !== activeGenId.current;
				pluginEvents.emit('generationEnd', { text: predictText, complete, aborted });
			}
			// Counted even when a newer generation superseded this one: the tokens it did
			// produce were streamed into the prompt before it was cut off.
			if (predictCount > 0) {
				sessionStorage.addStats({
					generations: 1,
					genTokens: predictTokens,
					genChars: predictChars,
					genMs: Math.round(performance.now() - streamStartMs),
				});
				runOutputHooks(predictText, { complete: streamEnded && myId === activeGenId.current });
			}
			if (myId === activeGenId.current) {
				setCancel((c: (() => void) | null) => c === cancelThis ? null : c);
				abortControllerRef.current = null;
			}
			if (abortController)
				ac.signal.removeEventListener('abort', cancelThis);
			if (!callback) {
				if (predictCount === 0 && myId === activeGenId.current && Array.isArray(undoStack.current))
					undoStack.current.pop();
			}
			setTokensPerSec(0.0);
			hordeTaskId.current = undefined;
			setHordeQueuePos(undefined);
			setHordeProcessing(false);
			if (ttsEnabled) {
				if (ttsNewText.current.length) {
					if (!ttsPaused.current)
						ttsQueue.current.push(ttsNewText.current);
					ttsNewText.current = "";
				}
				if (!window.speechSynthesis.speaking && !window.speechSynthesis.pending) ttsProcessQueue();
			}
		}

		// Chat Mode
		if (myId === activeGenId.current && !callback && (chatMode || useChatAPI) && predictCount > 0) {
			// add bot EOT template (instruct prefix)
			const eotBot = templates[selectedTemplate]?.instPre?.replace(/\\n/g, '\n') ?? ''
			setPromptChunks((p: PromptChunk[]) => [...p, { type: 'user', content: eotBot }])
			prompt += `${eotBot}`
		}
		
		return true;
	}

	function undo() {
		if (!undoStack.current || !Array.isArray(undoStack.current) || !undoStack.current.length)
			return false;
		activeGenId.current++; // Invalidate any active generation
		lastEditMsRef.current = 0; // end any coalescing burst so the next edit starts a fresh checkpoint
		const last = undoStack.current.pop()!;
		if (Array.isArray(redoStack.current)) redoStack.current.push(promptChunks);
		if (typeof last === 'number') {
			// Generation boundary: undo back to the chunk count before it streamed.
			setPromptChunks((p: PromptChunk[]) => p.slice(0, last));
		} else {
			// User-edit checkpoint: restore the exact pre-edit chunk array.
			setPromptChunks(last);
		}
		if (!undoStack.current.length) setUndoHovered(false);
		return true;
	}

	function redo() {
		if (!redoStack.current || !Array.isArray(redoStack.current) || !redoStack.current.length)
			return false;
		activeGenId.current++; // Invalidate any active generation
		lastEditMsRef.current = 0; // end any coalescing burst so the next edit starts a fresh checkpoint
		const forward = redoStack.current.pop()!;
		if (Array.isArray(undoStack.current)) undoStack.current.push(promptChunks);
		setPromptChunks(forward);
		setUndoHovered(false);
		return true;
	}
	function undoAndPredict() {
		if (!undoStack.current.length) return;
		if (triggerPredict) return;
		const didUndo = undo();
		if (didUndo) {
			setTriggerPredict(true);
		}
	}
	useEffect(() => {
		if (triggerPredict) {
			predict();
			setTriggerPredict(false);
		}
	}, [triggerPredict]);
	return { predict, undo, redo, undoAndPredict, fillPredict };
}
