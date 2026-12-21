const etch = require("@lumine-code/etch");
const $ = etch.dom;
const { ListGeometry } = require("lumine");

module.exports = class ListView {
  constructor({ items, heightForItem, itemComponent, className }) {
    this.items = items;
    this.heightForItem = heightForItem;
    this.itemComponent = itemComponent;
    this.className = className;
    this.previousScrollTop = 0;
    this.previousClientHeight = 0;
    this.rebuildItemOffsets();
    etch.initialize(this);
    this.scrollbarGeometry = null;
    this.scrollbarObservation = lumine.scrollbars.observe(this.element, (geometry) => {
      this.scrollbarGeometry = geometry;
    });

    this.bindResizeObserver();
    this.windowRegistration = lumine.views.addWindowParticipant(this.element, this);
    this.scrollHandler = () => this.updateViewport();
    this.element.addEventListener("scroll", this.scrollHandler);
  }

  didAttachToWindow() {
    if (this.destroyed) return;
    this.bindResizeObserver();
    etch.update(this);
  }

  bindResizeObserver() {
    const window = this.element.ownerDocument.defaultView;
    if (this.resizeWindow === window) return;
    this.resizeObserver?.disconnect();
    this.resizeWindow = window;
    const observer = new window.ResizeObserver(() => {
      if (!this.destroyed && this.resizeObserver === observer) etch.update(this);
    });
    this.resizeObserver = observer;
    observer.observe(this.element);
  }

  destroy() {
    if (this.destroyed) return this.destruction;
    this.destroyed = true;
    this.windowRegistration.dispose();
    this.scrollbarObservation.dispose();
    this.resizeObserver.disconnect();
    this.element.removeEventListener("scroll", this.scrollHandler);
    return (this.destruction = etch.destroy(this));
  }

  update({ items, heightForItem, itemComponent, className } = {}) {
    if (this.destroyed) return Promise.resolve();
    let geometryChanged = false;
    if (items) {
      this.items = items;
      geometryChanged = true;
    }
    if (heightForItem) {
      this.heightForItem = heightForItem;
      geometryChanged = true;
    }
    if (itemComponent) this.itemComponent = itemComponent;
    if (className) this.className = className;
    if (geometryChanged) this.rebuildItemOffsets();
    return etch.update(this);
  }

  rebuildItemOffsets() {
    this.itemOffsets = new Float64Array(this.items.length + 1);
    for (let i = 0; i < this.items.length; i++) {
      const itemHeight = this.heightForItem(this.items[i], i);
      this.itemOffsets[i + 1] =
        this.itemOffsets[i] + (Number.isFinite(itemHeight) && itemHeight > 0 ? itemHeight : 0);
    }
  }

  firstVisibleItemIndex(scrollTop) {
    return ListGeometry.indexAtOffset(this.itemOffsets, scrollTop);
  }

  safeViewportHeight() {
    const height = this.scrollbarGeometry?.viewportHeight ?? this.element.clientHeight;
    return Math.max(0, height - (this.scrollbarGeometry?.scrollEndInset || 0));
  }

  // Use the same path for a wheel frame, a thumb drag and keyboard reveals.
  // Etch normally defers DOM writes. A distant jump has to populate its
  // destination before the scroll offset is painted, in this very frame.
  updateViewport() {
    if (this.destroyed || !this.element.clientHeight) return;
    const { scrollTop, clientHeight } = this.element;
    if (
      this.start != null &&
      this.end != null &&
      (this.start === 0 || this.itemOffsets[this.start] <= scrollTop) &&
      (this.end === this.items.length || this.itemOffsets[this.end] >= scrollTop + clientHeight)
    )
      return;
    etch.updateSync(this);
  }

  render() {
    const children = [];
    const totalHeight = this.itemOffsets[this.itemOffsets.length - 1];

    if (this.element) {
      let { scrollTop, clientHeight } = this.element;
      if (clientHeight > 0) {
        this.previousScrollTop = scrollTop;
        this.previousClientHeight = clientHeight;
      } else {
        scrollTop = this.previousScrollTop;
        clientHeight = this.previousClientHeight;
      }

      // The old DOM may still have the previous result set's scroll range.
      scrollTop = Math.max(0, Math.min(scrollTop, totalHeight - clientHeight));
      const scrollBottom = scrollTop + clientHeight;
      const margin = this.items.length > 64 ? 6 : 0;
      this.start = Math.max(0, this.firstVisibleItemIndex(scrollTop) - margin);
      this.end = this.start;
      let remaining = margin;
      let i = this.start;
      for (; i < this.items.length; i++) {
        const item = this.items[i];
        const itemTopPosition = this.itemOffsets[i];
        const itemHeight = this.itemOffsets[i + 1] - itemTopPosition;
        children.push(
          $.div(
            {
              style: {
                position: "absolute",
                height: `${itemHeight}px`,
                width: "100%",
                top: `${itemTopPosition}px`,
              },
              key: item.row ?? i,
            },
            etch.dom(this.itemComponent, { item }),
          ),
        );

        this.end = i + 1;
        if (this.itemOffsets[i + 1] >= scrollBottom && remaining-- === 0) break;
      }
    }

    return $.div(
      {
        className: "results-view-container",
        style: {
          position: "relative",
          height: "100%",
          overflow: "auto",
        },
      },
      $.ol(
        {
          ref: "list",
          className: this.className,
          style: { height: `${totalHeight}px` },
        },
        children,
      ),
    );
  }
};
