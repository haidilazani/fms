import type { Metadata } from 'next';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: 'FMS — AI-Enabled Financial Management',
  description: 'Auditable double-entry accounting with explainable, human-supervised AI for SMEs',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans text-[14px]">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
