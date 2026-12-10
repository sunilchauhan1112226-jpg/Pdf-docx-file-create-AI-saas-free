export function ArchitectureGuide() {
  const stages = [
    {
      step: '01',
      title: 'Domain research & drafting',
      detail:
        'Synthesizes concrete mechanisms, benchmarks, and standards for your subject, then structures calibrated chapters, callout boxes, and comparison tables to fit your exact page target.',
    },
    {
      step: '02',
      title: 'Humanizer v2.1.1 pass',
      detail:
        'Audits and rewrites the draft against 24 documented AI writing tells, removing clichés, em-dash overuse, rule-of-three padding, and mechanical transitions.',
    },
    {
      step: '03',
      title: 'Cover artwork & multi-figures',
      detail:
        'Generates a bespoke cover visual (or optimizes your upload) plus multiple domain-specific flowcharts, architecture diagrams, and data visuals rasterized cleanly to PNG via Sharp.',
    },
    {
      step: '04',
      title: 'Pre-layout compilation',
      detail:
        'Typesets your chosen pre-layout preset into .pdf (PDFKit) or .docx (docx) with matching cover styling, tables, callouts, running headers, and automatic temp-file cleanup.',
    },
  ];

  return (
    <section id="pipeline" className="mt-20 border-t border-slate-200 pt-14">
      <div className="max-w-2xl">
        <h2 className="font-serif text-2xl font-semibold text-slate-900">
          How the pipeline builds each publication
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Every document moves sequentially through four server-side stages streamed live to your browser.
        </p>
      </div>

      <div className="mt-10 grid grid-cols-1 gap-8 md:grid-cols-2 lg:grid-cols-4">
        {stages.map((item) => (
          <div key={item.step} className="border-t border-slate-200 pt-4">
            <span className="font-mono text-xs font-medium tabular-nums text-blue-600">
              {item.step}
            </span>
            <h3 className="mt-2 font-serif text-base font-semibold text-slate-900">
              {item.title}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              {item.detail}
            </p>
          </div>
        ))}
      </div>

      <div id="setup" className="mt-14 border-t border-slate-200 pt-10 grid grid-cols-1 gap-8 lg:grid-cols-2">
        <div>
          <h3 className="font-serif text-lg font-semibold text-slate-900">
            API endpoints &amp; temporary storage
          </h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            All AI calls run exclusively on the Node.js and Express backend using your server environment credentials. Compiled files are confined to an isolated temp directory with UUID tokens, path-traversal checks, and automatic deletion once downloaded.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 font-mono text-xs leading-relaxed text-slate-700">
          <p className="text-slate-400 mb-2">Local commands &amp; environment</p>
          <p>GEMINI_API_KEY=&quot;your_api_key&quot;</p>
          <p className="mt-2 text-slate-900">npm install</p>
          <p className="text-slate-900">npm run dev</p>
          <p className="text-slate-500 mt-2">
            Streams POST /api/documents/generate · POST /api/humanize · GET /api/documents/download/:token
          </p>
        </div>
      </div>
    </section>
  );
}
