import { exportPluginContainers, importPluginContainers, withPluginImportLock } from './PluginDatabase';

export const DEFAULT_IDB_STORES = [
	'Sessions',
	'Templates',
	'Names',
	'Themes',
	'Connections',
	'SamplerPresets',
	'SessionHistory',
	'Plugins',
] as const;

export class IndexedDBAdapter {
	dbName: string;
	dbVersion: number;
	storeNames: readonly string[];

	constructor(
		dbName = 'MiyaPad',
		dbVersion = 9,
		storeNames: readonly string[] = DEFAULT_IDB_STORES,
	) {
		this.dbName = dbName;
		this.dbVersion = dbVersion;
		this.storeNames = storeNames;
	}

	async init() {
		try {
			if (!await navigator.storage.persisted()) {
				const startTime = performance.now();
				const persistent = await navigator.storage.persist();
				const elapsedTime = performance.now() - startTime;
				
				if (!persistent && !localStorage.getItem('persistentStorageWarningShown')) {
					// If the response came back in less than 500ms, it was likely an automatic denial
					// (500ms is generally considered faster than human reaction time)
					if (elapsedTime < 500) {
						alert('Your browser has automatically denied persistent storage for Miyapad. Be aware that the browser may clear the database when under storage pressure. You might need to adjust your browser settings to enable this feature, or alternatively, you can use the Miyapad server.');
					} else {
						alert('You have chosen not to enable persistent storage for Miyapad. Be aware that the browser may clear the database when under storage pressure. As an optional alternative, you can use the Miyapad server.');
					}
					localStorage.setItem('persistentStorageWarningShown', 'true');
				}
			}
		} catch {}
	}

	async openDatabase(): Promise<IDBDatabase> {
		return new Promise((resolve, reject) => {
			const openRequest = indexedDB.open(this.dbName, this.dbVersion);

			openRequest.onerror = () => reject(openRequest.error);
			openRequest.onsuccess = () => resolve(openRequest.result);

			openRequest.onupgradeneeded = (event: IDBVersionChangeEvent) => {
				const request = event.target as IDBOpenDBRequest;
				const db = request.result;
				const transaction = request.transaction!;

				for (const storeName of this.storeNames) {
					if (!db.objectStoreNames.contains(storeName)) {
						db.createObjectStore(storeName);
					}
				}

				if (!this.storeNames.includes('PluginData') && db.objectStoreNames.contains('PluginData')) {
					db.deleteObjectStore('PluginData');
				}

				if (event.oldVersion === 2 && db.objectStoreNames.contains('Sessions') && db.objectStoreNames.contains('Names')) {
					// NameStore has been introduced in version 3.
					const sessionsStore = transaction.objectStore("Sessions");
					const namesStore = transaction.objectStore("Names");

					sessionsStore.openCursor().onsuccess = (e: Event) => {
						const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
						if (cursor) {
							const sessionData = cursor.value;
							const sessionId = cursor.key;

							if (sessionData && sessionData.name && typeof sessionId === 'number') {
								namesStore.add(sessionData.name, sessionId);
								delete sessionData.name;
								cursor.update(sessionData);
							}
							cursor.continue();
						}
					};
				}
			};
			openRequest.onblocked = () => console.warn('Request was blocked');
		});
	}

