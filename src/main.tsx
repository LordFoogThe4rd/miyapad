import { html } from 'htm/react';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from 'react-error-boundary';
import './polyfills';
import './styles.css';
import { IndexedDBAdapter } from './storage/IndexedDBAdapter';
import { ServerDBAdapter } from './storage/ServerDBAdapter';
import { SessionStorage } from './storage/SessionStorage';
import { TemplateStorage } from './storage/TemplateStorage';
import { ThemeStorage } from './storage/ThemeStorage';
import { ConnectionStorage } from './storage/ConnectionStorage';
import { SamplerPresetStorage } from './storage/SamplerPresetStorage';
import { PluginStorage } from './storage/PluginStorage';
import { PluginDatabase } from './storage/PluginDatabase';
import { pluginEditorFor, pluginHooksFor, pluginStateView, recordPluginRuntimeError, startPlugins } from './plugins';
import { pluginEvents } from './plugins/events';
import { pluginContext } from './plugins/context';
import { sessionDataFor } from './plugins/sessionData';
import { createPluginGenerate } from './plugins/generate';
import { currentSettings } from './contexts/SettingsContext';
import { currentGeneration } from './contexts/GenerationContext';
import { Modal } from './components/Modal';
import { InputBox } from './components/controls/InputBox';
import { InputSlider } from './components/controls/InputSlider';
import { SelectBox } from './components/controls/SelectBox';
import { Checkbox } from './components/controls/Checkbox';
import { CollapsibleGroup } from './components/controls/CollapsibleGroup';
import * as api from './api/index';
import { APP_VERSION } from './version';
import { useSessionState } from './hooks/useSessionState';
import { useStorageState } from './hooks/useStorageState';
import { CrashScreenFallback } from './components/CrashScreenFallback';
import { PluginsLoadingScreen } from './components/PluginsLoadingScreen';
import { App } from './App';
import en from './i18n/en.json';

