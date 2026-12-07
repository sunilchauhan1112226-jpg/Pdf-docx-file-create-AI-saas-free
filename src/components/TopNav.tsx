interface TopNavProps {
  onReset: () => void;
  isGenerating: boolean;
}

export function TopNav({ onReset, isGenerating }: TopNavProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-[#F8FAFC]/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1360px] items-center justify-between gap-8 px-6 py-4 lg:px-10">
        <a
          href="#studio"
          className="font-serif text-xl font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 rounded-sm"
        >
          Folio
        </a>

        <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
          <a
            href="#studio"
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 underline-offset-4 hover:underline"
          >
            Studio
          </a>
          <a
            href="#preview"
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 underline-offset-4 hover:underline"
          >
            Preview
          </a>
          <a
            href="#pipeline"
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 underline-offset-4 hover:underline"
          >
            Pipeline
          </a>
          <a
            href="#setup"
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 underline-offset-4 hover:underline"
          >
            Architecture
          </a>
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onReset}
            disabled={isGenerating}
            className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            New Document
          </button>
        </div>
      </div>
    </header>
  );
}
