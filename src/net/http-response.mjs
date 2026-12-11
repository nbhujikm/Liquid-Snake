export async function jsonResponse(response, endpoint, {local = false} = {}) {
  const prefix = local ? 'NET' : 'YouTube';
  if (!response.ok) {
    if (local && /\bapplication\/json\b|\+json\b/i.test(response.headers.get('content-type') ?? '')) {
      let payload;
      try { payload = await response.json(); } catch {}
      if (typeof payload?.error === 'string') throw Error(payload.error.slice(0, 300));
    }
    throw Error(`${prefix} ${endpoint}: HTTP ${response.status}`);
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!/\bapplication\/json\b|\+json\b/i.test(contentType))
    throw Error(`${prefix} ${endpoint}: expected JSON, received ${contentType || 'unknown content type'} (HTTP ${response.status})`);
  try { return await response.json(); }
  catch { throw Error(`${prefix} ${endpoint}: invalid JSON (HTTP ${response.status})`); }
}
