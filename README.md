# Folio Editorial Studio

Full-stack web application that transforms a project idea into a humanized, publication-ready `.pdf` or `.docx` document with a formatted cover page and custom cover artwork.

## Folder Structure

```text
/
├── index.html                        # HTML entry point & Google Fonts (Fraunces, Plus Jakarta Sans, JetBrains Mono)
├── metadata.json                     # Application metadata & server-side Gemini capability declaration
├── package.json                      # Dependencies and npm scripts (dev, start, build, lint)
├── server.ts                         # Express entry point (port 3000, Vite dev middleware, static prod serving)
├── server/
│   ├── prompts/
│   │   └── humanizerPrompt.ts        # Humanizer v2.1.1 system prompt & deterministic text normalizer
│   ├── routes/
│   │   └── documents.ts              # SSE /api/documents/generate, /api/humanize, /api/documents/export, /api/documents/download/:token
│   ├── services/
│   │   ├── coverImage.ts             # SVG sanitization/rasterization & uploaded image validation via Sharp
│   │   ├── documentCompiler.ts       # Programmatic PDF (PDFKit) & DOCX (docx) compiler + UUID temp-file store & cleanup
│   │   └── gemini.ts                 # Shared @google/genai client with retry, error mapping, drafting, humanizing, & cover SVG
│   └── types/
│       └── document.ts               # Backend TypeScript interfaces
└── src/
    ├── App.tsx                       # Studio workspace, SSE stream reader, & blob download manager
    ├── index.css                     # Tailwind CSS v4 theme configuration
    ├── main.tsx                      # React root mount
    ├── types/
    │   └── document.ts               # Frontend TypeScript interfaces
    └── components/
        ├── ArchitectureGuide.tsx     # Pipeline & setup documentation section
        ├── DocumentPreview.tsx       # Cover Page, Manuscript, Humanizer Notes preview + dual-format export
        ├── PipelineProgress.tsx      # Real-time 4-stage pipeline stepper
        ├── ProjectForm.tsx           # Title, description, cover upload/auto toggle, & format selector
        └── TopNav.tsx                # 3-zone editorial navigation header
```

## Required Environment Variables

Create a `.env` file (or configure via **Settings > Secrets**):

```env
GEMINI_API_KEY="your_gemini_api_key"
PORT=3000
```

## Local Setup & Run Commands

```bash
# 1. Install dependencies
npm install

# 2. Run in development mode (Express + Vite HMR middleware on port 3000)
npm run dev

# 3. Typecheck and build for production
npm run lint
npm run build

# 4. Run production server
NODE_ENV=production npm start
```
