import type { SubtitleCue } from '../types/player';

const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024; // 5 MB safety limit

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function parseTimestamp(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if ([h, m, s].some((n) => Number.isNaN(n))) return null;
    return h * 3600 + m * 60 + s;
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if ([m, s].some((n) => Number.isNaN(n))) return null;
    return m * 60 + s;
  }
  return null;
}

/**
 * Strips scripts, HTML tags, unsafe override directives, and event handlers.
 * Subtitles are always rendered as plain text lines (never raw HTML).
 */
export function sanitizeSubtitleText(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/\{[^}]*\}/g, '') // Strip ASS/SSA override blocks
    .replace(/<[^>]+>/g, '') // Strip HTML/formatting tags safely
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export function parseSubtitleContent(content: string, filename = ''): SubtitleCue[] {
  if (content.length > MAX_SUBTITLE_BYTES) {
    throw new Error('Subtitle file exceeds the 5 MB safety limit.');
  }

  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const ext = filename.toLowerCase().split('.').pop() ?? '';

  if (ext === 'ass' || ext === 'ssa' || /^\[Script Info\]/im.test(normalized)) {
    return parseAss(normalized);
  }

  return parseSrtOrVtt(normalized);
}

function parseSrtOrVtt(text: string): SubtitleCue[] {
  const blocks = text.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    if (lines[0].toUpperCase().startsWith('WEBVTT') || lines[0].startsWith('NOTE')) continue;

    let timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;

    const timeParts = lines[timeLineIdx].split('-->');
    if (timeParts.length < 2) continue;

    const start = parseTimestamp(timeParts[0]);
    const endRaw = timeParts[1].trim().split(/\s+/)[0];
    const end = parseTimestamp(endRaw);
    if (start === null || end === null || end <= start) continue;

    const body = sanitizeSubtitleText(lines.slice(timeLineIdx + 1).join('\n'));
    if (!body) continue;

    cues.push({
      id: `cue-${cues.length}-${start.toFixed(2)}`,
      start,
      end,
      text: body,
    });
  }

  return cues.sort((a, b) => a.start - b.start);
}

function parseAss(text: string): SubtitleCue[] {
  const lines = text.split('\n');
  const cues: SubtitleCue[] = [];
  let inEvents = false;
  let formatCols: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[Events\]/i.test(trimmed)) {
      inEvents = true;
      continue;
    }
    if (inEvents && trimmed.startsWith('[')) {
      break;
    }
    if (!inEvents) continue;

    if (trimmed.startsWith('Format:')) {
      formatCols = trimmed
        .slice(7)
        .split(',')
        .map((c) => c.trim().toLowerCase());
      continue;
    }
    if (!trimmed.startsWith('Dialogue:')) continue;

    const payload = trimmed.slice(9).trim();
    const colCount = Math.max(formatCols.length, 10);
    const parts: string[] = [];
    let rest = payload;
    for (let i = 0; i < colCount - 1; i++) {
      const comma = rest.indexOf(',');
      if (comma === -1) break;
      parts.push(rest.slice(0, comma).trim());
      rest = rest.slice(comma + 1);
    }
    parts.push(rest);

    const startIdx = formatCols.indexOf('start');
    const endIdx = formatCols.indexOf('end');
    const textIdx = formatCols.indexOf('text');

    const start = parseTimestamp(parts[startIdx >= 0 ? startIdx : 1] ?? '');
    const end = parseTimestamp(parts[endIdx >= 0 ? endIdx : 2] ?? '');
    const rawText = parts[textIdx >= 0 ? textIdx : parts.length - 1] ?? '';

    if (start === null || end === null || end <= start) continue;
    const cleaned = sanitizeSubtitleText(rawText);
    if (!cleaned) continue;

    cues.push({
      id: `ass-${cues.length}-${start.toFixed(2)}`,
      start,
      end,
      text: cleaned,
    });
  }

  return cues.sort((a, b) => a.start - b.start);
}

export function findActiveCue(cues: SubtitleCue[], currentTime: number, offsetMs: number): SubtitleCue | null {
  const adjusted = currentTime - offsetMs / 1000;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (adjusted >= c.start && adjusted <= c.end) {
      return c;
    }
  }
  return null;
}

export async function readSubtitleFile(file: File): Promise<{ cues: SubtitleCue[]; label: string }> {
  if (file.size > MAX_SUBTITLE_BYTES) {
    throw new Error('Subtitle file exceeds the 5 MB safety limit.');
  }
  const text = await file.text();
  const cues = parseSubtitleContent(text, file.name);
  if (cues.length === 0) {
    throw new Error('No valid subtitle lines found. Supported formats: SRT, VTT, ASS, SSA.');
  }
  return { cues, label: file.name };
}

function toSrtTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

export function exportSrtWithOffset(cues: SubtitleCue[], offsetMs: number, filename: string) {
  const shift = offsetMs / 1000;
  const content = cues
    .map((cue, idx) => {
      const start = toSrtTimestamp(cue.start + shift);
      const end = toSrtTimestamp(cue.end + shift);
      return `${idx + 1}\n${start} --> ${end}\n${cue.text}`;
    })
    .join('\n\n');

  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const cleanName = filename.replace(/\.[^.]+$/, '') || 'subtitles';
  link.download = `${cleanName}_synced.srt`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

