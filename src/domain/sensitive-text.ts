const genericCredentialAssignmentPattern =
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|client[_-]?secret|secret)\b["']?\s*[:=]\s*(?:"([^"\r\n]{1,})"|'([^'\r\n]{1,})'|([A-Za-z0-9_./+=-]+)(?=[ \t]*(?:[,;}\]#'"]|[\r\n]|$)))/giu;

const awsSecretKeyPattern =
  /\baws_secret_access_key\b["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})["']?(?=\s*(?:[,;}\]#'"]|$))/iu;

// A bare assignment can contain a short or alphabetic password. Do not
// treat length or entropy as evidence of safety. Retain the narrow exception
// for explicit code declarations that assign a qualified member reference.
const credentialLikeValues = (text: string): boolean =>
  [...text.matchAll(genericCredentialAssignmentPattern)].some((match) => {
    const [, doubleQuoted, singleQuoted, bareValue] = match;
    if (doubleQuoted !== undefined || singleQuoted !== undefined) return true;

    const value = bareValue ?? '';
    const declaration = /\b(?:const|let|var)\s+$/u.test(text.slice(0, match.index));
    const memberReference = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/u.test(value);
    return !(declaration && memberReference);
  });

const patterns: readonly RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/u,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat)_[A-Za-z0-9_-]{16,}\b/u,
  /\bxox[baprs]-[A-Za-z0-9_-]{16,}\b/u,
  // Bound provider-key candidates so arbitrary opaque payloads are not one huge token.
  /\bsk-[A-Za-z0-9_-]{16,512}(?![A-Za-z0-9_-])/u,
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