	async loadFromDatabase(db: IDBDatabase, storeName: string, key: IDBValidKey) {
		return new Promise<any>((resolve, reject) => {
			const tx = db.transaction(storeName, 'readonly');
			const store = tx.objectStore(storeName);
			const request = store.get(key);

			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}

	async loadAllFromDatabase(db: IDBDatabase, storeName: string) {
		return new Promise<Record<string, any>>((resolve, reject) => {
			const tx = db.transaction(storeName, 'readonly');
			const store = tx.objectStore(storeName);
			const request = store.openCursor();

			const allTables: Record<string, any> = {};

			request.onsuccess = async (event: Event) => {
				const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
				if (cursor) {
					allTables[cursor.key as string] = cursor.value;
					cursor.continue();
				} else {
					resolve(allTables);
				}
			};
			request.onerror = () => reject(request.error);
		});
	}

	async loadSessionInfoFromDatabase(db: IDBDatabase, storeName: string) {
		return new Promise<Record<string, any>>((resolve, reject) => {
			const tx = db.transaction("Names", 'readonly');
			const store = tx.objectStore("Names");
			const request = store.openCursor();

			const allTables: Record<string, any> = {};

			request.onsuccess = async (event: Event) => {
				const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
				if (cursor) {
					const key = cursor.key as string;
					// A rename or a pin before session keys were normalized left a second record
					// under the string form of the id. IndexedDB visits numeric keys first and
					// these object keys are strings either way, so without the hasOwn check that
					// leftover would overwrite the real record and hide its tags, pins and counters.
					if (key !== 'nextSessionId' && key !== 'selectedSessionId' && !Object.hasOwn(allTables, key)) {
						allTables[key] = cursor.value;
					}
					cursor.continue();
				} else {
					resolve(allTables);
				}
			};
			request.onerror = () => reject(request.error);
		});
	}
	

	async saveToDatabase(db: IDBDatabase, storeName: string, key: IDBValidKey, data: any) {
		return new Promise<void>((resolve, reject) => {
			const tx = db.transaction(storeName, 'readwrite');
			const store = tx.objectStore(storeName);
			const request = store.put(data, key);

			request.onsuccess = () => resolve(undefined);
			request.onerror = () => reject(request.error);
		});
	}

	async renameSessionInDatabase(db: IDBDatabase, storeName: string, key: IDBValidKey, newName: string) {
		return new Promise<void>((resolve, reject) => {
			const tx = db.transaction("Names", 'readwrite');
			const store = tx.objectStore("Names");
			const getRequest = store.get(key);
			getRequest.onsuccess = () => {
				const current = getRequest.result;
				// Spread the stored record so what a rename has no business touching — pinned,
				// tags, stats — survives it, the way the server's /rename already does.
				let dataToPut: Record<string, unknown> & { name: string; created: number | null; modified: number };
				if (current && typeof current === 'object' && current.name !== undefined) {
					dataToPut = { ...current, name: newName, created: current.created ?? null, modified: Date.now() };
				} else {
					dataToPut = { name: newName, created: null, modified: Date.now() };
				}
				const putRequest = store.put(dataToPut, key);
				putRequest.onsuccess = () => resolve(undefined);
				putRequest.onerror = () => reject(putRequest.error);
			};
			getRequest.onerror = () => reject(getRequest.error);
		});
	}

	async deleteFromDatabase(db: IDBDatabase, storeName: string, key: IDBValidKey) {
		return new Promise<void>((resolve, reject) => {
			const tx = db.transaction(storeName, 'readwrite');
			const store = tx.objectStore(storeName);
			store.delete(key);
			// Clears the string-keyed leftover described above, which only the session stores
			// can have. Deleting the session without it would leave that record to come back as
			// an empty session on the next load. Other stores are left alone: an imported
			// database keeps whatever key types it was exported with, so `1` and `"1"` may
			// legitimately be two records there.
			if ((storeName === 'Sessions' || storeName === 'Names') && typeof key === 'number') {
				store.delete(String(key));
			}

			tx.oncomplete = () => resolve(undefined);
			tx.onerror = () => reject(tx.error);
		});
	}

	async batchMutation(db: IDBDatabase, storeName: string, ops: BatchOp[]) {
		return new Promise<void>((resolve, reject) => {
			const tx = db.transaction(storeName, 'readwrite');
			const store = tx.objectStore(storeName);

			for (const op of ops) {
				if (op.type === 'save') {
					store.put(op.data, op.key);
				} else {
					store.delete(op.key);
				}
			}

			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
		});
	}

	async exportDatabase() {
		const db = await this.openDatabase();
		const exportObject: Record<string, any> = {};
		const storeNames = Array.from(db.objectStoreNames);

		const transaction = db.transaction(storeNames, 'readonly');
		transaction.onerror = (event: Event) => {
			console.error("Transaction error:", (event.target as IDBTransaction).error);
		};

		for (const storeName of storeNames) {
			exportObject[storeName] = [];
			const store = transaction.objectStore(storeName);
			const request = store.openCursor();

			await new Promise((resolve, reject) => {
				request.onsuccess = (event: Event) => {
					const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
					if (cursor) {
						exportObject[storeName].push({ key: cursor.key, value: cursor.value });
						cursor.continue();
					} else {
						resolve(undefined);
					}
				};
				request.onerror = (event: Event) => {
					reject((event.target as IDBRequest).error);
				};
			});
		}

		const knownPluginIds = Array.isArray(exportObject.Plugins)
			? exportObject.Plugins.map((item: { key: unknown }) => String(item.key))
			: [];
		Object.assign(exportObject, await exportPluginContainers(knownPluginIds));

		return exportObject;
	}

	async importDatabase(data: any) {
		return withPluginImportLock(async () => {
			const pluginData = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
			const pluginIds = pluginData
				? Object.keys(pluginData)
					.filter(key => key.startsWith('plugin:'))
					.map(key => key.slice('plugin:'.length))
				: [];

			// Snapshot and restore only the plugin containers present in the import payload before
			// mutating the main database, while holding the import lock so plugin writes cannot interleave.
			let previousContainers: Record<string, { key: IDBValidKey; value: unknown }[]> | null = null;
			if (pluginData && pluginIds.length > 0) {
				try {
					const existing = await exportPluginContainers(pluginIds, { onlyKnown: true });
					previousContainers = {};
					for (const id of pluginIds) {
						previousContainers[`plugin:${id}`] = existing[`plugin:${id}`] ?? [];
					}
				} catch {
					// Let importPluginContainers surface the container error cleanly before main writes.
					previousContainers = null;
				}
				try {
					await importPluginContainers(pluginData);
				} catch (err) {
					if (previousContainers) {
						await importPluginContainers(previousContainers).catch(() => {});
					}
					throw err;
				}
			}

			try {
				const db = await this.openDatabase();
				const storeNames = Array.from(db.objectStoreNames);
				const transaction = db.transaction(storeNames, 'readwrite');

				transaction.onerror = (event: Event) => {
					console.error("Transaction error:", (event.target as IDBTransaction).error);
				};

				for (const storeName of storeNames) {
					if (data[storeName]) {
						const store = transaction.objectStore(storeName);
						store.clear();
						for (const item of data[storeName]) {
							store.put(item.value, item.key);
						}
					}
				}

				await new Promise((resolve, reject) => {
					transaction.oncomplete = () => {
						resolve(undefined);
					};
					transaction.onerror = (event: Event) => {
						reject((event.target as IDBTransaction).error);
					};
					transaction.onabort = (event: Event) => {
						reject((event.target as IDBTransaction).error ?? new DOMException('Transaction aborted', 'AbortError'));
					};
				});
			} catch (err) {
				if (previousContainers) {
					await importPluginContainers(previousContainers).catch(() => {});
				}
				throw err;
			}
		});
	}
}
