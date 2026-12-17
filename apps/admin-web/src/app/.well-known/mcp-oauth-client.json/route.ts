/**
 * Client ID Metadata Document (SEP-991) para servidores MCP OAuth 2.1 que aceitam
 * URL pública como `client_id` sem registro dinâmico prévio.
 */
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

function publicOrigin(request: NextRequest): string {
  const proto = request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(/:$/, "");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host;
  return `${proto}://${host}`;
}

export async function GET(request: NextRequest): Promise<Response> {
  const origin = publicOrigin(request);
  const doc = {
    client_id: `${origin}/.well-known/mcp-oauth-client.json`,
    client_name: "Ecossistema Máxima IA",
    client_uri: origin,
    redirect_uris: [`${origin}/api/oauth/mcp/callback`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  return new Response(JSON.stringify(doc, null, 2), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}