async function main() {
	let dbAdapter: IndexedDBAdapter | ServerDBAdapter = new IndexedDBAdapter();
	let isMiyapadEndpoint = false;

	if (window.location.protocol != 'file:' && window.location.pathname == '/') {
		let serverAdapter = new ServerDBAdapter(window.location.protocol + '//' + window.location.host);
		try {
			await serverAdapter.init();
			dbAdapter = serverAdapter;
			isMiyapadEndpoint = true;
		} catch (e) {
			reportError(e);
		}
	}
	
	if (!isMiyapadEndpoint) {
		// Initialize IndexedDBAdapter
		await dbAdapter.init();
	}

	const sessionStorage = new SessionStorage(dbAdapter);
	await sessionStorage.init();

	const templateStorage = new TemplateStorage(dbAdapter);
	await templateStorage.init();

    const themeStorage = new ThemeStorage(dbAdapter);
    await themeStorage.init();

    const connectionStorage = new ConnectionStorage(dbAdapter);
    await connectionStorage.init();

    const samplerPresetStorage = new SamplerPresetStorage(dbAdapter);
    await samplerPresetStorage.init();

	let startupDone = false;
	const serverEndpoint = isMiyapadEndpoint ? window.location.protocol + '//' + window.location.host : undefined;
	let pluginStorage!: PluginStorage;
	const pluginDb = new PluginDatabase({
		serverEndpoint,
		onContainerError: (id, err) => {
			if (startupDone) {
				recordPluginRuntimeError(id, err.message);
			}
			if (pluginStorage?.plugins[id]?.enabled) {
				pluginStorage.setEnabled(id, false).catch(e => console.error(`[plugins] Couldn't switch off "${id}":`, e));
			}
		},
	});
	const safeMode = new URLSearchParams(window.location.search).has('safe');
	pluginStorage = new PluginStorage(dbAdapter, pluginDb);
	await pluginStorage.init({ safeMode });

	const rootEl = document.getElementById('root');
	if (!rootEl) throw new Error(en['main.rootNotFound']);
	// One root: the loading screen and the app are two renders of it.
	const root = createRoot(rootEl);

	let skipResolve!: () => void;
	const skip = new Promise<void>(resolve => { skipResolve = resolve; });
	let progress: { name: string; index: number; total: number } | undefined;
	// The loading screen is only drawn once startup has taken longer than the grace period.
	let splashShown = false;
	const renderSplash = () => root.render(html`
		<${ErrorBoundary} FallbackComponent=${CrashScreenFallback}>
			<${PluginsLoadingScreen}
				name=${progress?.name}
				index=${progress?.index}
				total=${progress?.total}
				onSkip=${skipResolve}/>
		</${ErrorBoundary}>`);

	sessionStorage.addEventListener('sessionchange', () => {
		pluginEvents.emit('sessionChange', { sessionId: sessionStorage.selectedSession });
	});

	const generate = createPluginGenerate({
		getSettings: currentSettings,
		connectionStorage,
		samplerPresetStorage,
		sessionStorage,
		isMiyapadEndpoint,
	});

	const pluginUi = Object.freeze({
		Modal,
		InputBox,
		InputSlider,
		SelectBox,
		Checkbox,
		CollapsibleGroup,
	});

	const started = startPlugins(pluginStorage, safeMode, id => {
		const record = pluginStorage.plugins[id];
		return {
			id,
			name: record.manifest.name,
			version: APP_VERSION,
			sessionStorage, templateStorage, themeStorage, connectionStorage, samplerPresetStorage,
			api, React, html,
			ui: pluginUi,
			get editor() {
				return pluginEditorFor(currentGeneration);
			},
			hooks: pluginHooksFor(id, record),
			events: pluginEvents.forPlugin(id),
			context: pluginContext.forPlugin(id, record.manifest.order),
			db: (name: string) => pluginDb.dbFor(id, name),
			storage: pluginDb.dbFor(id, ''),
			sessionData: sessionDataFor(id, sessionStorage),
			generate,
			// Views: the contexts have no value until the app draws, which is after plugins start.
			settings: pluginStateView(currentSettings),
			generation: pluginStateView(currentGeneration),
		};
	}, {
		skip,
		onProgress: (name, index, total) => {
			progress = { name, index, total };
			if (splashShown) renderSplash();
		},
	}, { server: isMiyapadEndpoint });

	const settled = await Promise.race([
		started.then(pluginStart => ({ done: true as const, pluginStart })),
		new Promise<{ done: false }>(resolve => setTimeout(resolve, 300, { done: false })),
	]);
	if (!settled.done) {
		splashShown = true;
		renderSplash();
	}
	const pluginStart = settled.done ? settled.pluginStart : await started;
	startupDone = true;

	const boundUseSessionState = <T,>(name: string, initialState: T) => useSessionState(sessionStorage, name, initialState);

	root.render(html`
		<${ErrorBoundary} FallbackComponent=${CrashScreenFallback}>
			<${App}
				sessionStorage=${sessionStorage}
				templateStorage=${templateStorage}
				themeStorage=${themeStorage}
				connectionStorage=${connectionStorage}
				samplerPresetStorage=${samplerPresetStorage}
				pluginStorage=${pluginStorage}
				pluginStart=${pluginStart}
				useSessionState=${boundUseSessionState}
				useDBTemplates=${(initialState: Record<string, InstructTemplate>) => useStorageState(templateStorage, initialState)}
				useDBThemes=${(initialState: Record<string, ThemeData>) => useStorageState(themeStorage, initialState)}
				useDBConnections=${(initialState: Record<string, ConnectionData>) => useStorageState(connectionStorage, initialState)}
				useDBSamplerPresets=${(initialState: Record<string, SamplerPresetData>) => useStorageState(samplerPresetStorage, initialState)}
				isMiyapadEndpoint=${isMiyapadEndpoint}/>
		</${ErrorBoundary}>`);
}

main();
