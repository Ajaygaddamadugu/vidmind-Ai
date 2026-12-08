import { useCallback, useEffect, useState } from 'react';
import { Instagram } from './components/BrandIcons';
import { LogoMark } from './components/Logo';
import { Landing } from './components/Landing';
import { InstagramWorkspace } from './components/InstagramWorkspace';
import { Toaster } from './components/ui';
import { isInstagramId } from './lib/instagram';

/** The open reel lives in the URL (?ig=CODE), so refresh, back/forward and sharing all work. */
function reelFromLocation(): string | null {
  const ig = new URLSearchParams(window.location.search).get('ig') || '';
  return isInstagramId(ig) ? ig : null;
}

export default function App() {
  const [reel, setReel] = useState<string | null>(reelFromLocation);

  useEffect(() => {
    const onPop = () => setReel(reelFromLocation());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const open = useCallback((code: string) => {
    window.history.pushState({}, '', `?ig=${code}`);
    setReel(code);
    window.scrollTo({ top: 0 });
  }, []);

  const goHome = useCallback(() => {
    window.history.pushState({}, '', window.location.pathname);
    setReel(null);
  }, []);

  return (
    <div className="flex min-h-screen flex-col">
      <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="absolute -top-40 left-1/4 h-96 w-96 rounded-full bg-indigo-600/10 blur-3xl" />
        <div className="absolute bottom-0 right-1/4 h-96 w-96 rounded-full bg-fuchsia-600/10 blur-3xl" />
      </div>

      <header className="sticky top-0 z-50 border-b border-slate-900 bg-slate-950/80 backdrop-blur-md">
        {/* Logo left, section badge centred (the empty right column keeps it centred). */}
        <div className="mx-auto grid h-16 max-w-7xl grid-cols-[auto_1fr] items-center gap-3 px-4 md:grid-cols-[1fr_auto_1fr]">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              goHome();
            }}
            className="flex items-center gap-2.5 justify-self-start"
          >
            <LogoMark className="h-8 w-8 rounded-lg shadow-lg shadow-indigo-950/50" />
            <span className="hidden text-lg font-bold tracking-tight text-white sm:inline">VidMind AI</span>
          </a>

          <nav
            aria-label="Sections"
            className="flex items-center gap-1 justify-self-center rounded-full border border-slate-700/80 bg-slate-900/90 p-1 shadow-lg shadow-black/30 ring-1 ring-white/5"
          >
            <button
              type="button"
              aria-current="page"
              onClick={goHome}
              className="flex items-center gap-2 rounded-full bg-gradient-to-r from-amber-500 via-pink-600 to-purple-600 px-4 py-2 text-sm font-bold tracking-wide text-white shadow-lg shadow-pink-900/40 cursor-pointer sm:px-5"
            >
              <Instagram className="h-4.5 w-4.5" />
              Instagram
            </button>
          </nav>

          <div aria-hidden className="hidden md:block" />
        </div>
      </header>

      <main className="flex-1">
        {reel ? <InstagramWorkspace key={reel} code={reel} onBack={goHome} /> : <Landing onOpen={open} />}
      </main>

      <footer className="border-t border-slate-900 py-6 text-center text-xs text-slate-600">
        <p>© {new Date().getFullYear()} VidMind AI · Not affiliated with Instagram or Meta.</p>
      </footer>

      <Toaster />
    </div>
  );
}
