import { html } from 'htm/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap } from 'prosemirror-commands';
import { useSettings } from '../contexts/SettingsContext';
import { useGeneration } from '../contexts/GenerationContext';
import { usePromptBuilder } from '../hooks/usePromptBuilder';
import { useGenerationLogic } from '../hooks/useGenerationLogic';
import { EditorToolbar } from './EditorToolbar';
import { SearchAndReplaceWidget } from './SearchAndReplaceWidget';
import { useScreenshotCapture } from '../hooks/useScreenshotCapture';
import { ScreenshotPreviewModal } from './modals/ScreenshotPreviewModal';
import { chunkDecorationPlugin, chunkDecorationKey, chunkHoverPlugin, chunkHoverKey, type ChunkDecorationState, type ChunkHoverState } from '../editor/chunkDecorations';
import { markdownDecorationPlugin, markdownDecorationKey } from '../editor/markdownDecorations';
import { markdownCaretPlugin } from '../editor/markdownCaret';
import { diffPromptChunksWithMeta, spliceChunks, applyChunksToPM, textToDoc } from '../editor/syncReactToPM';
import { docText, flatTextLength } from '../editor/docText';
import { ProseMirrorAdapter, PROGRAMMATIC_EDIT, TEXT_CHANGES } from '../editor/EditorAdapter';
import { schema } from '../editor/schema';
import { DEFAULT_HISTORY_DELETION_THRESHOLD, positiveCount } from '../storage/SessionHistory';
import type { PromptContainerProps } from '../types/components';

const UNDO_COALESCE_MS = 500;

/** Characters a transaction's steps remove, counting paragraph breaks as `\n` like docText. Cheap: no full-text scan. */
function stepDeletedLength(tr: Transaction): number {
	let deleted = 0;
	tr.steps.forEach((step, i) => {
		step.getMap().forEach((oldStart, oldEnd) => {
			deleted += tr.docs[i]!.textBetween(oldStart, oldEnd, '\n').length;
		});
	});
	return deleted;
}

/** Characters a transaction's steps add, the mirror of stepDeletedLength. */
function stepInsertedLength(tr: Transaction): number {
	let inserted = 0;
	tr.steps.forEach((step, i) => {
		// The doc each step produced: tr.docs[i] is the doc it started from, so the one
		// after it is the next entry, and tr.doc for the last step.
		const after = tr.docs[i + 1] ?? tr.doc;
		step.getMap().forEach((_oldStart, _oldEnd, newStart, newEnd) => {
			inserted += after.textBetween(newStart, newEnd, '\n').length;
		});
	});
	return inserted;
}

/**
 * Length of the old text between the common prefix and suffix, i.e. what really changed.
 * EditorAdapter.replaceText swaps the whole document, which step-wise looks like deleting all of it.
 */
