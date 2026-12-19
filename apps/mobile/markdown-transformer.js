// Metro's transformer for the app: the one Expo gives (`babelTransformerPath`,
// passed by `metro.config.js`), except that a Markdown file the app imports
// is its text, as the web app's `?raw` import gives it. What's new reads
// CHANGELOG.md so (#1275), from the build, with no file to fetch.
const upstream = require(process.env.WIKISTOW_UPSTREAM_TRANSFORMER);

module.exports = {
  ...upstream,
  transform(props) {
    if (!props.filename.endsWith('.md')) return upstream.transform(props);
    return upstream.transform({ ...props, src: `module.exports = ${JSON.stringify(props.src)};` });
  },
};
