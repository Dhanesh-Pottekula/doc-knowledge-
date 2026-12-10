'use client';

import { GitBranch, X } from 'lucide-react';

interface VersionConflictModalProps {
  filename: string;
  existingTitle: string;
  currentActiveVersion: number;
  onChoose: (mode: 'new_version' | 'separate_document') => void;
  onCancel: () => void;
}

export function VersionConflictModal({
  filename,
  existingTitle,
  currentActiveVersion,
  onChoose,
  onCancel,
}: VersionConflictModalProps) {
  const nextVersion = currentActiveVersion + 1;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl border border-slate-200">
        <div className="flex items-start justify-between mb-3">
          <div className="flex items-center gap-2">
            <GitBranch className="h-5 w-5 text-indigo-600" />
            <h3 className="text-base font-semibold text-slate-900">
              Document Already Exists
            </h3>
          </div>
          <button
            onClick={onCancel}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-sm text-slate-600 mb-5">
          <span className="font-medium text-slate-900">{filename}</span> matches
          existing document{' '}
          <span className="font-medium text-slate-900">{existingTitle}</span>{' '}
          (currently at <span className="font-semibold">v{currentActiveVersion}</span>).
        </p>

        <div className="space-y-2.5">
          <button
            onClick={() => onChoose('new_version')}
            className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-left text-sm font-medium text-white hover:bg-indigo-700 transition"
          >
            <div>Upload as Version {nextVersion}</div>
            <div className="text-xs font-normal text-indigo-100">
              Replaces v{currentActiveVersion} in search once ready; zero old-version leaks
            </div>
          </button>

          <button
            onClick={() => onChoose('separate_document')}
            className="w-full rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-left text-sm font-medium text-slate-800 hover:bg-slate-50 transition"
          >
            <div>Keep as Separate Document</div>
            <div className="text-xs font-normal text-slate-500">
              Creates an independent library entry alongside {existingTitle}
            </div>
          </button>
        </div>
      </div>
    </div>
  );
}
