import type { IncomingMessage, ServerResponse } from 'node:http';
import app from './index.ts';

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  app(req as never, res as never);
}
