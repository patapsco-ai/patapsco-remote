/**
 * The platform's tunnel auth contract, in one pure function.
 *
 * Verified empirically against the BFF (see docs handoff
 * `remote-dev-unified-tunnels.md`):
 *   - the PAT authenticates the principal — `Authorization: Bearer`, plus the
 *     proxy-safe `X-PatapscoAI-Token` mirror (oauth2-proxy strips
 *     `Authorization` on skip-auth routes / replaces it with its own JWT under
 *     OIDC), and
 *   - the single-use OTP rides in the `?t=` query param, NOT as the bearer.
 *
 * OTP-as-bearer → 401 "insufficient permissions"; PAT-bearer with no `?t=` →
 * 401 "missing otp"; PAT + `?t=<otp>` gets past auth.
 */
export interface AuthorizedRequest {
  url: string;
  headers: Record<string, string>;
}

export function authorizeTunnel(baseUrl: string, otp: string, pat: string): AuthorizedRequest {
  const sep = baseUrl.includes('?') ? '&' : '?';
  return {
    url: `${baseUrl}${sep}t=${encodeURIComponent(otp)}`,
    headers: {
      Authorization: `Bearer ${pat}`,
      'X-PatapscoAI-Token': pat,
    },
  };
}
