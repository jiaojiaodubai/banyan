import { assert } from "chai";
import { applyZoteroUIProperties } from "../src/utils/uiProperties";

const XHTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

function cssVariable(element: Element, name: string): string {
  const view = element.ownerDocument?.defaultView;
  return (
    view?.getComputedStyle?.(element)?.getPropertyValue(name) ?? ""
  ).trim();
}

function xhtmlDiv(doc: Document): Element {
  return doc.createElementNS(XHTML_NAMESPACE, "div");
}

describe("dialog UI properties in the Zotero host", function () {
  it("matches a host-registered root for density and font size", function () {
    const doc = Zotero.getMainWindow?.()?.document ?? document;
    const mount = (doc.body as Element | null) ?? doc.documentElement;
    if (!mount) {
      assert.fail("no mounted Zotero document is available for the fixture");
    }

    const fixture = xhtmlDiv(doc);
    const reference = xhtmlDiv(doc);
    const managed = xhtmlDiv(doc);
    const referenceHeader = xhtmlDiv(doc);
    const managedHeader = xhtmlDiv(doc);
    reference.append(referenceHeader);
    managed.append(managedHeader);
    fixture.append(reference, managed);
    mount.append(fixture);

    try {
      // Zotero's selectItemsDialog registers its root directly before init.
      Zotero.UIProperties.registerRoot(reference);
      applyZoteroUIProperties(managed);

      for (const attribute of ["zoteroUIDensity", "zoteroFontSize"]) {
        const expected = reference.getAttribute(attribute);
        if (!expected) {
          assert.fail(`host reference does not set ${attribute}`);
        }
        assert.equal(managed.getAttribute(attribute), expected, attribute);
      }

      // The native item tree header inherits these variables from its root.
      for (const property of ["--zotero-ui-density", "--zotero-font-size"]) {
        const expected = cssVariable(referenceHeader, property);
        assert.isNotEmpty(expected, `host reference does not set ${property}`);
        assert.equal(cssVariable(managed, property), expected, property);
        assert.equal(cssVariable(managedHeader, property), expected, property);
      }
    } finally {
      fixture.remove();
    }
  });
});
