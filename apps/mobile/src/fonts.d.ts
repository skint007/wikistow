// A web font the app imports is its bytes in base64 (`markdown-transformer.js`).
declare module '*.woff2' {
  const base64: string;
  export default base64;
}
