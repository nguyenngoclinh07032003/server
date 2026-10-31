import { logger, logContext } from '../utils/logger.js';

// Ghi log HTTP và ngăn cache; không log URL/query/body/header có thể chứa thông tin bí mật.
export function requestContext(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const started = performance.now();
  let completed = false;
  function finish(aborted = false) {
    if (completed) return;
    completed = true;
    const status = aborted ? 499 : res.statusCode;
    logger[status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info']('http.completed', {
      userId: req.auth?.account?.user_id, method: req.method,
      route: req.route ? req.baseUrl + req.route.path : '/unmatched', status,
      reason: aborted ? 'client_disconnected' : undefined,
      durationMs: Math.round(performance.now() - started),
    });
  }
  res.once('finish', () => finish());
  res.once('close', () => finish(!res.writableFinished));
  logContext.run({}, next);
}
