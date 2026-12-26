import type { Metadata } from 'next';
import './globals.css';

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export const metadata: Metadata = {
  title: 'Amtrak Daylight Map · Electric Relaxation',
  icons: {
    icon: [
      { url: `${basePath}/favicon.png`, type: 'image/png', sizes: '32x32' },
      { url: `${basePath}/favicon.svg`, type: 'image/svg+xml', sizes: 'any' },
    ],
  },
  description:
    'Explore daylight, twilight, and night along real Amtrak routes. Compare dates, directions, and scheduled trains.',
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
