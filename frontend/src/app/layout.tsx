import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'ViralLens DocChat — Grounded Document Workspace',
  description: 'Multi-tenant, table-aware, citation-verified RAG workspace',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="antialiased min-h-screen bg-slate-50 text-slate-900">
        {children}
      </body>
    </html>
  );
}
