const { describe, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const etch = require("@lumine-code/etch");
const ListView = require("../../lib/list-view");
const ResultsView = require("../../lib/results-view");
const $ = etch.dom;

class ItemView {
  constructor({ item }) {
    this.item = item;
    etch.initialize(this);
  }

  update({ item }) {
    this.item = item;
    return etch.update(this);
  }

  destroy() {
    return etch.destroy(this);
  }

  render() {
    return $.li({}, this.item.name);
  }
}

describe("ListView", () => {
  let listView;

  afterEach(async () => {
    if (listView) await listView.destroy();
  });

  it("uses cached offsets to render only the visible rows while scrolling", async (t) => {
    const items = [
      { name: "a", height: 10 },
      { name: "b", height: 20 },
      { name: "c", height: 30 },
      { name: "d", height: 40 },
    ];
    const heightForItem = t.mock.fn((item) => item.height);
    listView = new ListView({
      items,
      heightForItem,
      itemComponent: ItemView,
      className: "items",
    });
    Object.defineProperties(listView.element, {
      clientHeight: { value: 25 },
      scrollTop: { value: 10, writable: true },
    });
    globalThis.attachToDOM(listView.element);

    heightForItem.mock.resetCalls();
    listView.element.dispatchEvent(new UIEvent("scroll"));
    await etch.update(listView);

    assert.equal(heightForItem.mock.callCount(), 0);
    assert.deepEqual(
      Array.from(listView.refs.list.children, (element) => element.textContent),
      ["b", "c"],
    );
    assert.equal(listView.refs.list.style.height, "100px");
  });

  it("keeps overlapping rows and fills a distant wheel destination before paint", async (t) => {
    const items = Array.from({ length: 10000 }, (_, i) => ({ row: {}, name: String(i) }));
    listView = new ListView({
      items,
      heightForItem: (_, i) => (i % 2 ? 30 : 20),
      itemComponent: ItemView,
      className: "items",
    });
    const port = listView.element;
    port.style.cssText = "height:150px;overflow:auto";
    globalThis.attachToDOM(port);
    await etch.update(listView);
    const render = t.mock.method(listView, "render");
    const first = listView.refs.list.firstElementChild;
    port.scrollTop = 25;
    listView.updateViewport();
    assert.equal(render.mock.callCount(), 0);
    assert.equal(listView.refs.list.firstElementChild, first);
    port.scrollTop = 200000;
    listView.updateViewport();
    const rows = Array.from(listView.refs.list.children);
    assert.ok(rows.length < 30);
    assert.ok(rows.map((row) => row.textContent).includes("8000"));
    port.dispatchEvent(new Event("scroll"));
    assert.equal(render.mock.callCount(), 1);
    await listView.update({ items: items.slice(0, 10) });
    assert.equal(listView.refs.list.lastElementChild.textContent, "9");
  });

  it("rebuilds cached offsets when its items change", async (t) => {
    const heightForItem = t.mock.fn((item) => item.height);
    listView = new ListView({
      items: [{ name: "a", height: 10 }],
      heightForItem,
      itemComponent: ItemView,
      className: "items",
    });
    heightForItem.mock.resetCalls();

    await listView.update({
      items: [
        { name: "b", height: 20 },
        { name: "c", height: 30 },
      ],
      heightForItem,
      itemComponent: ItemView,
      className: "items",
    });

    assert.equal(heightForItem.mock.callCount(), 2);
    assert.equal(listView.refs.list.style.height, "50px");
  });

  it("reveals a bottom result above the horizontal overlay without changing row offsets", (t) => {
    listView = new ListView({
      items: [{ name: "last", height: 100 }],
      heightForItem: (item) => item.height,
      itemComponent: ItemView,
      className: "items",
    });
    listView.scrollbarGeometry = { viewportHeight: 100, scrollEndInset: 10 };
    const view = Object.create(ResultsView.prototype);
    Object.assign(view, {
      refs: { listView },
      selectedRowIndex: 0,
      positionOfSelectedResult: () => 80,
      getRowHeight: () => 20,
      selectedRow: () => ({}),
      getScrollTop: () => 0,
      setScrollTop: t.mock.fn(),
    });
    view.scrollToSelectedMatch();
    assert.ok(view.setScrollTop.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [10])));
    assert.equal(listView.refs.list.style.height, "100px");
    listView.scrollbarGeometry = { viewportHeight: 100, scrollEndInset: 0 };
    view.setScrollTop.mock.resetCalls();
    view.scrollToSelectedMatch();
    assert.equal(view.setScrollTop.mock.callCount(), 0);
  });
});
