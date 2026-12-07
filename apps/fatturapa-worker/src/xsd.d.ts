/** The vendored XSDs the Lambda bundle embeds (esbuild's `binary` loader, `bundle.ts`). */
declare module '*.xsd' {
  const bytes: Uint8Array;
  export default bytes;
}
