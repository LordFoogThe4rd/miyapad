export function isAbortError(e: unknown): e is Error {
  if (e instanceof Error) return e.name === 'AbortError';
  // Cross-realm DOMExceptions (such as AbortController errors from another VM
  // context or iframe) fail `instanceof Error`.
  return Object.prototype.toString.call(e) === '[object DOMException]'
    && typeof e === 'object' && e !== null && 'name' in e && e.name === 'AbortError';
}
