// The one shared copy of the error-code reader — previously duplicated in
// relay.ts, enroll.ts, and anon-policy.ts (three drifting copies of the same
// eight lines). Behavior is byte-identical to those copies.

/** Read the server's snake_case `error` field; fall back to an http_<status> code. */
/** The code, and the JSON object it came in (empty when the answer wasn't one). */
export async function readRefusal(res: Response): Promise<{ code: string; body: Readonly<Record<string, unknown>> }> {
  try {
    const body: unknown = await res.json();
    if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
      const { error } = body as { error?: unknown };
      return { code: typeof error === 'string' && error ? error : `http_${res.status}`, body: body as Record<string, unknown> };
    }
  } catch {
    // non-JSON body — fall through
  }
  return { code: `http_${res.status}`, body: {} };
}

export async function readErrorCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body?.error) return body.error;
  } catch {
    // non-JSON body — fall through
  }
  return `http_${res.status}`;
}
