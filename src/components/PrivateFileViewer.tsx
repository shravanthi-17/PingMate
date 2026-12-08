import { useEffect, useState } from 'react';
import { AlertCircle, ExternalLink, FileText, Loader2 } from 'lucide-react';
import { fetchPrivateDocumentBlobUrl } from '../lib/apiClient';

interface PrivateFileViewerProps {
  documentId: number;
  title?: string;
  compact?: boolean;
}

export function PrivateFileViewer({ documentId, title, compact = false }: PrivateFileViewerProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mimeHint, setMimeHint] = useState<'pdf' | 'image'>('image');

  useEffect(() => {
    const controller = new AbortController();
    let createdUrl: string | null = null;
    setLoading(true);
    setError(null);

    fetchPrivateDocumentBlobUrl(documentId, controller.signal)
      .then(async (url) => {
        createdUrl = url;
        const res = await fetch(url);
        const blob = await res.blob();
        setMimeHint(blob.type === 'application/pdf' ? 'pdf' : 'image');
        setBlobUrl(url);
        setLoading(false);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to load private document.');
        setLoading(false);
      });

    return () => {
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [documentId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB] p-8 text-sm text-[#484F49]">
        <Loader2 className="h-4 w-4 animate-spin text-[#5D7559]" aria-hidden="true" />
        <span>Loading private document...</span>
      </div>
    );
  }

  if (error || !blobUrl) {
    return (
      <div className="flex items-center gap-2.5 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-4 text-sm text-[#6B1F17]">
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{error ?? 'Document preview unavailable.'}</span>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between text-xs text-[#484F49]">
        <span>Private student upload</span>
        <a
          href={blobUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-medium text-[#181C19] underline decoration-[#879B83] underline-offset-4"
        >
          <span>Open in new tab</span>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </div>

      {mimeHint === 'image' ? (
        <div className="overflow-hidden rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]">
          <img
            src={blobUrl}
            alt={title ?? 'Private uploaded academic document'}
            referrerPolicy="no-referrer"
            className={`${compact ? 'max-h-72' : 'max-h-[500px]'} w-full object-contain`}
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]">
          <object
            data={blobUrl}
            type="application/pdf"
            className={`${compact ? 'h-72' : 'h-[480px]'} w-full`}
            aria-label={title ?? 'Private uploaded PDF'}
          >
            <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
              <FileText className="h-7 w-7 text-[#666D66]" aria-hidden="true" />
              <p className="text-sm text-[#484F49]">
                Inline PDF rendering is unavailable here.
              </p>
              <a
                href={blobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3.5 py-2 text-xs font-medium text-[#181C19]"
              >
                Open PDF
              </a>
            </div>
          </object>
        </div>
      )}
    </div>
  );
}
