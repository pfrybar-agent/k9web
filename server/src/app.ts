// Shared server plumbing: route registry types and helpers.
import type { Express, Request, Response, NextFunction } from 'express';
import type { WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import { HttpError } from './kube.js';

/** WebSocket handler; `url` has the parsed query (?ctx=...&ns=...). */
export type WsHandler = (ws: WebSocket, req: IncomingMessage, url: URL) => void | Promise<void>;

/** Exact-pathname WebSocket routes, e.g. wsRoutes['/ws/logs'] = handler. */
export const wsRoutes: Record<string, WsHandler> = {};

export type Register = (app: Express) => void;

/** Wrap an async express handler so thrown errors become JSON {error} responses. */
export const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (!res.headersSent) res.status(status).json({ error: e?.message ?? String(e) });
      else next(e);
    });

/** Context name from route param; "_" means kubeconfig default. */
export const ctxOf = (req: Request): string | undefined => {
  const c = String(req.params.ctx ?? '_');
  return c === '_' ? undefined : c;
};
