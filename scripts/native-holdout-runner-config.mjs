const DEFAULT_NATIVE_CANDIDATE_LIMIT = 6;

// Historical projection evidence only; not a current retrieval control.
export const assertNativeCandidateLimitEvidence = (candidateLimit, holdoutStatus) => {
  if (!Number.isSafeInteger(candidateLimit) || candidateLimit < 1 || candidateLimit > 20) {
    throw new Error('candidate-limit evidence must be an integer from 1 to 20');
  }
  if (holdoutStatus !== 'development_source_bound' && candidateLimit !== DEFAULT_NATIVE_CANDIDATE_LIMIT) {
    throw new Error('frozen release holdout evidence must use the default candidate limit of 6');
  }
};
