/** A request the site answered with an error, carrying its status and its message. */
export class ApiError extends Error {
  constructor(status, message, body = null) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/**
 * Calls one of the site's /api/v1 routes with the API key and answers with its JSON. A redirect is
 * refused rather than followed, so the key never reaches another host.
 */
export async function call(site, key, method, path, body, version) {
  let response;
  try {
    response = await fetch(new URL(path, site), {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        accept: "application/json",
        "user-agent": `skillcellar/${version}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw new ApiError(0, `Could not reach ${new URL(site).host}: ${error?.cause?.code ?? error?.name ?? "network error"}.`);
  }
  if (response.status >= 300 && response.status < 400) {
    throw new ApiError(response.status, `${new URL(site).host} answered with a redirect to ${response.headers.get("location") ?? "another address"}. Log in with --site set to the site's own address.`);
  }
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, typeof json?.error === "string" ? json.error : `${new URL(site).host} answered ${response.status}.`, json);
  }
  if (json === null) throw new ApiError(response.status, `${new URL(site).host} answered without JSON.`);
  return json;
}
