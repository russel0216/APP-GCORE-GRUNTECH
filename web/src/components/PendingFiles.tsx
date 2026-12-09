/*
  The files a form will file on its record when it saves (2026-12-09): the
  picker, each file with its size, a file over the limit marked before it is
  sent, and — while saving — each file's progress, then filed or why not.
  The sending is `uploadFiles()` in lib/uploads.ts.
*/
import { useEffect, useState } from 'react';
import { readableMb, tooLarge, uploadLimitMb, type FileState } from '../lib/uploads';

export function PendingFiles({
  entityType,
  files,
  onChange,
  states,
  accept = 'image/*,application/pdf',
  label = 'Attach files',
}: {
  entityType: string;
  files: File[];
  onChange: (files: File[]) => void;
  /** Each file's state while the form saves, by its index in `files`. */
  states?: Record<number, FileState>;
  accept?: string;
  label?: string;
}) {
  const [limit, setLimit] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void uploadLimitMb(entityType).then((mb) => live && setLimit(mb));
    return () => {
      live = false;
    };
  }, [entityType]);

  const sending = !!states && Object.values(states).some((s) => s.state === 'sending');

  return (
    <>
      <input
        type="file"
        multiple
        accept={accept}
        aria-label={label}
        disabled={sending}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          onChange([...files, ...picked]);
          e.target.value = '';
        }}
      />
      {limit !== null && <p className="faint">Each file up to {limit} MB. A larger PDF can be saved again at a lower quality, or split.</p>}
      {files.length > 0 && (
        <ul className="fin-files">
          {files.map((f, i) => {
            const st = states?.[i];
            const big = limit !== null ? tooLarge(f, limit) : null;
            return (
              <li key={`${f.name}-${i}`}>
                <span>
                  {f.name} <span className="faint">· {readableMb(f.size)}</span>
                  {st?.state === 'sending' && <span className="faint"> · sending {st.pct}%</span>}
                  {st?.state === 'filed' && <span className="badge ok"> filed</span>}
                  {st?.state === 'failed' ? (
                    <span className="fin-file-bad"> — not filed: {st.reason}</span>
                  ) : (
                    !st && big && <span className="fin-file-bad"> — {big}</span>
                  )}
                </span>
                {!sending && st?.state !== 'filed' && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(files.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
