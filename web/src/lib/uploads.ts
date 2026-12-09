/*
  Filing a form's files on the record it saved — one file at a time
  (2026-12-09, help tickets GT-HT-2026-0055 and 0058).

  Every file went up in one request before. A slow connection with a large
  PDF ran past the tunnel's time limit, so the screen said "the attachments
  could not be filed" while the server had in fact kept them — and when one
  file really was refused, nobody learned which one or why. Now each file is
  sent on its own with its progress; a file the server refuses carries the
  server's own words; and when the connection drops the record's file list is
  read again, so a file the server kept anyway is reported as filed.
*/
import { api, getToken } from './api';

export type FileState =
  | { state: 'waiting' }
  | { state: 'sending'; pct: number }
  | { state: 'filed' }
  | { state: 'failed'; reason: string };

export interface UploadOutcome {
  filed: File[];
  failed: { file: File; reason: string }[];
}

const limitCache = new Map<string, Promise<number>>();

/** The most one file may be, in MB, for a record type (a CAD record takes more). */
export function uploadLimitMb(entityType: string): Promise<number> {
  let hit = limitCache.get(entityType);
  if (!hit) {
    hit = api
      .get<{ maxMb: number }>(`/attachments/limits?entityType=${encodeURIComponent(entityType)}`)
      .then((r) => r.maxMb)
      .catch(() => 25);
    limitCache.set(entityType, hit);
  }
  return hit;
}

export function readableMb(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

/** Why a file will not be sent, before it is sent; null when it may go. */
export function tooLarge(file: File, limitMb: number): string | null {
  return file.size > limitMb * 1024 * 1024
    ? `over the ${limitMb} MB limit. Save it again at a lower quality, or split it`
    : null;
}

function sendOne(
  entityType: string,
  entityId: string,
  file: File,
  onPct: (pct: number) => void,
): Promise<{ ok: true } | { ok: false; reason: string; network: boolean }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/attachments/${entityType}/${entityId}`);
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onPct(Math.min(99, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve({ ok: true });
      let reason = '';
      try {
        const data = JSON.parse(xhr.responseText);
        if (typeof data?.error === 'string') reason = data.error;
      } catch {
        /* not JSON: a gateway's page, not the server's words */
      }
      // A gateway timeout (Cloudflare's 524, a 502/504) is the connection,
      // not a refusal — the server may still have kept the file.
      const network = !reason && (xhr.status >= 500 || xhr.status === 0);
      resolve({ ok: false, reason: reason || `the server answered ${xhr.status}`, network });
    };
    xhr.onerror = () => resolve({ ok: false, reason: 'the connection dropped', network: true });
    xhr.ontimeout = () => resolve({ ok: false, reason: 'the connection timed out', network: true });
    const form = new FormData();
    form.append('files', file);
    xhr.send(form);
  });
}

/** After a dropped connection: did the server keep the file anyway? */
async function landed(entityType: string, entityId: string, file: File, since: number): Promise<boolean> {
  try {
    const rows = await api.get<{ fileName: string; size: number; uploadedAt: string }[]>(
      `/attachments/${entityType}/${entityId}`,
    );
    return rows.some(
      (r) => r.fileName === file.name && r.size === file.size && new Date(r.uploadedAt).getTime() >= since - 60_000,
    );
  } catch {
    return false;
  }
}

/**
 * Sends each file on its own. `onState` hears every file's state as it moves
 * (by its index in `files`), for the form to show.
 */
export async function uploadFiles(
  entityType: string,
  entityId: string,
  files: File[],
  onState?: (index: number, state: FileState) => void,
): Promise<UploadOutcome> {
  const outcome: UploadOutcome = { filed: [], failed: [] };
  const limit = await uploadLimitMb(entityType);
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const over = tooLarge(file, limit);
    const big = over && `${readableMb(file.size)}, ${over}`;
    if (big) {
      outcome.failed.push({ file, reason: big });
      onState?.(i, { state: 'failed', reason: big });
      continue;
    }
    onState?.(i, { state: 'sending', pct: 0 });
    const since = Date.now();
    const sent = await sendOne(entityType, entityId, file, (pct) => onState?.(i, { state: 'sending', pct }));
    if (sent.ok || (sent.network && (await landed(entityType, entityId, file, since)))) {
      outcome.filed.push(file);
      onState?.(i, { state: 'filed' });
    } else {
      const reason = sent.network ? `${sent.reason} before it was filed — try again on a steadier connection` : sent.reason;
      outcome.failed.push({ file, reason });
      onState?.(i, { state: 'failed', reason });
    }
  }
  return outcome;
}

/** "1 of 3 files was not filed — a.pdf: reason." for a toast; null when all were filed. */
export function failedSummary(outcome: UploadOutcome): string | null {
  if (!outcome.failed.length) return null;
  const total = outcome.filed.length + outcome.failed.length;
  const head =
    outcome.failed.length === 1
      ? `${total === 1 ? 'The file was' : `1 of ${total} files was`} not filed`
      : `${outcome.failed.length} of ${total} files were not filed`;
  return `${head} — ${outcome.failed.map((f) => (f.reason.startsWith(f.file.name) ? f.reason : `${f.file.name}: ${f.reason}`)).join('; ')}`;
}

