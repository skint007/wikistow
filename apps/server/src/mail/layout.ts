import { createHash } from 'node:crypto';
import { MARK_PNG_BASE64 } from './mark.ts';

/**
 * One email's words, which `letter` lays out twice: as plain text and as
 * HTML. Every string here is plain text; the HTML escapes all of it.
 */
export type Letter = {
  heading: string;
  /** The message, before the link. */
  message: string[];
  /** The email's one link and its button, if it has one. */
  link?: { url: string; label: string };
  /** After the link: what the link leads to next, or what to do if it wasn't you. */
  aside?: string[];
  /** Why this person got the email, the footer's second sentence. */
  reason: string;
};

const MARK_PNG = Buffer.from(MARK_PNG_BASE64, 'base64');

/**
 * Where the attached mark is referenced from the HTML. Named by its bytes,
 * so a client that caches images by Content-ID shows a changed mark anew.
 */
export const MARK_CID = `mark-${createHash('sha256').update(MARK_PNG).digest('hex').slice(0, 16)}@wikistow`;

/** The mark, attached inline to every email with HTML (nodemailer attachment). */
export const markAttachment = {
  filename: 'wikistow.png',
  content: MARK_PNG,
  contentType: 'image/png',
  contentDisposition: 'inline' as const,
  cid: MARK_CID,
};

/** Text as HTML text or a quoted attribute value. */
export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

/** The footer's first sentence, naming the installation. */
const sentBy = (origin: string) => `Sent by the WikiStow at ${origin}.`;

/** Both parts of an email: the same words, as plain text and as HTML. */
export function letter(
  subject: string,
  origin: string,
  words: Letter,
): { text: string; html: string } {
  const { message, link, aside = [], reason } = words;
  if (link && !/^https?:\/\//i.test(link.url)) throw new Error('Email links must be http(s)');
  const text =
    [...message, ...(link ? [link.url] : []), ...aside, `${sentBy(origin)} ${reason}`].join(
      '\n\n',
    ) + '\n';
  return { text, html: html(subject, origin, words) };
}

// Colours from the app's palette (issue #949): light as the app's light
// theme, dark as warm charcoal. Inline styles carry light; the
// prefers-color-scheme rule swaps in dark where a client keeps <style>.
const LIGHT = {
  background: '#f4f1ec',
  card: '#ffffff',
  text: '#2d2a26',
  muted: '#71695f',
  border: '#ece6dc',
  button: '#c8461a',
  buttonText: '#ffffff',
  box: '#f4f1ec',
};
const DARK = {
  background: '#131110',
  card: '#1d1a18',
  text: '#eee7df',
  muted: '#a39990',
  border: '#2c2825',
  button: '#ff7a50',
  buttonText: '#1c0d06',
  box: '#272320',
};

// The app's --font-sans and --font-mono, less the fonts it ships itself.
const SANS =
  "ui-rounded,'SF Pro Rounded','Nunito','Varela Round','Segoe UI',system-ui,-apple-system,Roboto,'Helvetica Neue',Arial,sans-serif";
const MONO =
  "ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,'Liberation Mono','Courier New',monospace";

const DARK_RULES = `
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  .ws-page { background-color: ${DARK.background} !important; }
  .ws-card { background-color: ${DARK.card} !important; border-color: ${DARK.border} !important; }
  .ws-text { color: ${DARK.text} !important; }
  .ws-muted { color: ${DARK.muted} !important; }
  .ws-button { background-color: ${DARK.button} !important; }
  .ws-button-text { color: ${DARK.buttonText} !important; }
  .ws-box { background-color: ${DARK.box} !important; }
}`;

function html(subject: string, origin: string, words: Letter) {
  const { heading, message, link, aside = [], reason } = words;
  // Long words (an address, a pasted name) wrap rather than widen the column;
  // word-wrap, its old name, first, for clients without `anywhere`.
  const font = `font-family:${SANS};word-wrap:break-word;overflow-wrap:anywhere;`;
  const para = (value: string, style: string, cls: string) =>
    `<p class="${cls}" style="${font}${style}">${escapeHtml(value)}</p>`;
  const body = [
    `<h1 class="ws-text" style="${font}margin:0;font-size:22px;line-height:1.3;font-weight:700;color:${LIGHT.text};">${escapeHtml(heading)}</h1>`,
    ...message.map((p) =>
      para(p, `margin:16px 0 0;font-size:16px;line-height:1.55;color:${LIGHT.text};`, 'ws-text'),
    ),
  ];
  if (link) {
    const href = escapeHtml(link.url);
    body.push(
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0;border-collapse:separate;"><tr>` +
        `<td class="ws-button" bgcolor="${LIGHT.button}" style="background-color:${LIGHT.button};border-radius:12px;">` +
        `<a class="ws-button-text" href="${href}" target="_blank" style="${font}display:inline-block;padding:12px 22px;font-size:16px;line-height:1.25;font-weight:700;color:${LIGHT.buttonText};text-decoration:none;border-radius:12px;">${escapeHtml(link.label)}</a>` +
        `</td></tr></table>`,
      para(
        "If the button doesn't work, paste this link into your browser:",
        `margin:24px 0 0;font-size:13px;line-height:1.5;color:${LIGHT.muted};`,
        'ws-muted',
      ),
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 0;"><tr>` +
        `<td class="ws-box" bgcolor="${LIGHT.box}" style="background-color:${LIGHT.box};border-radius:8px;padding:10px 12px;font-family:${MONO};font-size:13px;line-height:1.5;word-break:break-all;">` +
        `<a class="ws-text" href="${href}" target="_blank" style="font-family:${MONO};color:${LIGHT.text};text-decoration:none;word-break:break-all;">${href}</a>` +
        `</td></tr></table>`,
    );
  }
  aside.forEach((p, i) =>
    body.push(
      para(
        p,
        `margin:${i === 0 ? 24 : 12}px 0 0;font-size:14px;line-height:1.5;color:${LIGHT.muted};`,
        'ws-muted',
      ),
    ),
  );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(subject)}</title>
<style>${DARK_RULES}
</style>
</head>
<body class="ws-page" style="margin:0;padding:0;background-color:${LIGHT.background};">
<table role="presentation" class="ws-page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${LIGHT.background}" style="background-color:${LIGHT.background};">
<tr><td align="center" style="padding:32px 16px;">
<!--[if mso]><table role="presentation" width="560" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td style="padding:0 4px 16px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="vertical-align:middle;"><img src="cid:${MARK_CID}" width="28" height="28" alt="" style="display:block;width:28px;height:28px;border:0;"></td>
<td class="ws-text" style="${font}vertical-align:middle;padding-left:10px;font-size:18px;line-height:1;font-weight:700;color:${LIGHT.text};">WikiStow</td>
</tr></table>
</td></tr>
<tr><td class="ws-card" bgcolor="${LIGHT.card}" style="background-color:${LIGHT.card};border:1px solid ${LIGHT.border};border-radius:18px;padding:28px 24px;">
${body.join('\n')}
</td></tr>
<tr><td class="ws-muted" style="${font}padding:16px 4px 0;font-size:12.5px;line-height:1.5;color:${LIGHT.muted};">Sent by the WikiStow at <strong>${escapeHtml(origin)}</strong>. ${escapeHtml(reason)}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>
`;
}
