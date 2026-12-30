// Writes the SVG files from the one set of strokes the app also uses.
import { writeFileSync } from 'node:fs';
import { STROKES, DOT, BOX } from '../web/src/logo.ts';
const mark = (ink) => `<path d="${STROKES}" fill="none" stroke="${ink}" stroke-width="12.6" stroke-linecap="round" stroke-linejoin="round"/>` +
  `<circle cx="${DOT.cx}" cy="${DOT.cy}" r="${DOT.r}" fill="#C8F135" stroke="${ink}" stroke-width="${DOT.ring}"/>`;
const svg = (box, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${body}</svg>\n`;
writeFileSync('brand/wordmark-on-bone.svg', svg(BOX, mark('#0D1B16')));
writeFileSync('brand/wordmark-on-substrate.svg', svg(BOX, mark('#EEEAE0')));
writeFileSync('web/public/icon.svg', svg('0 0 64 64', '<rect width="64" height="64" rx="14" fill="#0D1B16"/>' +
  '<path d="M27 29V44L34 51H40" fill="none" stroke="#EEEAE0" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="27" cy="16" r="6" fill="#C8F135"/>'));
