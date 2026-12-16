import { Navbar } from '@/components/layout/Navbar';

/**
 * Standard responsive application layout wrapping header and content container.
 */
export function MainLayout({ children }) {
  return (
    <div className="app-shell">
      <Navbar />
      <main className="app-main py-4 py-md-5">
        <div className="container">{children}</div>
      </main>
    </div>
  );
}
