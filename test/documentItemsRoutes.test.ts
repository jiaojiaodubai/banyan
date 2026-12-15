import { assert } from "chai";

describe("document item routes", function () {
  it("exposes only inspection and dialog-based repair", function () {
    const root = "/banyan/document-items";
    const routes = Object.keys(Zotero.Server.Endpoints).filter(
      (path) => path === root || path.startsWith(`${root}/`),
    );
    assert.sameMembers(routes, [root, `${root}/repair`]);
  });
});
