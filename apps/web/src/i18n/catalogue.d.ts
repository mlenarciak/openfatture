declare module '*.json?of-entry' {
  const part: Partial<typeof import('./it.json')>;
  export default part;
}

declare module '*.json?of-workspace' {
  const part: Partial<typeof import('./it.json')>;
  export default part;
}
