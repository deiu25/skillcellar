import { describe, expect, it } from "vitest";
import { findSecret, oddReferencesIn, placeholdersIn } from "../src/secrets.mjs";

describe("findSecret", () => {
  it("finds a key by its shape, with the line it is on", () => {
    expect(findSecret(`# Notes\n\nOPENAI_API_KEY=sk-proj-${"a".repeat(40)}\n`)).toEqual({ line: 3, kind: "an OpenAI or Anthropic key" });
    expect(findSecret(`token: ghp_${"A".repeat(36)}`)).toEqual({ line: 1, kind: "a GitHub token" });
    expect(findSecret(`aws AKIA${"B".repeat(16)} here`)).toEqual({ line: 1, kind: "an AWS access key" });
    expect(findSecret(`skc_${"c".repeat(64)}`)).toEqual({ line: 1, kind: "a SkillCellar API key" });
    expect(findSecret("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n")).toEqual({ line: 1, kind: "a private key" });
    expect(findSecret("-----BEGIN PGP PRIVATE KEY BLOCK-----")).toEqual({ line: 1, kind: "a private key" });
    expect(findSecret(`Bearer eyJ${"a".repeat(20)}.${"b".repeat(20)}.${"c".repeat(20)}`)).toEqual({ line: 1, kind: "a JSON Web Token" });
    expect(findSecret(`password = "${"q7".repeat(12)}"`)).toEqual({ line: 1, kind: "a key or password in an assignment" });
    expect(findSecret(`api_key: ${"z9".repeat(10)}`)).toEqual({ line: 1, kind: "a key or password in an assignment" });
    expect(findSecret(`whsec_${"W".repeat(32)}`)).toEqual({ line: 1, kind: "a Stripe key" });
    expect(findSecret(`re_${"r".repeat(24)}_x`)).toEqual({ line: 1, kind: "a Resend, Hugging Face or Groq key" });
  });

  it("finds the common spellings: a prefixed name, an export, a quoted JSON key, a password in an address, a bearer credential", () => {
    const assignment = { line: 1, kind: "a key or password in an assignment" };
    expect(findSecret(`STRIPE_API_KEY=sk9${"x".repeat(20)}`)).toEqual(assignment);
    expect(findSecret(`export RESEND_API_KEY="k1${"x".repeat(20)}"`)).toEqual(assignment);
    expect(findSecret(`DATABASE_PASSWORD=p4${"s".repeat(10)}`)).toEqual(assignment);
    expect(findSecret(`GITHUB_TOKEN=${"a1".repeat(20)}`)).toEqual(assignment);
    expect(findSecret(`AWS_SECRET_ACCESS_KEY=${"Q2".repeat(20)}`)).toEqual(assignment);
    expect(findSecret(`VERCEL_TOKEN=${"v3".repeat(12)}`)).toEqual(assignment);
    expect(findSecret(`{"apiKey": "${"k4".repeat(16)}"}`)).toEqual(assignment);
    expect(findSecret(`  "password": "${"p5".repeat(8)}",`)).toEqual(assignment);
    expect(findSecret("postgresql://ada:hunter2pass@db.example/app")).toEqual({ line: 1, kind: "a password in an address" });
    expect(findSecret("mongodb+srv://ada:pw@cluster.example/")).toEqual({ line: 1, kind: "a password in an address" });
    expect(findSecret(`Authorization: Bearer ${"t".repeat(32)}`)).toEqual({ line: 1, kind: "a bearer or basic credential" });
  });

  it("leaves placeholders, short values, prose, code and config references alone", () => {
    expect(findSecret("CONTEXT7_KEY=${CONTEXT7_KEY}\nAPI_KEY=<your key>\napi_key: your_api_key_here_goes\ntoken: $TOKEN\n")).toBeNull();
    expect(findSecret("The password is the one you chose at sign-up; the token expires.")).toBeNull();
    expect(findSecret("secret: changeme-1234567890123456\napi-key: example-key-00000000000000\n")).toBeNull();
    expect(findSecret("Run `npx skills add https://github.com/acme/skills` and read SKILL.md.")).toBeNull();
    expect(findSecret('const apiKey = process.env.API_KEY;\nconst token = request.headers.get("authorization");\npassword: config.db.password')).toBeNull();
    expect(findSecret("https://${USERNAME}:${PASSWORD}@mcp.vercel.com/mcp?token=${TOKEN}\nAuthorization: Bearer ${AUTHORIZATION}")).toBeNull();
    expect(findSecret("token = 1234")).toBeNull();
  });

  it("leaves an elided value, a call and a value that calls itself an example alone, as documentation writes them", () => {
    expect(findSecret('const API_KEY = "sk-proj-abc123...";')).toBeNull();
    expect(findSecret('export MATOMO_API_TOKEN="abc123...32hex"')).toBeNull();
    expect(findSecret("api_key: k1x9q7w3e5…")).toBeNull();
    expect(findSecret("WWW-Authenticate: Bearer resource_metadata=..., realm=api")).toBeNull();
    expect(findSecret('token = base64.b64encode(f"{username}:{password}".encode()).decode()')).toBeNull();
    expect(findSecret("secret = hashlib.sha256(data).hexdigest()")).toBeNull();
    expect(findSecret('"refresh_token": "last30days-audit-dummy", "expires_at": "2099-01-01T00:00:00Z",')).toBeNull();
    expect(findSecret('password: "Sample-Passw0rd"\nclient_secret: "fake1234567890"')).toBeNull();
    expect(findSecret("Authorization: Bearer EXAMPLE_TOKEN_1234567890")).toBeNull();
    expect(findSecret("Authorization: Bearer Dummy0123456789abcdefghijk")).toBeNull();
  });

  it("still finds a value next to an ellipsis, a bracket or a full stop, and a key of a known shape however it is written", () => {
    const assignment = { line: 1, kind: "a key or password in an assignment" };
    expect(findSecret(`token=${"q7".repeat(10)}.`)).toEqual(assignment);
    expect(findSecret(`api_key: ${"z9".repeat(10)} (rotated monthly)`)).toEqual(assignment);
    expect(findSecret(`password: ${"p5".repeat(8)} ... and the rest of the note`)).toEqual(assignment);
    expect(findSecret(`Authorization: Bearer ${"t".repeat(32)}.`)).toEqual({ line: 1, kind: "a bearer or basic credential" });
    expect(findSecret(`OPENAI_API_KEY=sk-proj-${"a".repeat(40)}...`)).toEqual({ line: 1, kind: "an OpenAI or Anthropic key" });
    // A generated password that holds a bracket, quoted or not, is no call; a word inside a longer one is no example.
    expect(findSecret("DB_PASSWORD=Ab12cdEf3456(x!9")).toEqual(assignment);
    expect(findSecret('password: "Tr0ub4dor3xyz(&3"')).toEqual(assignment);
    expect(findSecret("password=Fakeit2024Today")).toEqual(assignment);
  });

  it("reads a long line in one pass", () => {
    const start = performance.now();
    expect(findSecret(`${"password = ".repeat(50_000)}\n${"xyz ".repeat(100_000)}\n${"-".repeat(300_000)}\n${"a://b:".repeat(50_000)}`)).toBeNull();
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("placeholdersIn and oddReferencesIn", () => {
  it("lists each ${NAME} once, in order, and tells odd references apart", () => {
    expect(placeholdersIn('{"env":{"A":"${A_KEY}","B":"${B_KEY}"},"url":"https://x/${A_KEY}"}')).toEqual(["${A_KEY}", "${B_KEY}"]);
    expect(placeholdersIn("nothing here")).toEqual([]);
    expect(oddReferencesIn('{"headers":{"Authorization":"Bearer ${GITHUB_TOKEN:-x}"},"args":["$HOME/x","${OK_NAME}"]}')).toEqual(["${GITHUB_TOKEN:-x}", "$HOME"]);
    expect(oddReferencesIn('{"env":{"A":"${A_KEY}"}}')).toEqual([]);
  });
});
