#!/usr/bin/env node
// Turns the frames captured by `npm run demo:capture` (docs/images/frames) into
// the README screenshots and the animated tour. Requires ImageMagick (`magick`).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const images = path.resolve(__dirname, '..', 'docs', 'images');
const frames = path.join(images, 'frames');
// The capture runs a 1600x1000 Xvfb screen; the VS Code window sits at this rectangle.
const WINDOW = '1440x900+80+50';

const stills = {
  '01-highlighting': 'highlighting.png',
  '02-diagnostics': 'diagnostics.png',
  '03-hover': 'hover.png',
  '04-completion-2': 'completion.png',
  '05-rewrite-flags': 'rewrite-flags.png',
  '06-format-1': 'formatting.png',
  '07-peek-include': 'include.png',
  '08-certificate-hover': 'certificate-hover.png',
  '09-certview-lens': 'certview-lens.png',
  '10-certview-open': 'certview.png',
};

const tour = [
  ['02-diagnostics', 250],
  ['03-hover', 220],
  ['04-completion-0', 60],
  ['04-completion-1', 90],
  ['04-completion-2', 110],
  ['04-completion-3', 160],
  ['05-rewrite-flags', 200],
  ['06-format-0', 140],
  ['06-format-1', 180],
  ['07-peek-include', 200],
  ['08-certificate-hover', 220],
  ['10-certview-open', 250],
];

const frame = (name) => {
  const file = path.join(frames, `${name}.png`);
  if (!fs.existsSync(file)) throw new Error(`Missing frame ${file}. Run npm run demo:capture first.`);
  return file;
};

for (const [name, output] of Object.entries(stills)) {
  execFileSync('magick', [frame(name), '-crop', WINDOW, '+repage', '-resize', '1200x', '-strip', path.join(images, output)]);
}

execFileSync('magick', buildGifArgs());

function buildGifArgs() {
  const out = [];
  for (const [name, delay] of tour) {
    out.push('-delay', String(delay), '(', frame(name), '-crop', WINDOW, '+repage', '-resize', '960x', ')');
  }
  return [...out, '-loop', '0', '-colors', '128', '-layers', 'Optimize', path.join(images, 'demo.gif')];
}

console.log(`Wrote ${Object.keys(stills).length} screenshots and demo.gif to ${path.relative(process.cwd(), images)}.`);
