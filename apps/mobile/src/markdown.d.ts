// A Markdown file the app imports is its text (`markdown-transformer.js`).
declare module '*.md' {
  const text: string;
  export default text;
}
