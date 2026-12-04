const genericCredentialAssignmentPattern =
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|client[_-]?secret|secret)\b["']?\s*[:=]\s*(?:"([^"\r\n]{6,})"|'([^'\r\n]{6,})'|([A-Za-z0-9_./+=-]{6,})(?=\s*(?:[,;}\]#'"]|$)))/giu;

const awsSecretKeyPattern =
  /\baws_secret_access_key\b["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})["']?(?=\s*(?:[,;}\]#'"]|$))/iu;

// Generic assignments require a literal or credential-shaped scalar; identifiers
// and code expressions alone do not prove that a retrieved value is a secret.
const credentialLikeValues = (text: string): boolean =>
  [...text.matchAll(genericCredentialAssignmentPattern)].some(([, doubleQuoted, singleQuoted, bareValue]) => {
    const quotedValue = doubleQuoted ?? singleQuoted;
    if (quotedValue !== undefined) return true;

    const value = bareValue ?? '';
    return /[0-9/+=_-]/u.test(value) || value.length >= 32;
  });

const patterns: readonly RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/u,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat)_[A-Za-z0-9_-]{16,}\b/u,
  /\bxox[baprs]-[A-Za-z0-9_-]{16,}\b/u,
  /\bsk-[A-Za-z0-9_-]{16,}\b/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  awsSecretKeyPattern,
  /\b(?:authorization\s*:\s*)?bearer\s+[A-Za-z0-9_.-]{20,}\b/iu,
];

/**
 * Conservative outbound-query guard. It is intentionally biased toward
 * fail-closed false positives: project-document retrieval can be retried with
 * a redacted query, while leaked credentials cannot be recalled.
 */
export const containsLikelySecret = (text: string): boolean => {
  const hasSecret = (value: string): boolean =>
    patterns.some((pattern) => pattern.test(value)) || credentialLikeValues(value);
  // Tool results and structured requests often contain escaped JSON quotes.
  // Inspect the equivalent delimiter view too; do not mutate the actual request.
  return hasSecret(text) || hasSecret(text.replace(/\\+(["'])/gu, '$1'));
};
