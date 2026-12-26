const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { formatDirectories, parsePathQuery } = require("../../lib/path-query");

describe("Project Find path field", () => {
  const first = path.resolve("first", "project");
  const second = path.resolve("second", "project");
  const roots = [first, second];

  it("escapes a list of folder names without changing the directories they refer to", () => {
    const formatted = formatDirectories([
      path.join(first, "{dir}, [other]"),
      path.join(second, "!literal"),
    ]);
    assert.ok(formatted.includes("\\{dir\\}\\, \\[other\\]"));
    assert.ok(formatted.includes("\\!literal"));
    assert.deepEqual(parsePathQuery(`${formatted}, !**/*.tmp`, roots), {
      pathScopes: [
        { kind: "literal-directory", rootPath: first, relativePath: "{dir}, [other]" },
        { kind: "literal-directory", rootPath: second, relativePath: "!literal" },
      ],
      paths: ["!**/*.tmp"],
    });
  });

  it("keeps unmatched absolute directories distinct from an unrestricted search", () => {
    assert.deepEqual(
      parsePathQuery(`${formatDirectories([path.resolve("elsewhere")])}, !**/*.tmp`, roots),
      { pathScopes: [], paths: ["!**/*.tmp"] },
    );
    assert.deepEqual(parsePathQuery("src/**, !dist/**", roots), { paths: ["src/**", "!dist/**"] });
  });

  it("preserves root-anchored globs by themselves and alongside literal directories", () => {
    const glob = "/src/[ab].js";
    assert.deepEqual(parsePathQuery(glob, roots), { paths: [glob] });
    assert.deepEqual(parsePathQuery(formatDirectories([first]) + ", " + glob, roots), {
      pathScopes: [{ kind: "literal-directory", rootPath: first, relativePath: "" }],
      paths: [glob],
    });
  });

  it("keeps native Windows path separators and escapes literal POSIX backslashes", () => {
    const relativePath = path.sep === "\\" ? path.join("new", "folder") : "back\\slash, ";
    const absolutePath = path.join(first, relativePath);
    const query = path.sep === "\\" ? absolutePath : formatDirectories([absolutePath]);
    assert.deepEqual(parsePathQuery(query, roots), {
      pathScopes: [{ kind: "literal-directory", rootPath: first, relativePath }],
      paths: [],
    });
  });

  if (path.sep === "\\") {
    it("keeps a native Windows trailing separator before a comma separator", () => {
      assert.deepEqual(parsePathQuery(first + "\\, " + second, roots), {
        pathScopes: [
          { kind: "literal-directory", rootPath: first, relativePath: "" },
          { kind: "literal-directory", rootPath: second, relativePath: "" },
        ],
        paths: [],
      });
    });
  }
});
