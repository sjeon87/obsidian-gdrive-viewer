import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DocumentCache } from "../src/utils/cache.ts";
import { generatePkcePair, parseOAuthCallbackInput } from "../src/auth/pkce.ts";

describe("DocumentCache", () => {
  it("supports TTL expiration, LRU eviction, and prefix deletion", () => {
    const cache = new DocumentCache<string>(2);
    cache.set("file1:native", "doc1", 1000, 100);
    cache.set("file2:native", "doc2", 1000, 100);
    assert.equal(cache.get("file1:native", 200), "doc1");

    // file1 was just accessed, so file2 is evicted when file3 is inserted
    cache.set("file3:native", "doc3", 1000, 200);
    assert.equal(cache.get("file2:native", 250), undefined);
    assert.equal(cache.get("file1:native", 250), "doc1");
    assert.equal(cache.get("file3:native", 250), "doc3");

    // Expiration check
    assert.equal(cache.get("file1:native", 1200), undefined);

    cache.set("file9:native", "a", 5000, 1200);
    cache.set("file9:pdf", "b", 5000, 1200);
    cache.deleteByPrefix("file9:");
    assert.equal(cache.size, 0);
  });
});

describe("PKCE & OAuth callback parsing", () => {
  it("generates valid S256 PKCE verifier, challenge, and state", async () => {
    const pair = await generatePkcePair();
    assert.ok(pair.codeVerifier.length >= 43);
    assert.ok(pair.codeChallenge.length >= 43);
    assert.ok(pair.state.length >= 20);
    assert.notEqual(pair.codeVerifier, pair.codeChallenge);
    assert.ok(!/[+/=]/.test(pair.codeChallenge));
  });

  it("parses loopback URLs, obsidian:// callbacks, query strings, and raw codes", () => {
    assert.deepEqual(
      parseOAuthCallbackInput(
        "http://127.0.0.1:18539/callback?state=abc123&code=4%2F0AxyzCode999&scope=drive",
      ),
      { code: "4/0AxyzCode999", state: "abc123", error: undefined },
    );

    assert.deepEqual(
      parseOAuthCallbackInput(
        "obsidian://gdrive-viewer-oauth?code=4/0AMobileCode&state=st1",
      ),
      { code: "4/0AMobileCode", state: "st1", error: undefined },
    );

    assert.deepEqual(parseOAuthCallbackInput("4/0ARawAuthCode123456"), {
      code: "4/0ARawAuthCode123456",
    });

    assert.deepEqual(
      parseOAuthCallbackInput("http://127.0.0.1:18539/callback?error=access_denied"),
      { code: undefined, state: undefined, error: "access_denied" },
    );
  });
});
