/** Isolation must be verified before a discussion branch can run on a daemon release. */
export function discussionVerified(version?: string) {
  return version === '0.170.0' || version === '0.178.0' || version === '0.179.0';
}
