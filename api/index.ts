import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import { documentsRouter } from '../server/routes/documents.ts';
import { purgeExpiredTempFiles } from '../server/services/documentCompiler.ts';

purgeExpiredTempFiles();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, runtime: 'vercel' });
});

app.get('/health', (_req: Request, res: Response) => {
  res.json({ ok: true, runtime: 'vercel' });
});

app.use('/api', documentsRouter);
app.use('/', documentsRouter);

app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
    res.status(413).json({ error: 'Uploaded cover image is too large. Please keep uploads under 5 MB.' });
    return;
  }
  if (err instanceof SyntaxError && 'status' in err) {
    res.status(400).json({ error: 'Malformed JSON request body.' });
    return;
  }
  next(err);
});

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = err instanceof Error ? err.message : 'Internal server error';
  if (!res.headersSent) {
    res.status(500).json({ error: message });
  }
});

export default app;
