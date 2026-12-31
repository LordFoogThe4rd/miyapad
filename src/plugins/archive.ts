import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { ManifestValidationError, parseManifest } from './manifest';

export const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
export const MAX_DECOMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
/** 1 KB of compressed DEFLATE input expands to at most ~1 MB per push (1032:1 theoretical max). */
const UNZIP_CHUNK_BYTES = 1024;

const ALLOWED_ENTRIES = new Set(['manifest.json', 'main.js', 'CHANGELOG.md']);
const AsyncFunction = (async () => {}).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;

export type PluginArchiveErrorKind =
	| 'archive-too-large'
	| 'decompressed-too-large'
	| 'entry-too-large'
	| 'not-zip'
	| 'missing-manifest'
	| 'bad-manifest-json'
	| 'invalid-manifest'
	| 'missing-main'
	| 'unbundled-esm'
	| 'syntax-error';

export class PluginArchiveError extends Error {
	readonly kind: PluginArchiveErrorKind;

	constructor(kind: PluginArchiveErrorKind, message: string) {
		super(message);
		this.name = 'PluginArchiveError';
		this.kind = kind;
	}
}

export interface ParsedPluginArchive {
	manifest: PluginManifest;
	code: string;
	changelog?: string;
}

/** Checks the PKZIP local-file or empty-archive magic bytes (`PK\x03\x04` or `PK\x05\x06`). */
export function isZipBytes(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === 0x50 &&
		bytes[1] === 0x4b &&
		((bytes[2] === 0x03 && bytes[3] === 0x04) ||
			(bytes[2] === 0x05 && bytes[3] === 0x06) ||
			(bytes[2] === 0x07 && bytes[3] === 0x08))
	);
}

/** Checks that the buffer has a ZIP End of Central Directory (EOCD) record (`PK\x05\x06`). */
function hasZipEocd(bytes: Uint8Array): boolean {
	if (bytes.byteLength < 22) return false;
	const minOffset = Math.max(0, bytes.byteLength - 65557);
	for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
		if (
			bytes[i] === 0x50 &&
			bytes[i + 1] === 0x4b &&
			bytes[i + 2] === 0x05 &&
			bytes[i + 3] === 0x06
		) {
			return true;
		}
	}
	return false;
}

/**
 * Unpacks and validates a `.miyaplugin` zip archive without executing plugin code.
 * Only `manifest.json`, `main.js` and `CHANGELOG.md` are read; all other paths are ignored.
 */
export function parsePluginArchive(bytes: Uint8Array): ParsedPluginArchive {
	if (bytes.byteLength > MAX_ARCHIVE_BYTES) {
		throw new PluginArchiveError('archive-too-large', 'Plugin archive exceeds the 10 MB limit');
	}
	if (!isZipBytes(bytes) || !hasZipEocd(bytes)) {
		throw new PluginArchiveError('not-zip', 'Not a valid .miyaplugin zip archive');
	}

	const entries: Record<string, Uint8Array> = {};
	let declaredTotal = 0;
	let actualTotal = 0;
	let streamError: unknown = null;

	const unzipper = new Unzip();
	unzipper.register(UnzipInflate);
	unzipper.register(UnzipPassThrough);
	unzipper.onfile = file => {
		if (streamError) return;
		if (typeof file.originalSize === 'number') {
			if (file.originalSize > MAX_ENTRY_BYTES) {
				streamError = new PluginArchiveError('entry-too-large', `Archive entry "${file.name}" exceeds the 2 MB limit`);
				return;
			}
			declaredTotal += file.originalSize;
			if (declaredTotal > MAX_DECOMPRESSED_BYTES) {
				streamError = new PluginArchiveError('decompressed-too-large', 'Decompressed archive exceeds the 20 MB limit');
				return;
			}
		}
		if (!ALLOWED_ENTRIES.has(file.name)) return;

		const chunks: Uint8Array[] = [];
		let entryBytes = 0;
		file.ondata = (err, chunk, final) => {
			if (streamError) return;
			if (err) {
				streamError = err;
				return;
			}
			entryBytes += chunk.byteLength;
			if (entryBytes > MAX_ENTRY_BYTES) {
				streamError = new PluginArchiveError('entry-too-large', `Archive entry "${file.name}" exceeds the 2 MB limit`);
				file.terminate();
				return;
			}
			actualTotal += chunk.byteLength;
			if (actualTotal > MAX_DECOMPRESSED_BYTES) {
				streamError = new PluginArchiveError('decompressed-too-large', 'Decompressed archive exceeds the 20 MB limit');
				file.terminate();
				return;
			}
			if (chunk.byteLength > 0) chunks.push(chunk);
			if (final) {
				const merged = new Uint8Array(entryBytes);
				let offset = 0;
				for (const part of chunks) {
					merged.set(part, offset);
					offset += part.byteLength;
				}
				entries[file.name] = merged;
			}
		};
		file.start();
	};

	try {
		for (let offset = 0; offset < bytes.byteLength && !streamError; offset += UNZIP_CHUNK_BYTES) {
			const end = Math.min(offset + UNZIP_CHUNK_BYTES, bytes.byteLength);
			unzipper.push(bytes.subarray(offset, end), end === bytes.byteLength);
		}
	} catch (e) {
		if (e instanceof PluginArchiveError) throw e;
		throw new PluginArchiveError('not-zip', 'Could not read .miyaplugin zip archive');
	}
	if (streamError) {
		if (streamError instanceof PluginArchiveError) throw streamError;
		throw new PluginArchiveError('not-zip', 'Could not read .miyaplugin zip archive');
	}

	const rawManifest = entries['manifest.json'];
	if (!rawManifest) {
		throw new PluginArchiveError('missing-manifest', 'Archive is missing manifest.json');
	}
	const rawMain = entries['main.js'];
	if (!rawMain) {
		throw new PluginArchiveError('missing-main', 'Archive is missing main.js');
	}

	const decoder = new TextDecoder('utf-8', { fatal: true });
	let decodedManifest: unknown;
	try {
		decodedManifest = JSON.parse(decoder.decode(rawManifest));
	} catch {
		throw new PluginArchiveError('bad-manifest-json', 'manifest.json is not valid JSON');
	}

	let manifest: PluginManifest;
	try {
		manifest = parseManifest(decodedManifest);
	} catch (e) {
		const message = e instanceof ManifestValidationError ? e.message : String(e);
		throw new PluginArchiveError('invalid-manifest', message);
	}

	let code: string;
	try {
		code = decoder.decode(rawMain);
	} catch {
		throw new PluginArchiveError('syntax-error', 'main.js is not valid UTF-8 text');
	}

	try {
		// Compile without calling: catches static import/export and syntax errors without running plugin code.
		new AsyncFunction('miyapad', code);
	} catch (e) {
		if (e instanceof SyntaxError && /\b(import|export|module)\b/i.test(e.message)) {
			throw new PluginArchiveError('unbundled-esm', 'Static import/export is not supported; bundle the plugin into main.js');
		}
		throw new PluginArchiveError('syntax-error', e instanceof Error ? e.message : String(e));
	}

	let changelog: string | undefined;
	const rawChangelog = entries['CHANGELOG.md'];
	if (rawChangelog) {
		try {
			changelog = decoder.decode(rawChangelog);
		} catch {
			// Optional file: unparsable bytes must not reject the archive.
			changelog = undefined;
		}
	}

	return {
		manifest,
		code,
		...(changelog !== undefined ? { changelog } : {}),
	};
}
