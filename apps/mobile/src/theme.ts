// The app's colours and sizes, from the web app's light theme
// (`packages/ui/src/styles/theme.css`).
export const colors = {
  background: '#f4f1ec',
  card: '#ffffff',
  foreground: '#2d2a26',
  muted: '#71695f',
  border: '#d9d1c4',
  primary: '#c8461a',
  onPrimary: '#ffffff',
  problem: '#c92a2a',
  /** The tree's mark for unpublished changes, 3:1 against white. */
  draftDot: '#d97706',
} as const;

export const space = { small: 8, medium: 16, large: 24, edge: 24 } as const;
