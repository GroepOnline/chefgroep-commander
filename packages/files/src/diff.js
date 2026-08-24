/**
 * Full-file unified-ish diff. Good enough for dry-run review without a diff library.
 */
export function textDiff(filePath, before, after) {
  if (before === after) {
    return { changed: false, diff: '' };
  }
  const a = String(before ?? '').split('\n');
  const b = String(after ?? '').split('\n');
  const lines = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${a.length} +1,${b.length} @@`,
  ];
  for (const line of a) lines.push(`-${line}`);
  for (const line of b) lines.push(`+${line}`);
  return { changed: true, diff: lines.join('\n') };
}
