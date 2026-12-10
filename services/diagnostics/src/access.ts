import { createRemoteJWKSet, jwtVerify } from "jose";

export async function isOperator(request: Request, env: Env) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (
    !token ||
    !env.ACCESS_AUDIENCE ||
    !env.ACCESS_OPERATOR_EMAIL ||
    !/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN)
  )
    return false;

  const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
  try {
    const { payload } = await jwtVerify(
      token,
      createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer), { timeoutDuration: 3_000 }),
      {
        issuer,
        audience: env.ACCESS_AUDIENCE,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "email"],
      },
    );
    return payload.email === env.ACCESS_OPERATOR_EMAIL;
  } catch {
    return false;
  }
}
