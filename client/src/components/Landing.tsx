import { useEffect, useRef, useState } from 'react';
import { Download, Film, Music, ShieldCheck, Zap } from 'lucide-react';
import { extractInstagramId } from '../lib/instagram';
import { buttonStyles } from '../lib/styles';

const FEATURES = [
  { icon: Film, title: 'Original quality', text: 'Save reels as MP4 in the best resolution Instagram offers.' },
  { icon: Music, title: 'Audio only', text: 'Turn any reel into an MP3, perfect for songs and voice-overs.' },
  { icon: Zap, title: 'Fast & simple', text: 'Paste the link and the download starts in a couple of clicks.' },
  { icon: ShieldCheck, title: 'No login needed', text: 'Works with public posts. Nothing to install, no account to create.' },
];

const looksLikeYoutube = (raw: string) => /(^|\/\/|\.)(youtube\.com|youtu\.be)\b/i.test(raw);

export function Landing({ onOpen }: { onOpen: (code: string) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  const submit = (raw = value) => {
    if (!raw.trim()) return setError('Paste an Instagram reel link to get started.');
    const code = extractInstagramId(raw);
    if (!code) {
      return setError(
        looksLikeYoutube(raw)
          ? 'VidMind downloads Instagram reels and video posts only. Paste an instagram.com link.'
          : "That doesn't look like an Instagram reel or video link. Try something like https://www.instagram.com/reel/ABC123/"
      );
    }
    setError(null);
    onOpen(code);
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col items-center px-4 pb-16 pt-10 md:pt-20 animate-fade-in">
      <span className="rounded-full border border-indigo-900/60 bg-indigo-950/40 px-3.5 py-1 text-xs font-semibold uppercase tracking-wider text-indigo-300">
        Free · No sign-up
      </span>
      <h1 className="mt-6 max-w-3xl text-center text-4xl font-extrabold leading-[1.1] tracking-tight text-white md:text-6xl">
        Download{' '}
        <span className="bg-gradient-to-r from-rose-400 via-fuchsia-400 to-indigo-400 bg-clip-text text-transparent">any Instagram reel</span>
      </h1>
      <p className="mt-5 max-w-xl text-center text-base leading-relaxed text-slate-400 md:text-lg">
        Paste a reel or video post link and save it as an MP4 in the best available quality, or grab just the audio as an MP3.
      </p>

      <form
        className="relative mt-10 w-full max-w-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="absolute -inset-0.5 rounded-2xl bg-gradient-to-r from-rose-600 to-indigo-600 opacity-40 blur transition focus-within:opacity-70" />
        <div className="relative flex flex-col gap-2 rounded-2xl border border-slate-800 bg-slate-900 p-2 sm:flex-row sm:items-center">
          <label htmlFor="url" className="sr-only">Instagram link</label>
          <input
            ref={inputRef}
            id="url"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            onPaste={(e) => {
              const text = e.clipboardData.getData('text');
              if (extractInstagramId(text)) {
                e.preventDefault();
                setValue(text);
                submit(text);
              }
            }}
            placeholder="Paste an Instagram reel link…"
            className="min-w-0 flex-1 bg-transparent px-3 py-3 text-base text-white placeholder-slate-500 outline-none"
          />
          <button type="submit" className={`${buttonStyles.primary} bg-gradient-to-r from-rose-600 to-indigo-600 hover:from-rose-500 hover:to-indigo-500`}>
            <Download className="h-4 w-4" />
            Download
          </button>
        </div>
      </form>
      <p className={`mt-3 min-h-5 text-center text-sm ${error ? 'text-rose-400' : 'text-slate-500'}`} role={error ? 'alert' : undefined}>
        {error || 'Works with public reels and video posts · instagram.com/reel/… or /p/…'}
      </p>

      <div className="mt-14 grid w-full grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {FEATURES.map(({ icon: Icon, title, text }) => (
          <div key={title} className="rounded-2xl border border-slate-800/80 bg-slate-900/40 p-5">
            <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300">
              <Icon className="h-4.5 w-4.5" />
            </div>
            <h3 className="text-sm font-semibold text-white">{title}</h3>
            <p className="mt-1 text-sm leading-relaxed text-slate-400">{text}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
