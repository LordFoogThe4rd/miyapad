import { html } from 'htm/react';
import { createContext, useContext, useState, useRef, useCallback, useEffect, type ReactNode, type Dispatch, type SetStateAction } from 'react';
import { defaultPresets } from '../defaults/presets';
import type { GenerationState, InstructModalState, ProbsDelayTimerValue } from '../types/contexts';
import type { EditorAdapter } from '../editor/EditorAdapter';

export const GenerationContext = createContext<GenerationState | null>(null);

/** The value the provider rendered last, for plugins. Null until the provider mounts. */
let current: GenerationState | null = null;
export const currentGeneration = () => current;

export function GenerationProvider({ children, useSessionState }: { children: ReactNode; useSessionState: <T>(name: string, initialState: T) => [T, Dispatch<SetStateAction<T>>] }) {
	const promptEditorView = useRef<EditorAdapter>(null);
	const [promptEditorVersion, setPromptEditorVersion] = useState(0);
	const undoStack = useRef<(number | PromptChunk[])[]>([]);
	const redoStack = useRef<PromptChunk[][]>([]);
	const probsDelayTimer = useRef<ProbsDelayTimerValue | undefined>(undefined);
	const keyState = useRef<Record<string, boolean>>({});
	const sessionReconnectTimer = useRef<number | undefined>(undefined);
	const useScrollSmoothing = useRef(true);
	const hordeTaskId = useRef<string | undefined>(undefined);
	const lastEditMsRef = useRef(0);

	const [promptChunks, setPromptChunks] = useSessionState<PromptChunk[]>('prompt', defaultPresets.prompt);
	const [currentPromptChunk, setCurrentPromptChunk] = useState<{ index: number; top: number; left: number } | undefined>(undefined);
	const [undoHovered, setUndoHovered] = useState(false);
	const [showProbs, setShowProbs] = useState(true);
	const [cancel, setCancel] = useState<(() => void) | null>(null);
	const [sessionEndpointConnecting, setSessionEndpointConnecting] = useState(false);
	const [sessionEndpointError, setSessionEndpointError] = useState<string | undefined>(undefined);
	const [rejectedAPIKey, setRejectedAPIKey] = useState(false);
	const [openaiModels, setOpenaiModels] = useState<string[]>([]);
	const [tokens, setTokens] = useState(0);
	const [memoryTokenCount, setMemoryTokenCount] = useState(0);
	const [worldInfoTokenCount, setWorldInfoTokenCount] = useState(0);
	const [authorNoteTokenCount, setAuthorNoteTokenCount] = useState(0);
	const [tokensPerSec, setTokensPerSec] = useState(0.0);
	const [predictStartTokens, setPredictStartTokens] = useState(0);
	const [lastError, setLastError] = useState<string | undefined>(undefined);
	const [modalState, setModalState] = useState<Record<string, boolean>>({});
	const [contextMenuState, setContextMenuState] = useState({ visible: false, x: 0, y: 0 });
	const [instructModalState, setInstructModalState] = useState<InstructModalState>({});
	const [hordeQueuePos, setHordeQueuePos] = useState<number | undefined>(undefined);
	const [hordeProcessing, setHordeProcessing] = useState(false);
	const [ttsAvailable, setTTSAvailable] = useState(true);
	
	const toggleModal = (modalKey: string) => {
		setShowProbs(false);
		setModalState((prevState) => ({
			...prevState,
			[modalKey]: !prevState[modalKey],
		}));
	};

	// toggleModal is for buttons; anything opening a modal after an await needs this,
	// or a second completion toggles the modal shut
	const openModal = (modalKey: string) => {
		setShowProbs(false);
		setModalState((prevState) => ({
			...prevState,
			[modalKey]: true,
		}));
	};

	const closeModal = (modalKey: string) => {
		setModalState((prevState) => ({
			...prevState,
			[modalKey]: false,
		}));
	};
	
	const ttsNewText = useRef("");
	const ttsLastChunk = useRef("");
	const ttsQueue = useRef<string[]>([]);
	const ttsVoices = useRef<SpeechSynthesisVoice[]>([]);
	const ttsPaused = useRef(false);

	const activeGenId = useRef(0);
	const abortControllerRef = useRef<AbortController | null>(null);

	const [triggerPredict, setTriggerPredict] = useState(false);
	const [restartedPredict, setRestartedPredict] = useState(false);

	const replaceEditorText = useCallback((newText: string) => {
		const adapter = promptEditorView.current;
		if (!adapter) return;
		adapter.replaceText(newText);
	}, []);

	const state = {
		promptEditorView, promptEditorVersion, setPromptEditorVersion, replaceEditorText, undoStack, redoStack, probsDelayTimer, keyState, sessionReconnectTimer,
		useScrollSmoothing, hordeTaskId, lastEditMsRef,
		promptChunks, setPromptChunks, currentPromptChunk, setCurrentPromptChunk, undoHovered, setUndoHovered,
		showProbs, setShowProbs, cancel, setCancel, sessionEndpointConnecting, setSessionEndpointConnecting,
		sessionEndpointError, setSessionEndpointError, rejectedAPIKey, setRejectedAPIKey, openaiModels, setOpenaiModels,
		tokens, setTokens, memoryTokenCount, setMemoryTokenCount, worldInfoTokenCount, setWorldInfoTokenCount, authorNoteTokenCount, setAuthorNoteTokenCount, tokensPerSec, setTokensPerSec, predictStartTokens, setPredictStartTokens, lastError, setLastError,
		modalState, setModalState, openModal, contextMenuState, setContextMenuState,
		instructModalState, setInstructModalState, hordeQueuePos, setHordeQueuePos, hordeProcessing, setHordeProcessing,
		ttsAvailable, setTTSAvailable,
		ttsNewText, ttsLastChunk, ttsQueue, ttsVoices, ttsPaused, activeGenId, abortControllerRef, triggerPredict, setTriggerPredict, restartedPredict, setRestartedPredict,
		toggleModal, closeModal
	};

	// Update synchronously so plugin render-time reads see the current render's state.
	current = state;

	return html`
		<${GenerationContext.Provider} value=${state}>
			${children}
		</${GenerationContext.Provider}>
	`;
}

export const useGeneration = () => {
  const ctx = useContext(GenerationContext);
  if (!ctx) throw new Error('useGeneration must be used within a GenerationProvider');
  return ctx;
};
