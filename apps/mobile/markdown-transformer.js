// Metro's transformer for the app: the one Expo gives (`babelTransformerPath`,
// passed by `metro.config.js`), except that a Markdown file the app imports
// is its text, as the web app's `?raw` import gives it. What's new reads
// CHANGELOG.md so (#1275), from the build, with no file to fetch. A web font
// (`.woff2`) the app imports is its bytes in base64, which the reader's page
// holds as a `data:` address (`src/reader-fonts.ts`, #1500).
const { readFileSync } = require('node:fs');

const upstream = require(process.env.WIKISTOW_UPSTREAM_TRANSFORMER);

const asModule = (props, value) =>
  upstream.transform({ ...props, src: `module.exports = ${JSON.stringify(value)};` });

module.exports = {
  ...upstream,
  transform(props) {
    if (props.filename.endsWith('.md')) return asModule(props, props.src);
    // Read again as bytes: Metro gives the file as text.
    if (props.filename.endsWith('.woff2')) {
      return asModule(props, readFileSync(props.filename).toString('base64'));
    }
    return upstream.transform(props);
  },
};
