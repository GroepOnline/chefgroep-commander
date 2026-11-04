import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'ChefGroep Commander',
  description: 'Private ChatGPT Sites ingress for the ChefGroep Commander MCP gateway.',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
