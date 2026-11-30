import '../styles/globals.css';
import type { Metadata } from 'next';
import { ADAPTIVE_FAVICON_BOOT_SCRIPT, BROWSER_FAVICON } from '@/lib/config/favicons';

export const metadata: Metadata = {
  title: 'The Fine Diet Journal — Join the Waitlist',
  description: 'Track Food, Moods & Patterns More Intuitively. Join the early access waitlist and be first to try it.',
  icons: {
    icon: {
      url: BROWSER_FAVICON.adaptiveSvg,
      type: 'image/svg+xml',
      sizes: 'any',
    },
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="antialiased bg-brand-900 text-white">
        <script dangerouslySetInnerHTML={{ __html: ADAPTIVE_FAVICON_BOOT_SCRIPT }} />
        {children}
      </body>
    </html>
  );
}

