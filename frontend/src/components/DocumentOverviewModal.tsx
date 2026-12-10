'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, FileText, History, ShieldAlert, X } from 'lucide-react';
import { api } from '@/lib/api';
import type {
  DocumentVersionDTO,
  DocumentWithActiveVersionDTO,
} from '@/lib/types';

interface DocumentOverviewModalProps {
  doc: DocumentWithActiveVersionDTO;
  onClose: () => void;
}

export function DocumentOverviewModal({
  doc,
  onClose,
}: DocumentOverviewModalProps) {
  const ver = doc.active_version ?? doc.indexing_version;
  const overview = ver?.overview;
  const [versions, setVersions] = useState<DocumentVersionDTO[]>([]);

  useEffect(() => {
    let mounted = true;
    api
      .getDocumentVersions(doc.id)
      .then((res) => {
        if (mounted) setVersions(res.versions);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [doc.id]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl border border-slate-200 max-h-[85vh] overflow-y-auto space-y-4">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <FileText className="h-5 w-5 text-indigo-600" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                What&apos;s Inside: {doc.title}
              </h3>
              {ver && (
                <p className="text-xs text-slate-500">
                  Version {ver.version_number} · {ver.page_count} page(s) ·{' '}
                  {ver.table_count} table(s)
                </p>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {ver && ver.unreadable_pages.length > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
            <div>
              <span className="font-semibold">Scanned / unreadable pages:</span>{' '}
              Pages {ver.unreadable_pages.join(', ')} had little or no embedded
              text (OCR is not enabled in v1).
            </div>
          </div>
        )}

        {overview && overview.injection_warnings.length > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
            <div>
              <div className="font-semibold mb-1">
                Prompt-Injection Guard Alerts (Spotlighting Active)
              </div>
              <ul className="list-disc pl-4 space-y-0.5">
                {overview.injection_warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {overview && overview.topics.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Detected Topics
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {overview.topics.map((topic, idx) => (
                <span
                  key={idx}
                  className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700"
                >
                  {topic}
                </span>
              ))}
            </div>
          </div>
        )}

        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
            Summary
          </h4>
          {overview && overview.summary_bullets.length > 0 ? (
            <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-700">
              {overview.summary_bullets.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">
              No summary available yet for this version.
            </p>
          )}
        </div>

        {versions.length > 0 && (
          <div className="border-t border-slate-200 pt-3">
            <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
              <History className="h-3.5 w-3.5" />
              Version History ({versions.length})
            </h4>
            <div className="space-y-1.5">
              {versions.map((v) => (
                <div
                  key={v.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-semibold text-slate-800">
                      v{v.version_number}
                    </span>
                    <span className="text-slate-500 truncate">
                      {v.original_filename}
                    </span>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      v.is_active
                        ? 'bg-emerald-100 text-emerald-800'
                        : v.status === 'superseded'
                        ? 'bg-slate-200 text-slate-600'
                        : v.status === 'failed'
                        ? 'bg-red-100 text-red-700'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {v.is_active ? 'Active' : v.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