function replacedSpanLength(before: string, after: string): number {
	const max = Math.min(before.length, after.length);
	let start = 0;
	while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
	let end = 0;
	while (end < max - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
	return before.length - start - end;
}

export function PromptContainer({ sidebarHeight }: PromptContainerProps) {
	const { editorMode, setEditorMode, isMobile, tokenHighlightMode, tokenColorMode, promptAreaWidth, setPromptAreaWidth, showProbsMode, setShowProbsMode, spellCheck, sessionStorage, historyDeletionThreshold } = useSettings();
	const { promptEditorView, setPromptEditorVersion, promptChunks, setPromptChunks, currentPromptChunk, setCurrentPromptChunk, undoHovered, setUndoHovered, undoStack, redoStack, lastEditMsRef, showProbs, setShowProbs, cancel, keyState, probsDelayTimer, modalState, closeModal, toggleModal, setTriggerPredict } = useGeneration();
	const { promptText } = usePromptBuilder();
	const { undo, redo, undoAndPredict } = useGenerationLogic();
	const { takeScreenshot, screenshot } = useScreenshotCapture();

	const promptContainerRef = useRef<HTMLDivElement>(null);
	const [viewportWidth, setViewportWidth] = useState(() => typeof window !== 'undefined' ? window.innerWidth : 1280);
	const [sessionTitle, setSessionTitle] = useState(() => String(sessionStorage?.getProperty?.('name') ?? ''));
	const editorRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView>(null);
	const mdModeRef = useRef(editorMode === 'wysiwyg');
	const lastPromptChunksRef = useRef<PromptChunk[]>([]);
	// Initialised to a null hover so the first render does not dispatch an empty set
	const lastHoverRef = useRef<{ current: number | null; erase: number | null; mode: number }>({ current: null, erase: null, mode: tokenHighlightMode });
	const suppressSyncRef = useRef(false);
	// A session opens scrolled to the bottom: that is where its caret is put and where
	// the user left off. Consumed by the sync effect below, once the new text is in the doc.
	const scrollToBottomRef = useRef(true);
	const lastMouseToken = useRef<string | null>(null);
	const lastMousePos = useRef({ x: 0, y: 0 });
	const undoRef = useRef(undo);
	const redoRef = useRef(redo);
	const cancelRef = useRef(cancel);
	const deletionThresholdRef = useRef(DEFAULT_HISTORY_DELETION_THRESHOLD);
	useEffect(() => {
		undoRef.current = undo;
		redoRef.current = redo;
		cancelRef.current = cancel;
		deletionThresholdRef.current = positiveCount(historyDeletionThreshold, DEFAULT_HISTORY_DELETION_THRESHOLD);
	});

	useEffect(() => {
		if (!editorRef.current) return;
		const initialText = promptChunks.map((c: PromptChunk) => c.content).join('');
		const startState = EditorState.create({
			doc: textToDoc(schema, initialText),
			plugins: [
				chunkDecorationPlugin,
				chunkHoverPlugin,
				markdownDecorationPlugin(mdModeRef),
				// after the markdown plugin: it reads that plugin's decorations, and
				// apply() only sees the new state of plugins declared before it
				markdownCaretPlugin,
				keymap({
					'Mod-z': () => { if (cancelRef.current) (cancelRef.current as () => void)(); undoRef.current(); return true; },
					'Mod-y': () => { if (cancelRef.current) (cancelRef.current as () => void)(); redoRef.current(); return true; },
					'Shift-Mod-z': () => { if (cancelRef.current) (cancelRef.current as () => void)(); redoRef.current(); return true; },
					// PM preventDefaults Escape (captureKeyDown) so the window handler never
					// sees it while the editor is focused; handle cancel here instead.
					'Escape': () => { if (cancelRef.current) (cancelRef.current as () => void)(); return true; },
				}),
				keymap({ 'Mod-Enter': () => { setTriggerPredict(true); return true; } }),
				keymap(baseKeymap),
			],
		});
		const view = new EditorView(editorRef.current, {
			state: startState,
			editable: () => !cancelRef.current,
			attributes: { spellcheck: String(spellCheck) },
			handleDOMEvents: {
				keydown: (_v, e) => { keyState.current[(e as KeyboardEvent).key] = true; return false; },
				keyup: (_v, e) => { keyState.current[(e as KeyboardEvent).key] = false; return false; },
			},
			dispatchTransaction(tr) {
				const newState = view.state.apply(tr);
				view.updateState(newState);
				if (tr.docChanged && !suppressSyncRef.current) {
					const newDoc = docText(newState.doc);
					const prevChunks = lastPromptChunksRef.current;
					const deleted = stepDeletedLength(tr);
					// Text the adapter put in the document is not text the user entered, so it is
					// left out of the session's counters. Everything below still runs for it.
					if (!tr.getMeta(PROGRAMMATIC_EDIT))
						sessionStorage.addStats({ typedChars: stepInsertedLength(tr), deletedChars: deleted });
					// A large deletion can land within the idle window after the last version, so
					// version the text it removes right away.
					const threshold = deletionThresholdRef.current;
					if (deleted >= threshold && replacedSpanLength(docText(tr.before), newDoc) >= threshold) {
						sessionStorage.snapshot('deletion', { prompt: prevChunks });
					}
					const changes = tr.getMeta(TEXT_CHANGES);
					let newChunks = changes && spliceChunks(prevChunks, changes);
					// The splice trusts prevChunks to spell the text before the edit; if they ever
					// don't, its result would overwrite the prompt on the next sync, so diff instead.
					if (!newChunks || newChunks.map((c: PromptChunk) => c.content).join('') !== newDoc)
						newChunks = diffPromptChunksWithMeta(prevChunks, newDoc).chunks;
					// Snapshot the pre-edit chunks as an undo checkpoint so the user's edit is
					// itself undoable, and invalidate any redo history. Consecutive edits within
					// UNDO_COALESCE_MS share one checkpoint, so a burst of typing is one undo step.
					const now = Date.now();
					const lastEntry = undoStack.current[undoStack.current.length - 1];
					if (!(Array.isArray(lastEntry) && now - lastEditMsRef.current < UNDO_COALESCE_MS)) {
						undoStack.current.push(prevChunks);
					}
					redoStack.current = [];
					lastEditMsRef.current = now;
					lastPromptChunksRef.current = newChunks;
					setPromptChunks(newChunks);
				}
			},
		});
		viewRef.current = view;
		promptEditorView.current = new ProseMirrorAdapter(view, editorRef.current);
		setPromptEditorVersion(v => v + 1);
		lastPromptChunksRef.current = promptChunks;
		const decoState: ChunkDecorationState = {
			chunks: promptChunks, tokenColorMode, tokenHighlightMode,
		};
		const endPos = view.state.doc.content.size - 1;
		const tr = view.state.tr
			.setMeta(chunkDecorationKey, decoState)
			.setSelection(TextSelection.create(view.state.doc, endPos));
		view.dispatch(tr);
		return () => {
			view.destroy();
			promptEditorView.current = null;
		};
	}, []);

	useEffect(() => {
		function onSessionChange() {
			scrollToBottomRef.current = true;
			setSessionTitle(String(sessionStorage?.getProperty?.('name') ?? ''));
		}
		function onNameChange() {
			setSessionTitle(String(sessionStorage?.getProperty?.('name') ?? ''));
		}
		setSessionTitle(String(sessionStorage?.getProperty?.('name') ?? ''));
		sessionStorage.addEventListener('sessionchange', onSessionChange);
		sessionStorage.addEventListener('change', onNameChange);
		return () => {
			sessionStorage.removeEventListener('sessionchange', onSessionChange);
			sessionStorage.removeEventListener('change', onNameChange);
		};
	}, [sessionStorage]);

	useEffect(() => {
		const onResize = () => setViewportWidth(window.innerWidth);
		onResize();
		window.addEventListener('resize', onResize);
		return () => window.removeEventListener('resize', onResize);
	}, []);

	// Declared before the hover effect: React runs effects in declaration order
	// within a commit, which keeps lastPromptChunksRef fresh for the hover one.
	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		const newText = promptChunks.map((c: PromptChunk) => c.content).join('');
		// cheap length check first; the memoised string comparison only runs on a match
		const textChanged = newText.length !== flatTextLength(view.state.doc) || newText !== docText(view.state.doc);
		const decoState: ChunkDecorationState = {
			chunks: promptChunks, tokenColorMode, tokenHighlightMode,
		};
		suppressSyncRef.current = true;
		if (textChanged) {
			applyChunksToPM(view, promptChunks, decoState, !!cancel, editorRef.current);
		} else {
			view.dispatch(view.state.tr.setMeta(chunkDecorationKey, decoState));
		}
		lastPromptChunksRef.current = promptChunks;
		suppressSyncRef.current = false;
		if (scrollToBottomRef.current && editorRef.current) {
			scrollToBottomRef.current = false;
			editorRef.current.scrollTop = editorRef.current.scrollHeight;
		}
	}, [promptChunks, tokenColorMode, tokenHighlightMode]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		const lastUndo = undoStack.current.length > 0 ? undoStack.current[undoStack.current.length - 1] : null;
		const undoHoveredPos = undoHovered && typeof lastUndo === 'number' ? lastUndo : null;
		const currentIdx = currentPromptChunk?.index ?? null;
		// currentPromptChunk's object identity changes on every mouse move within a
		// chunk; skip the dispatch when the index/mode tuple is unchanged.
		//
		// Known soft edge, left deliberately: if chunk indices shift under a
		// stationary pointer, the tuple below can hold a stale index until the
		// pointer moves. It self-heals on the next base meta (which re-derives
		// hover decorations from stored state) and never leaves decorations
		// wiped — cosmetic lag, not the wiped-deco bug class that the
		// rebuild-on-base-meta path in chunkHoverPlugin fixes.
		if (lastHoverRef.current.current === currentIdx
			&& lastHoverRef.current.erase === undoHoveredPos
			&& lastHoverRef.current.mode === tokenHighlightMode) {
			return;
		}
		lastHoverRef.current = { current: currentIdx, erase: undoHoveredPos, mode: tokenHighlightMode };
		const hoverState: ChunkHoverState = {
			chunks: lastPromptChunksRef.current,
			tokenHighlightMode,
			currentPromptChunk: currentIdx,
			undoHovered: undoHoveredPos,
		};
		// meta-only transaction: docChanged stays false, no sync guard needed
		view.dispatch(view.state.tr.setMeta(chunkHoverKey, hoverState));
	}, [currentPromptChunk, undoHovered, tokenHighlightMode]);

	useEffect(() => {
		const el = editorRef.current;
		if (!el) return;
		function hideProbs(e: Event) {
			const related = (e as MouseEvent).relatedTarget as HTMLElement | null;
			if (related?.closest?.('#probs')) return;
			if (probsDelayTimer.current) {
				clearTimeout(probsDelayTimer.current.id);
				probsDelayTimer.current = undefined;
			}
			lastMouseToken.current = null;
			setCurrentPromptChunk(undefined);
			setShowProbs(false);
		}
		el.addEventListener('mouseleave', hideProbs);
		const pm = el.querySelector('.ProseMirror');
		pm?.addEventListener('mouseleave', hideProbs);
		return () => {
			el.removeEventListener('mouseleave', hideProbs);
			pm?.removeEventListener('mouseleave', hideProbs);
		};
	}, [setShowProbs, setCurrentPromptChunk]);

	useEffect(() => {
		viewRef.current?.setProps({ editable: () => !cancelRef.current });
		// Re-focus the editor when generation finishes (cancel cleared → editable again).
		// The browser blurs contenteditable elements when they become non-editable, so we
		// need to explicitly restore focus once the attribute flips back.
		if (!cancel && viewRef.current) {
			// Microtask so the DOM has updated contenteditable before we focus.
			queueMicrotask(() => viewRef.current?.focus());
		}
	}, [cancel]);

	useEffect(() => {
		viewRef.current?.setProps({ attributes: { spellcheck: String(spellCheck) } });
	}, [spellCheck]);

	useEffect(() => {
		mdModeRef.current = editorMode === 'wysiwyg';
		// meta-only transaction: forces the plugin to rebuild (or clear)
		// decorations without touching the document
		viewRef.current?.dispatch(viewRef.current.state.tr.setMeta(markdownDecorationKey, true));
	}, [editorMode]);

	useEffect(() => {
		function onKeyDown(e: KeyboardEvent) {
			setShowProbs(e.ctrlKey || e.metaKey);
		}
		function onKeyUp(e: KeyboardEvent) {
			setShowProbs(e.ctrlKey || e.metaKey);
		}
		function onBlur() {
			setShowProbs(false);
		}
		if (showProbsMode === 1) {
			window.addEventListener('keydown', onKeyDown);
			window.addEventListener('keyup', onKeyUp);
			window.addEventListener('blur', onBlur);
		} else {
			setShowProbs(false);
		}
		return () => {
			window.removeEventListener('keydown', onKeyDown);
			window.removeEventListener('keyup', onKeyUp);
			window.removeEventListener('blur', onBlur);
		};
	}, [showProbsMode, setShowProbs]);

	// apply the persisted prompt area width
	useLayoutEffect(() => {
		const container = promptContainerRef.current;
		if (!container) return;
		if (promptAreaWidth) {
			container.style.setProperty('min-width', promptAreaWidth);
			container.style.setProperty('max-width', promptAreaWidth);
		} else {
			container.style.removeProperty('min-width');
			container.style.removeProperty('max-width');
		}
	}, [promptAreaWidth]);

	// container resize (operates on #prompt-container boundaries)
	useEffect(() => {
		const container = promptContainerRef.current;
		if (!container) return;
		const el = container;
		let isDragging = false;
		let startX: number | undefined;
		let startEdge: string | undefined;
		let startNumericWidth: number | undefined;
		const edgeDetectionZone = 5;
		function getNearEdge(e: MouseEvent) {
			const rect = el.getBoundingClientRect();
			if (e.clientX - rect.left < edgeDetectionZone && e.clientX - rect.left > 0) {
				return 'left';
			} else if (rect.right - e.clientX < edgeDetectionZone && rect.right - e.clientX > 0) {
				return 'right';
			}
			return false;
		}
		function startDragging(e: MouseEvent) {
			const edge = getNearEdge(e);
			if (!edge) return;
			isDragging = true;
			const invEdgePos = edge === 'right' ? el.getBoundingClientRect().left : el.getBoundingClientRect().right;
			startX = e.clientX - invEdgePos;
			startNumericWidth = el.getBoundingClientRect().width;
			startEdge = edge;
		}
		function drag(e: MouseEvent) {
			switch (getNearEdge(e)) {
				case 'right':
					el.style.cursor = 'col-resize';
					el.style.borderRight = '2px dotted var(--color-light)';
					break;
				case 'left':
					el.style.cursor = 'col-resize';
					el.style.borderLeft = '2px dotted var(--color-light)';
					break;
				default:
					el.style.cursor = '';
					el.style.borderRight = '2px dotted transparent';
					el.style.borderLeft = '2px dotted transparent';
					break;
			}
			if (!isDragging) return;
			const minWidth = 200;
			const invEdgePos = startEdge === 'right' ? el.getBoundingClientRect().left : el.getBoundingClientRect().right;
			const currentX = e.clientX - invEdgePos;
			const delta = (currentX - startX!) * (startEdge === 'right' ? 1 : -1);
			setPromptAreaWidth(`${Math.max(minWidth, startNumericWidth! + delta)}px`);
		}
		function stopDragging() { isDragging = false; }
		el.addEventListener('mousedown', startDragging);
		document.addEventListener('mousemove', drag);
		document.addEventListener('mouseup', stopDragging);
		document.addEventListener('mouseleave', stopDragging);
		return () => {
			el.removeEventListener('mousedown', startDragging);
			document.removeEventListener('mousemove', drag);
			document.removeEventListener('mouseup', stopDragging);
			document.removeEventListener('mouseleave', stopDragging);
		};
	}, []);

	function onEditorMouseMove(e: React.MouseEvent<HTMLDivElement>) {
		const adapter = promptEditorView.current;
		if (!adapter) return;
		if (showProbsMode === -1 && tokenHighlightMode === -1) return;
		const dx = Math.abs(e.clientX - lastMousePos.current.x);
		const dy = Math.abs(e.clientY - lastMousePos.current.y);
		if (dx < 5 && dy < 5 && lastMouseToken.current !== null) return;
		lastMousePos.current = { x: e.clientX, y: e.clientY };

		const probs = (e.target as HTMLElement)?.closest?.('#probs');
		if (probs) {
			if (probsDelayTimer.current?.hiding) {
				clearTimeout(probsDelayTimer.current.id);
				probsDelayTimer.current = undefined;
			}
			return;
		}

		const pos = adapter.posAtCoords({ x: e.clientX, y: e.clientY });
		if (pos === null) {
			if (lastMouseToken.current !== null && showProbs && !probsDelayTimer.current?.hiding) {
				clearTimeout(probsDelayTimer.current?.id);
				const timer = setTimeout(() => {
					probsDelayTimer.current = undefined;
					lastMouseToken.current = null;
					setCurrentPromptChunk(undefined);
					setShowProbs(false);
				}, 500);
				probsDelayTimer.current = { id: timer, hiding: true };
			} else if (!showProbs && !probsDelayTimer.current) {
				setCurrentPromptChunk(undefined);
			}
			return;
		}

		let offset = 0;
		let targetIndex = -1;
		for (let i = 0; i < promptChunks.length; i++) {
			const end = offset + promptChunks[i].content.length;
			if (targetIndex === -1 && pos >= offset && pos < end) { targetIndex = i; }
			offset = end;
		}
		if (targetIndex === -1) {
			// Cursor at/past the document end (pos equals total length) maps to the last chunk.
			if (promptChunks.length === 0) return;
			targetIndex = promptChunks.length - 1;
		}

		const coords = adapter.coordsAtPos(Math.min(pos, offset));
		if (!coords) return;
		const top = coords.top;
		const left = coords.left + (coords.right - coords.left) / 2;
		const tokenKey = `${targetIndex}-${Math.round(top)}-${Math.round(left)}`;

		const isSameToken = lastMouseToken.current === tokenKey;
		if (!isSameToken) {
			lastMouseToken.current = tokenKey;
			setCurrentPromptChunk({ index: targetIndex, top, left });
		}

		if (isSameToken && probsDelayTimer.current?.hiding) {
			clearTimeout(probsDelayTimer.current.id);
			probsDelayTimer.current = undefined;
		}

		switch (showProbsMode) {
			case 0:
				const isTimerForThisToken = probsDelayTimer.current?.tokenKey === tokenKey;
				if (!isSameToken || (!showProbs && !isTimerForThisToken)) {
					if (showProbs) setShowProbs(false);
					clearTimeout(probsDelayTimer.current?.id);
					const timer = setTimeout(() => {
						probsDelayTimer.current = undefined;
						setShowProbs(true);
					}, 300);
					probsDelayTimer.current = { id: timer, hiding: false, tokenKey: tokenKey };
				}
				break;
			case 1:
				if (showProbs !== (e.ctrlKey || e.metaKey)) {
					setShowProbs(e.ctrlKey || e.metaKey);
				}
				break;
		}
	}

	// Measure against viewport minus sidebar rather than .prompt-workspace.clientWidth,
	// because body.attachSidebar shrink-wraps .prompt-workspace to its content.
	const sidebarWidth = isMobile ? 0 : (document.getElementById('sidebar')?.offsetWidth || 266);
	const availableWidth = Math.max(0, viewportWidth - sidebarWidth);
	const parsedPromptWidth = promptAreaWidth ? parseFloat(promptAreaWidth) : 0;
	const minRoomForRail = (Number.isFinite(parsedPromptWidth) && parsedPromptWidth > 0 ? parsedPromptWidth : 320) + 60;
	const toolbarLayout: 'rail' | 'top' = isMobile || availableWidth < minRoomForRail ? 'top' : 'rail';

	return html`
		<div
			className=${`prompt-workspace is-toolbar-${toolbarLayout}`}
			style=${{ marginBottom: isMobile ? sidebarHeight + 'px' : 0 }}>
			<${EditorToolbar}
				layout=${toolbarLayout}
				sessionTitle=${sessionTitle}
				editorMode=${editorMode}
				onOpenPreferences=${() => toggleModal("preferences")}
				onOpenSearch=${() => toggleModal("searchAndReplace")}
				onToggleMarkdown=${() => setEditorMode((m: 'source' | 'wysiwyg') => m === 'source' ? 'wysiwyg' : 'source')}
				onTakeScreenshot=${takeScreenshot}/>
			<div ref=${promptContainerRef} id="prompt-container" onMouseMove=${onEditorMouseMove}>
				<div ref=${editorRef} id="pm-editor" />
				<${SearchAndReplaceWidget}
					isOpen=${modalState.searchAndReplace}
					closeWidget=${() => closeModal("searchAndReplace")}
					id="searchAndReplace"
					editorView=${promptEditorView}
					promptText=${promptText}
					cancel=${cancel}/>
				<${ScreenshotPreviewModal}
					isOpen=${!!modalState.screenshot}
					closeModal=${() => closeModal("screenshot")}
					screenshot=${screenshot}/>
			</div>
		</div>
	`;
}
