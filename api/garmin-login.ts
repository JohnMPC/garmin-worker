export const config = { runtime: "edge" };

const cors = () => ({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...cors() },
  });
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors() });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let email: string, password: string;
  try { ({ email, password } = await req.json()); }
  catch { return json({ ok: false, error: "Invalid request" }, 400); }
  if (!email || !password) return json({ ok: false, error: "Email and password required" }, 400);

  const SSO = "https://sso.garmin.com";
  const CLIENT = "GarminConnect";
  const SERVICE = "https://connect.garmin.com/app";
  const hdrs = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9",
  };

  let cookieStr = "";
  try {
    const r1 = await fetch(
      `${SSO}/portal/sso/en-US/sign-in?clientId=${CLIENT}&service=${encodeURIComponent(SERVICE)}`,
      { headers: { ...hdrs, Accept: "text/html" }, redirect: "follow" }
    );
    if (!r1.ok) return json({ ok: false, error: `Garmin sign-in page unavailable (HTTP ${r1.status})` }, 502);
    cookieStr = r1.headers.getAll("set-cookie").map((v: string) => v.split(";")[0]).join("; ");
  } catch (e: unknown) {
    return json({ ok: false, error: `Could not reach Garmin sign-in: ${(e as Error).message}` }, 502);
  }

  if (!cookieStr) return json({ ok: false, error: "No session cookies from Garmin — login blocked" }, 502);

  const clientIp = req.headers.get("X-Client-IP");
  const loginRes = await fetch(
    `${SSO}/portal/api/login?clientId=${CLIENT}&locale=en-US&service=${encodeURIComponent(SERVICE)}`,
    {
      method: "POST",
      headers: {
        ...hdrs,
        "Content-Type": "application/json",
        Accept: "application/json, */*",
        Origin: SSO,
        Referer: `${SSO}/portal/sso/en-US/sign-in?clientId=${CLIENT}&service=${encodeURIComponent(SERVICE)}`,
        Cookie: cookieStr,
        ...(clientIp ? { "X-Forwarded-For": clientIp } : {}),
      },
      body: JSON.stringify({ username: email, password, rememberMe: true, captchaToken: "" }),
    }
  );

  if (loginRes.status === 429) return json({ ok: false, error: "Rate limited by Garmin — try again later" }, 429);

  let data: Record<string, unknown>;
  try { data = await loginRes.json(); }
  catch { return json({ ok: false, error: `Non-JSON response (HTTP ${loginRes.status})` }, 502); }

  const type = (data?.responseStatus as Record<string, unknown>)?.type;
  if (type === "SUCCESSFUL") return json({ ok: true, ticket: data.serviceTicketId, service: SERVICE });
  if (type === "MFA_REQUIRED") return json({ ok: false, mfa: true, error: "MFA required" });
  return json({ ok: false, error: type || `Login failed (HTTP ${loginRes.status})` }, 400);
}
