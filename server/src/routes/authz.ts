import express from 'express';
import { ctxOf, wrap, type Register } from '../app.js';
import { HttpError, kc, kjson } from '../kube.js';

interface Check {
  gvr: string;
  ns?: string;
  verb: string;
  subresource?: string;
}

const ttl = 30_000;
const cache = new Map<string, { expires: number; result: Promise<boolean> }>();

function parseCheck(value: unknown): Check {
  if (!value || typeof value !== 'object') throw new HttpError(400, 'Invalid permission check');
  const check = value as Record<string, unknown>;
  if (typeof check.gvr !== 'string' || !/^(?:[a-z0-9.-]+\/)?[a-z0-9]+\/[a-z0-9.-]+$/.test(check.gvr)) {
    throw new HttpError(400, 'Each check requires a valid gvr');
  }
  if (typeof check.verb !== 'string' || !/^[a-z]+$/.test(check.verb)) throw new HttpError(400, 'Invalid verb');
  if (check.ns !== undefined && typeof check.ns !== 'string') throw new HttpError(400, 'Invalid namespace');
  if (
    check.subresource !== undefined &&
    (typeof check.subresource !== 'string' || !/^[a-z0-9.-]+$/.test(check.subresource))
  ) {
    throw new HttpError(400, 'Invalid subresource');
  }
  return {
    gvr: check.gvr,
    verb: check.verb,
    ns: check.ns === 'all' ? undefined : (check.ns as string | undefined),
    subresource: check.subresource as string | undefined,
  };
}

function can(ctx: string | undefined, check: Check): Promise<boolean> {
  const context = kc(ctx).getCurrentContext();
  const key = JSON.stringify([context, check.gvr, check.ns || '', check.verb, check.subresource || '']);
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.result;
  for (const [cacheKey, entry] of cache) if (entry.expires <= now) cache.delete(cacheKey);
  const parts = check.gvr.split('/');
  const resource = parts.pop()!;
  const version = parts.pop()!;
  const result = kjson<{ status?: { allowed?: boolean } }>(ctx, {
    method: 'POST',
    path: '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews',
    contentType: 'application/json',
    body: JSON.stringify({
      apiVersion: 'authorization.k8s.io/v1',
      kind: 'SelfSubjectAccessReview',
      spec: {
        resourceAttributes: {
          group: parts.join('/'),
          version,
          resource,
          namespace: check.ns || undefined,
          verb: check.verb,
          subresource: check.subresource,
        },
      },
    }),
  }).then((review) => review.status?.allowed === true);
  cache.set(key, { expires: now + ttl, result });
  void result.catch(() => {
    if (cache.get(key)?.result === result) cache.delete(key);
  });
  return result;
}

/** POST an array of checks; response booleans have the same order as the input. */
const register: Register = (app) => {
  app.post(
    '/api/c/:ctx/can',
    express.json({ limit: '128kb' }),
    wrap(async (req, res) => {
      if (!Array.isArray(req.body) || req.body.length > 100)
        throw new HttpError(400, 'Expected at most 100 permission checks');
      const checks = req.body.map(parseCheck);
      res.json(await Promise.all(checks.map((check) => can(ctxOf(req), check))));
    }),
  );
};
export default register;
