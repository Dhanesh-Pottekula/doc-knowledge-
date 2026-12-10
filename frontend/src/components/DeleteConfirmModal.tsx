'use client';

import { Trash2, X } from 'lucide-react';

interface DeleteConfirmModalProps {
  title: string;
  deleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function DeleteConfirmModal({
  title,
  deleting,
  onConfirm,
  onCancel,
}: DeleteConfirmModalProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl border border-slate-200">
        <div className="flex items-start justify-between mb-3">
          <div className="flex items-center gap-2">
            <Trash2 className="h-5 w-5 text-red-600" />
            <h3 className="text-base font-semibold text-slate-900">
              Permanently Delete Document?
            </h3>
          </div>
          <button
            onClick={onCancel}
            disabled={deleting}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-sm text-slate-600 mb-5">
          Deleting <span className="font-medium text-slate-900">{title}</span>{' '}
          permanently removes the file, all versions, vectors, and search index.
          Past chat citations will show{' '}
          <span className="font-mono text-xs bg-slate-100 px-1 py-0.5 rounded">
            [Source permanently deleted]
          </span>
          . This action cannot be undone.
        </p>

        <div className="flex justify-end gap-2.5">
          <button
            onClick={onCancel}
            disabled={deleting}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={deleting}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {deleting ? 'Deleting...' : 'Delete Permanently'}
          </button>
        </div>
      </div>
    </div>
  );
}
