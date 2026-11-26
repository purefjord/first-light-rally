import { COURSE_LENGTH, GALLERY, SECTORS, WET, sample } from './course.js';

export const QUALITY = Object.freeze({ adaptive: 1, high: 1, balanced: .82, performance: .67 });
const preferenceKey = 'first-light-rally:preferences:v1';
const defaultPreferences = { quality: 'high', volume: 1, mute: false, notes: true, motion: 'full', view: 'chase', haptics: true, headphones: false };

export function readPreferences() {
  let stored;
  try { stored = JSON.parse(localStorage.getItem(preferenceKey)); } catch {}
  if (!stored) {
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    return { ...defaultPreferences, motion: reduced ? 'reduced' : 'full' };
  }
  return {
    quality: Object.hasOwn(QUALITY, stored.quality) ? stored.quality : 'high',
    volume: Number.isFinite(stored.volume) ? Math.max(0, Math.min(1, stored.volume)) : 1,
    mute: stored.mute === true,
    notes: stored.notes !== false,
    motion: stored.motion === 'reduced' ? 'reduced' : 'full',
    view: stored.view === 'cockpit' ? 'cockpit' : 'chase',
    haptics: stored.haptics !== false,
    headphones: stored.headphones === true
  };
}

export function writePreferences(preferences) {
  try { localStorage.setItem(preferenceKey, JSON.stringify(preferences)); } catch {}
}

const paceNotes = [
  { at: 116, end: 208, symbol: '↗', title: 'FAST RIGHT', detail: 'Open sweeper' },
  { at: 459, end: 502, symbol: '⌃', title: 'CREST', detail: 'Road drops away' },
  { at: GALLERY.start, end: GALLERY.end - 53, symbol: '▥', title: 'GALLERY', detail: '' },
  { at: WET.start + 25, end: WET.end - 7, symbol: '↱', title: 'TIGHTENS RIGHT', detail: 'Water inside', hazard: true },
  { at: 947, end: 1029, symbol: '↱', title: 'LONG RIGHT', detail: '' },
  { at: 1560, end: 1664, symbol: '↰', title: 'HAIRPIN LEFT', detail: '' },
  { at: 2010, end: 2115, symbol: '↗', title: 'RIGHT INTO MIST', detail: 'Follow reflectors', hazard: true },
  { at: 2225, end: 2350, symbol: '↖', title: 'LONG LEFT', detail: '' },
  { at: 2667, end: 2755, symbol: '↱', title: 'HAIRPIN RIGHT', detail: 'Red snow fence' },
  { at: COURSE_LENGTH, end: COURSE_LENGTH + 2, symbol: '▥', title: 'TIMING BEAM', detail: '' }
];

export const REPLAY_CHAPTERS = [
  { at: 0, label: 'Start' },
  { at: GALLERY.start - 16, label: 'Gallery' },
  { at: 1980, label: 'Mist' },
  { at: 2480, label: 'Fence' }
];

export function nextNote(s, speed) {
  const lookAhead = Math.max(30, Math.min(108, speed * 2.7));
  return paceNotes.find(note => s <= note.end && s + lookAhead >= note.at) ?? null;
}

export function stageProfile(canvas) {
  const ctx = canvas.getContext('2d');
  if (typeof ctx?.beginPath !== 'function') return;
  const { width, height } = canvas;
  const inset = 4;
  const top = sample(0).y;
  const bottom = sample(COURSE_LENGTH).y;
  const x = s => inset + s / COURSE_LENGTH * (width - inset * 2);
  const y = s => inset + (top - sample(s).y) / (top - bottom) * (height - inset * 2);
  ctx.beginPath();
  ctx.moveTo(x(0), y(0));
  for (let s = 20; s <= COURSE_LENGTH; s += 20) ctx.lineTo(x(s), y(s));
  ctx.lineTo(x(COURSE_LENGTH), height);
  ctx.lineTo(x(0), height);
  ctx.closePath();
  const fill = ctx.createLinearGradient(0, 0, 0, height);
  fill.addColorStop(0, '#ff79506b');
  fill.addColorStop(1, '#ff795009');
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x(0), y(0));
  for (let s = 20; s <= COURSE_LENGTH; s += 20) ctx.lineTo(x(s), y(s));
  ctx.strokeStyle = '#ff936c';
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.fillStyle = '#fff3df';
  for (const s of [0, ...SECTORS]) {
    ctx.beginPath();
    ctx.arc(x(s), y(s), 2.8, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function formatDelta(delta) {
  const sign = delta < 0 ? '−' : '+';
  return sign + Math.abs(delta).toFixed(3);
}
