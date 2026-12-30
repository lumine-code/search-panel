const etch = require("@lumine-code/etch");
const $ = etch.dom;
const { ListGeometry, ListViewport } = require("lumine");

// Never turn the target of an ongoing press, a menu or keyboard focus
// into a different search result while scrolling.
function reusableKey(node) {
  if (typeof node?.props.key !== "symbol") return;
  const element = node.domNode;
  if (
    !element.matches(":active,:focus-within") &&
    !element.querySelector("[data-scroll-hover],[data-context-menu-hover]")
  )
    return node.props.key;
}

module.exports = class ListView {
  constructor({ items, heightForItem, presentItem, itemComponent, className, selectedIndex }) {
    this.items = items;
    this.heightForItem = heightForItem;
    this.presentItem = presentItem;
    this.selectedIndex = selectedIndex;
    this.itemComponent = itemComponent;
    this.className = className;
    this.previousScrollTop = 0;
    this.previousClientHeight = 0;
    // A results pane can open with a populated model before the row probes
    // have a size. Avoid a full pass producing only zero-height rows.
    if (heightForItem) this.rebuildItemOffsets();
    else this.itemOffsets = new Float64Array(1);
    etch.initialize(this);
    this.scrollbarGeometry = null;
    this.scrollbarObservation = lumine.scrollbars.observe(this.element, (geometry) => {
      this.scrollbarGeometry = geometry;
      if (geometry?.viewportWidth) this.lastScrollWidth = geometry.scrollWidth;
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
    this.releasePreviewLimit();
    this.resizeObserver?.disconnect();
    this.resizeWindow = window;
    const observer = new window.ResizeObserver(([entry]) => {
      if (this.destroyed || this.resizeObserver !== observer || !entry.contentRect.height) return;
      if (this.restoreTimer != null) this.restorePreviews();
      else this.updateViewport();
    });
    this.resizeObserver = observer;
    observer.observe(this.element);
  }

  destroy() {
    if (this.destroyed) return this.destruction;
    this.destroyed = true;
    this.releasePreviewLimit();
    this.windowRegistration.dispose();
    this.scrollbarObservation.dispose();
    this.resizeObserver.disconnect();
    this.element.removeEventListener("scroll", this.scrollHandler);
    this.rendered = null;
    this.lastRender = null;
    return (this.destruction = etch.destroy(this));
  }

  // Same-height replacements can share the offset array. Only mounted
  // slots need invalidation, including rows held behind a hidden tab.
  invalidateItems(start, end) {
    if (!this.rendered) return;
    for (let i = Math.max(start, this.start); i < Math.min(end, this.end); i++) {
      this.invalidated ??= new Set();
      this.invalidated.add(i);
    }
  }

  update({
    items,
    heightForItem,
    presentItem,
    itemComponent,
    className,
    selectedIndex = this.selectedIndex,
    anchor,
    hold = false,
  } = {}) {
    if (this.destroyed) return Promise.resolve();
    // Keep only the last committed projection while its replacement is
    // pending. The owner has already retired its selection and commands.
    if (this.element.inert !== hold) this.element.inert = hold;
    if (hold) {
      this.releasePreviewLimit();
      return Promise.resolve();
    }
    // The results view extends a published array only by appending. A splice,
    // sort or fold publishes a different array. The offsets record how much
    // of the array this view has actually measured.
    const measured = this.itemOffsets.length - 1;
    if (presentItem && presentItem !== this.presentItem) this.presentationChanged = true;
    this.selectedIndex = selectedIndex;
    const changedItems = items && items !== this.items;
    const remeasure = heightForItem && heightForItem !== this.heightForItem;
    if (changedItems || anchor) {
      this.anchor = anchor;
      this.previousOffsets = null;
    } else if (remeasure) this.previousOffsets ??= this.itemOffsets;
    const reset = changedItems || remeasure;
    if (reset || (itemComponent && itemComponent !== this.itemComponent)) {
      // Unlike ordinary keys, dense slots follow the physical row during
      // scrolling. On a structural change recover them by result identity.
      if (this.rendered) {
        this.denseKeys = new Map();
        for (const [index, node] of this.rendered.entries()) {
          if (typeof node.props.key === "symbol" && !this.invalidated?.has(this.start + index))
            this.denseKeys.set(this.items[this.start + index], node.props.key);
        }
      }
      this.rendered = null;
      this.invalidated = null;
    }
    if (!this.rendered) this.releasePreviewLimit();
    if (items) this.items = items;
    if (heightForItem) this.heightForItem = heightForItem;
    if (presentItem) this.presentItem = presentItem;
    if (itemComponent) this.itemComponent = itemComponent;
    if (className) this.className = className;
    if (!this.heightForItem) return Promise.resolve();
    if (reset || this.items.length < measured) this.rebuildItemOffsets();
    else if (items && this.items.length > measured) this.rebuildItemOffsets(measured);
    return etch.update(this);
  }

  rebuildItemOffsets(start = 0) {
    const size = this.items.length + 1;
    if (start === 0) {
      this.offsets = new Float64Array(size);
    } else if (this.offsets.length < size) {
      const offsets = new Float64Array(Math.max(size, this.offsets.length * 2));
      offsets.set(this.itemOffsets);
      this.offsets = offsets;
    }
    this.itemOffsets = this.offsets.subarray(0, size);
    for (let i = start; i < this.items.length; i++) {
      const itemHeight = this.heightForItem(this.items[i], i);
      this.itemOffsets[i + 1] =
        this.itemOffsets[i] + (Number.isFinite(itemHeight) && itemHeight > 0 ? itemHeight : 0);
    }
  }

  firstVisibleItemIndex(scrollTop) {
    return ListGeometry.indexAtOffset(this.itemOffsets, scrollTop);
  }

  getScrollTop() {
    if (this.anchor || !this.element.clientHeight) return this.previousScrollTop;
    return this.element.scrollTop;
  }

  setScrollTop(scrollTop) {
    this.previousOffsets = null;
    if (this.element.clientHeight) {
      this.anchor = null;
      this.element.scrollTop = scrollTop;
      this.element.dispatchEvent(new UIEvent("scroll"));
    } else {
      const top = Math.max(
        0,
        Math.min(scrollTop, this.itemOffsets.at(-1) - this.previousClientHeight),
      );
      const index = this.firstVisibleItemIndex(top);
      this.previousScrollTop = top;
      this.anchor = { index, inset: top - this.itemOffsets[index] };
    }
  }

  safeViewportHeight() {
    const height =
      this.scrollbarGeometry?.viewportHeight ||
      this.element.clientHeight ||
      this.previousClientHeight;
    return Math.max(0, height - (this.scrollbarGeometry?.scrollEndInset || 0));
  }

  // A fast vertical scan only needs the highlights that can be seen.
  // Restore all decorations at rest or before the first horizontal paint.
  releasePreviewLimit() {
    if (this.restoreTimer != null) {
      this.resizeWindow.clearTimeout(this.restoreTimer);
      this.presentationChanged = true;
    }
    this.restoreTimer = null;
    this.previewMetrics = null;
  }

  restorePreviews = () => {
    this.releasePreviewLimit();
    if (!this.destroyed && !this.element.inert) etch.updateSync(this);
  };

  deferOffscreenPreviews() {
    if (this.restoreTimer != null) this.resizeWindow.clearTimeout(this.restoreTimer);
    this.restoreTimer = this.resizeWindow.setTimeout(this.restorePreviews, 110);
  }

  // Use the same path for a wheel frame, a thumb drag and keyboard reveals.
  // Etch normally defers DOM writes. A distant jump has to populate its
  // destination before the scroll offset is painted, in this very frame.
  updateViewport() {
    if (this.destroyed) return;
    const { scrollTop, clientHeight } = this.element;
    if (!clientHeight) return;
    if (!this.anchor) this.previousScrollTop = scrollTop;
    this.previousClientHeight = clientHeight;
    if (this.restoreTimer != null) {
      if (this.element.scrollLeft !== 0) {
        // Preserve an explicit jump to the end even if font metrics changed.
        const port = this.element;
        const atEnd = port.scrollLeft + port.clientWidth >= port.scrollWidth - 1;
        this.restorePreviews();
        if (atEnd) port.scrollLeft = port.scrollWidth;
        return;
      }
      this.deferOffscreenPreviews();
    }
    const reserve = this.reserve ?? 0;
    if (
      !this.previousOffsets &&
      !this.anchor &&
      !this.deferred &&
      this.start != null &&
      this.end != null &&
      (this.start === 0 || this.itemOffsets[this.start + reserve] <= scrollTop) &&
      (this.end === this.itemOffsets.length - 1 ||
        this.itemOffsets[this.end - reserve] >= scrollTop + clientHeight)
    )
      return;
    this.scrolling = !this.deferred;
    try {
      etch.updateSync(this);
    } finally {
      this.scrolling = false;
    }
  }

  writeAfterUpdate() {
    if (!this.deferred && this.reservedWidth) {
      this.refs.list.style.removeProperty("content-visibility");
      this.refs.list.style.removeProperty("min-width");
      this.reservedWidth = false;
    }
    if (this.adjustedTop == null) return;
    this.element.scrollTop = this.adjustedTop;
    this.adjustedTop = null;
  }

  render() {
    const children = [];
    const count = this.itemOffsets.length - 1;
    const totalHeight = this.itemOffsets[count];

    if (this.element) {
      const height = this.element.clientHeight;
      const visible = height > 0;
      const clientHeight = height || this.previousClientHeight;
      let scrollTop = visible ? this.element.scrollTop : this.previousScrollTop;
      // Resolve both reordering and new row metrics before choosing the
      // mounted rows. A hidden port ignores writes, so keep its anchor until
      // the same render that can publish the new physical scroll position.
      const oldOffsets = this.previousOffsets;
      this.previousOffsets = null;
      if (!this.anchor && oldOffsets && scrollTop > 0) {
        const index = ListGeometry.indexAtOffset(oldOffsets, scrollTop);
        if (index < oldOffsets.length - 1)
          this.anchor = { index, inset: scrollTop - oldOffsets[index] };
      }
      if (this.anchor && this.anchor.index >= 0 && this.anchor.index < count && totalHeight) {
        const { index, inset, reveal } = this.anchor;
        const top = this.itemOffsets[index];
        const bottom = this.itemOffsets[index + 1];
        let target;
        if (reveal === "end") target = totalHeight;
        else if (reveal === "nearest")
          target = Math.max(bottom - this.safeViewportHeight(), Math.min(top, scrollTop));
        else target = Math.min(top + inset, bottom - 1);
        if (visible && target !== scrollTop) this.adjustedTop = Math.max(0, target);
        scrollTop = target;
      }
      if (visible && totalHeight) this.anchor = null;

      // The old DOM may still have the previous result set's scroll range.
      scrollTop = Math.max(0, Math.min(scrollTop, totalHeight - clientHeight));
      this.previousScrollTop = scrollTop;
      this.previousClientHeight = clientHeight;
      // Keep logical offsets current for later appends and navigation, but
      // never expand replacements into a previously mounted, hidden list.
      // Reobserve once: a same-frame return to the old size may otherwise
      // never deliver a resize. A cleared result still retires its rows.
      if (!visible && clientHeight && count) {
        if (!this.deferred) {
          this.deferred = true;
          // Don't lay out thousands of obsolete highlights on reveal. Keep
          // the previous extent until the new rows have been patched, or
          // Chromium will clamp a saved horizontal position to zero.
          if (this.lastScrollWidth) {
            this.refs.list.style.minWidth = this.lastScrollWidth + "px";
            this.refs.list.style.contentVisibility = "hidden";
            this.reservedWidth = true;
          }
          this.resizeObserver.unobserve(this.element);
          this.resizeObserver.observe(this.element);
        }
        return this.lastRender;
      }
      this.deferred = false;
      const scrollBottom = scrollTop + clientHeight;
      const first = this.firstVisibleItemIndex(scrollTop);
      const oldStart = this.start;
      const previous = this.rendered;
      const editing = previous?.length && this.renderedPresenter !== this.presentItem;
      this.renderedPresenter = this.presentItem;
      if (this.restoreTimer != null && this.element.scrollLeft) this.releasePreviewLimit();
      const retain = !this.presentationChanged;
      const oldSelection = this.renderedSelection;
      this.renderedSelection = this.selectedIndex;
      const minimum = count <= 64 ? 0 : this.itemComponent.canRecycle?.(this.items[first]) ? 1 : 6;
      const rowHeight = this.itemOffsets[first + 1] - this.itemOffsets[first];
      const { margin, reserve } = ListViewport.scrollMargins(
        this.element,
        clientHeight,
        rowHeight,
        minimum,
      );
      this.reserve = reserve;
      this.start = Math.max(0, first - margin);
      this.end = this.start;
      this.presentationChanged = false;
      this.rendered = children;

      // Moving overlapping rows through the DOM is more expensive than
      // rebinding their visible text when there are many hits on every line.
      // Keep ordinary overlaps keyed by row and leave held targets alone.
      const denseWindow = count > 64 && this.itemComponent.hasDensePreview?.(this.items[first]);
      const reuseSlots =
        this.scrolling &&
        retain &&
        previous &&
        (denseWindow || Math.abs(this.start - oldStart) * 2 >= previous.length);
      // A file heading may precede the dense matches. During replacement
      // input, limit only offscreen styling just as during vertical motion.
      const denseEdit =
        editing &&
        previous.some((_, i) => this.itemComponent.hasDensePreview?.(this.items[oldStart + i]));
      let previewMetrics = this.restoreTimer == null ? undefined : this.previewMetrics;
      if (((reuseSlots && denseWindow) || denseEdit) && !this.element.scrollLeft) {
        this.previewMetrics ??= this.itemComponent.previewMetrics?.(this.element);
        if (this.previewMetrics) {
          previewMetrics = this.previewMetrics;
          if (this.restoreTimer == null || editing) this.deferOffscreenPreviews();
        }
      }
      let remaining = margin;
      for (let i = this.start; i < count; i++) {
        const changed = this.invalidated?.has(i);
        const retained = changed ? null : previous?.[i - oldStart];
        const dense = this.itemComponent.canRecycle?.(this.items[i]);
        const rebind = !changed && reuseSlots && dense && (!retained || reusableKey(retained));
        // A draft or a transition back to full previews affects only matches.
        // Selection changes still update the old and new selected rows.
        const selected = this.selectedIndex === i;
        const keep = retain || this.itemComponent.hasDynamicPreview?.(this.items[i]) === false;
        if (keep && retained && !rebind && selected === (oldSelection === i)) {
          children.push(retained);
        } else {
          const item = this.presentItem
            ? this.presentItem(this.items[i], i, selected)
            : this.items[i];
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
                key: dense
                  ? ((rebind ? reusableKey(previous[i - this.start]) : retained?.props.key) ??
                    this.denseKeys?.get(this.items[i]) ??
                    Symbol())
                  : (item.row ?? i),
              },
              etch.dom(this.itemComponent, { item, previewMetrics }),
            ),
          );
        }
        this.end = i + 1;
        if (this.itemOffsets[i + 1] >= scrollBottom && remaining-- === 0) break;
      }
      this.denseKeys = null;
      this.invalidated = null;
    }

    return (this.lastRender = $.div(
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
    ));
  }
};
