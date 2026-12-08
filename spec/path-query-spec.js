const path = require("node:path");
const { formatDirectories, parsePathQuery } = require("../lib/path-query");

describe("Project Find path field", () => {
  const first = path.resolve("first", "project");
  const second = path.resolve("second", "project");
  const roots = [first, second];

  it("escapes a list of folder names without changing the directories they refer to", () => {
    const formatted = formatDirectories([
      path.join(first, "{dir}, [other]"),
      path.join(second, "!literal"),
    ]);
    expect(formatted).toContain("\\{dir\\}\\, \\[other\\]");
    expect(formatted).toContain("\\!literal");
    expect(parsePathQuery(`${formatted}, !**/*.tmp`, roots)).toEqual({
      pathScopes: [
        { kind: "literal-directory", rootPath: first, relativePath: "{dir}, [other]" },
        { kind: "literal-directory", rootPath: second, relativePath: "!literal" },
      ],
      paths: ["!**/*.tmp"],
    });
  });

  it("keeps unmatched absolute directories distinct from an unrestricted search", () => {
    expect(
      parsePathQuery(`${formatDirectories([path.resolve("elsewhere")])}, !**/*.tmp`, roots),
    ).toEqual({ pathScopes: [], paths: ["!**/*.tmp"] });
    expect(parsePathQuery("src/**, !dist/**", roots)).toEqual({ paths: ["src/**", "!dist/**"] });
  });

  it("preserves root-anchored globs by themselves and alongside literal directories", () => {
    const glob = "/src/[ab].js";
    expect(parsePathQuery(glob, roots)).toEqual({ paths: [glob] });
    expect(parsePathQuery(formatDirectories([first]) + ", " + glob, roots)).toEqual({
      pathScopes: [{ kind: "literal-directory", rootPath: first, relativePath: "" }],
      paths: [glob],
    });
  });

  it("keeps native Windows path separators and escapes literal POSIX backslashes", () => {
    const relativePath = path.sep === "\\" ? path.join("new", "folder") : "back\\slash, ";
    const absolutePath = path.join(first, relativePath);
    const query = path.sep === "\\" ? absolutePath : formatDirectories([absolutePath]);
    expect(parsePathQuery(query, roots)).toEqual({
      pathScopes: [{ kind: "literal-directory", rootPath: first, relativePath }],
      paths: [],
    });
  });

  if (path.sep === "\\") {
    it("keeps a native Windows trailing separator before a comma separator", () => {
      expect(parsePathQuery(first + "\\, " + second, roots)).toEqual({
        pathScopes: [
          { kind: "literal-directory", rootPath: first, relativePath: "" },
          { kind: "literal-directory", rootPath: second, relativePath: "" },
        ],
        paths: [],
      });
    });
  }
});
