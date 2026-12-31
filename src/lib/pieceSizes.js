// The size of each kind of piece on a grid, before anyone gives it another:
// [width, height] in pixels. Apart from the catalog (custom/catalog.js) so
// that what's stored can be read without the icons.
export const PIECE_SIZES = {
  files: [280, 440],
  sideToggle: [32, 32],
  nav: [72, 32],
  search: [240, 32],
  outline: [240, 320],
  mentions: [280, 320],
  vault: [200, 32],
  saved: [88, 32],
  sync: [32, 32],
  notes: [280, 280],
  note: [360, 320],
  capture: [320, 150],
  tasks: [320, 320],
  calendar: [252, 280],
  clock: [220, 96],
  words: [160, 32],
  goal: [200, 104],
  timer: [220, 160],
  chart: [340, 240],
  value: [160, 96],
  graph: [420, 320],
  web: [420, 320],
  text: [200, 32],
  button: [140, 32],
  input: [240, 32],
  image: [200, 160],
  stack: [240, 120],
  box: [240, 160],
  divider: [200, 32],
  spacer: [40, 32],
  code: [280, 200]
};
export const FALLBACK_SIZE = [160, 32];
