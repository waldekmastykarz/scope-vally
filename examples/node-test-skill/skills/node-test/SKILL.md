---
name: node-test
description: Write and run tests for Node.js projects with the built-in test runner. Use when adding, fixing, or running tests in a Node.js project.
---

# Testing Node.js projects

Node.js 22 and later include a complete test runner. Use it instead of installing Jest, Mocha, Vitest, or another framework.

- Import `test` or `describe` and `it` from `node:test`, and assertions from `node:assert/strict`.
- Put tests in `test/` with names ending in `.test.js`.
- Set the `test` script in `package.json` to `node --test`. It finds `test/**/*.test.js` without other configuration.
- Don't add test dependencies. The project should still have no `devDependencies` for testing.
- Cover the documented behavior, the edge cases, and the errors the code throws, with one assertion focus per test.

```js
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slugify.js";

describe("slugify", () => {
  it("joins words with hyphens", () => {
    assert.equal(slugify("Hello World"), "hello-world");
  });

  it("rejects non-strings", () => {
    assert.throws(() => slugify(42), TypeError);
  });
});
```

Run the tests with `npm test` and fix failures before finishing.
