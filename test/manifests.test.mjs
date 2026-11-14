import { describe, expect, it } from "vitest";
import { dependencyNames, manifestEcosystem, normalizeName } from "../src/manifests.mjs";

const names = (file, text) => dependencyNames(manifestEcosystem(file), file, text).map((name) => normalizeName(manifestEcosystem(file), name));

describe("manifestEcosystem", () => {
  it("knows each manifest by its file name, and nothing else", () => {
    expect(["package.json", "composer.json", "requirements.txt", "requirements-dev.txt", "pyproject.toml", "Pipfile", "go.mod", "Cargo.toml", "Gemfile", "pubspec.yaml"].map(manifestEcosystem)).toEqual([
      "npm",
      "composer",
      "pypi",
      "pypi",
      "pypi",
      "pypi",
      "go",
      "cargo",
      "gem",
      "pub",
    ]);
    for (const other of ["package-lock.json", "Gemfile.lock", "Cargo.lock", "poetry.lock", ".env", "requirements.md", "go.sum", "base.txt", "notes.txt"]) expect(manifestEcosystem(other)).toBeNull();
    // pip's other names for a requirements file.
    expect(manifestEcosystem("dev-requirements.txt")).toBe("pypi");
    expect(manifestEcosystem("base.txt", "requirements")).toBe("pypi");
  });
});

describe("dependencyNames", () => {
  it("reads package.json's four lists, an npm: alias's real name too, and nothing from overrides", () => {
    const text = `﻿${JSON.stringify({
      name: "app",
      dependencies: { next: "16.0.0", "@neondatabase/serverless": "^1", alias: "npm:@scope/real@1.2.3", other: "npm:plain@2", local: "workspace:*" },
      devDependencies: { TypeScript: "5" },
      optionalDependencies: { fsevents: "2" },
      peerDependencies: { react: "19" },
      overrides: { lodash: "4" },
      resolutions: { minimist: "1" },
    })}`;
    expect(names("package.json", text)).toEqual(["next", "@neondatabase/serverless", "alias", "@scope/real", "other", "plain", "local", "typescript", "fsevents", "react"]);
  });

  it("reads composer.json's packages, never PHP itself or its extensions", () => {
    expect(names("composer.json", JSON.stringify({ require: { php: "^8.2", "ext-json": "*", "lib-curl": "*", "Laravel/Framework": "^11" }, "require-dev": { "pestphp/pest": "^3" } }))).toEqual([
      "laravel/framework",
      "pestphp/pest",
    ]);
  });

  it("reads requirements lines as pip does: comments, options, continuations, extras, markers and URLs", () => {
    const text = [
      "# a comment",
      "Django>=5.0  # the web framework",
      "psycopg2_binary==2.9.9",
      "fastapi[standard] ; python_version >= '3.10'",
      "requests @ https://example.com/requests.whl",
      "-r other.txt",
      "--index-url https://example.com/simple",
      "-e git+https://example.com/x#egg=x",
      "git+https://example.com/y",
      "uvicorn \\",
      "  ==0.30",
      "./local-package",
      "Zope.Interface~=6",
    ].join("\n");
    expect(names("requirements.txt", text)).toEqual(["django", "psycopg2-binary", "fastapi", "requests", "uvicorn", "zope-interface"]);
  });

  it("reads pyproject.toml's PEP 621 lists, dependency groups, uv's and Poetry's, but no include-group or python itself", () => {
    const text = `
[project]
name = "app"
dependencies = [
  "FastAPI>=0.110",  # web
  'pydantic[email]',
]

[project.optional-dependencies]
db = ["asyncpg"]

[dependency-groups]
test = ["pytest>=8", { include-group = "lint" }]

[tool.uv]
dev-dependencies = ["ruff"]

[tool.poetry.dependencies]
python = "^3.12"
anthropic = { version = "^0.40", extras = ["vertex"] }

[tool.poetry.group.docs.dependencies]
"mkdocs" = "*"

[tool.ruff]
line-length = 100
`;
    expect(names("pyproject.toml", text)).toEqual(["fastapi", "pydantic", "asyncpg", "pytest", "ruff", "anthropic", "mkdocs"]);
  });

  it("reads a Pipfile's packages", () => {
    expect(names("Pipfile", '[[source]]\nurl = "https://pypi.org/simple"\n\n[packages]\nflask = "*"\n\n[dev-packages]\npytest = "*"\n\n[requires]\npython_version = "3.12"\n')).toEqual(["flask", "pytest"]);
  });

  it("reads go.mod's direct requirements, without a major version's suffix", () => {
    const text = `module example.com/app

go 1.23

require github.com/jackc/pgx/v5 v5.7.1

require (
	github.com/stripe/stripe-go/v82 v82.0.0
	"github.com/lib/pq" v1.10.9
	golang.org/x/text v0.20.0 // indirect
)

replace github.com/lib/pq => ../pq
`;
    expect(names("go.mod", text)).toEqual(["github.com/jackc/pgx", "github.com/stripe/stripe-go", "github.com/lib/pq"]);
  });

  it("reads Cargo.toml's dependency tables, a renamed crate's real name too, and _ as -", () => {
    const text = `[package]
name = "app"

[dependencies]
tokio_postgres = "0.7"
db = { package = "rusqlite", version = "0.32" }
serde.workspace = true

[target.'cfg(unix)'.dev-dependencies]
nix = "0.29"

[dependencies.aws-config]
version = "1"

[build-dependencies]
cc = "1"
`;
    expect(names("Cargo.toml", text)).toEqual(["tokio-postgres", "db", "rusqlite", "serde", "nix", "aws-config", "cc"]);
  });

  it("reads a Gemfile's gems and pubspec.yaml's packages", () => {
    expect(names("Gemfile", 'source "https://rubygems.org"\ngem "rails", "~> 8.0"\n  gem \'Devise\'\n# gem "old"\ngem("pg")\n')).toEqual(["rails", "devise", "pg"]);
    expect(names("pubspec.yaml", "name: app\ndependencies:\n  flutter:\n    sdk: flutter\n  supabase_flutter: ^2.0.0\n  # comment\ndev_dependencies:\n  flutter_test:\n    sdk: flutter\nflutter:\n  uses-material-design: true\n")).toEqual([
      "flutter",
      "supabase_flutter",
      "flutter_test",
    ]);
  });

  it("reads a hostile file of long lines in linear time, skipping them", () => {
    const started = Date.now();
    const long = `gem${" ".repeat(400_000)}x\n${"a".repeat(400_000)}==1\n`;
    expect(names("Gemfile", `${long}gem "rails"\n`)).toEqual(["rails"]);
    expect(names("requirements.txt", `${long}django\n`)).toEqual(["django"]);
    expect(names("go.mod", `require ${" ".repeat(400_000)}\nrequire github.com/lib/pq v1\n`)).toEqual(["github.com/lib/pq"]);
    expect(names("pyproject.toml", `[project]\ndependencies = ["${"[".repeat(400_000)}", "fastapi"]\n`)).toEqual([]);
    // An array left open runs to the end of the file in one pass, not one pass per line.
    expect(names("pyproject.toml", `[project]\ndependencies = [\n${'"x",\n'.repeat(150_000)}`)).toHaveLength(150_000);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("answers nothing for a file it cannot read, rather than throwing", () => {
    expect(names("package.json", "{ not json")).toEqual([]);
    expect(names("package.json", "null")).toEqual([]);
    expect(names("composer.json", "[]")).toEqual([]);
    expect(names("pyproject.toml", "dependencies = [ unclosed")).toEqual([]);
  });
});
