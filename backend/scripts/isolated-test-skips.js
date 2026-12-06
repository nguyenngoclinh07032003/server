export const MISSING_APP_FIXTURE = 'không tìm thấy fixture appmobile/src/constants/data.js';

export function countMissingAppFixtureSkips(tap) {
  const skipped = tap.matchAll(/^\s*ok \d+[^\r\n]* # SKIP ([^\r\n]+)$/gm);
  return [...skipped].filter(([, reason]) => reason.trim() === MISSING_APP_FIXTURE).length;
}
