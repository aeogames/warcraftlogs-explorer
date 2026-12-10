import { GraphQLClient } from "graphql-request";

const TOKEN_URL = "https://www.warcraftlogs.com/oauth/token";
const API_URL = process.env.WCL_API_URL ?? "https://classic.warcraftlogs.com/api/v2/client";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

interface TokenResponse {
  access_token: string;
}

function isTokenResponse(value: unknown): value is TokenResponse {
  return typeof value === "object" && value !== null && "access_token" in value && typeof value.access_token === "string";
}

async function fetchToken(): Promise<string> {
  const id = requireEnv("WARCRAFT_LOGS_API_CLIENT_ID");
  const secret = requireEnv("WARCRAFT_LOGS_API_CLIENT_SECRET");
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new Error(`Token request failed: ${res.status} ${await res.text()}`);
  const body: unknown = await res.json();
  if (!isTokenResponse(body)) throw new Error("Unexpected token response shape");
  return body.access_token;
}

export async function createClient(): Promise<GraphQLClient> {
  const token = await fetchToken();
  return new GraphQLClient(API_URL, { headers: { Authorization: `Bearer ${token}` } });
}
