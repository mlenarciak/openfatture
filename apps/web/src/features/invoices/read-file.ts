/** Only read after confirmation. Never put source bytes in a query or mutation cache. */
export function base64File(file: File, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    reader.onloadend = () => {
      signal.removeEventListener('abort', abort);
      if (typeof reader.result === 'string' && !signal.aborted) resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      else reject(reader.error ?? new Error('file_read'));
    };
    reader.readAsDataURL(file);
  });
}
export const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
