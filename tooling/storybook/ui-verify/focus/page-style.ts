import type { ElementStyleSnapshot, RelativeSnapshot } from "./style-diff.ts";

/** Runs in the page: measures paint that depends on layout and the rendered ancestor chain. */
export const definePaintReader = () => {
  const computedStyleOf = (el: Element) =>
    (el.ownerDocument.defaultView ?? window).getComputedStyle(el);

  const composedParent = (el: Element): Element | null => {
    const root = el.getRootNode();
    const view = el.ownerDocument.defaultView ?? window;
    return (
      el.assignedSlot ??
      el.parentElement ??
      (root instanceof view.ShadowRoot
        ? root.host
        : (el.ownerDocument.defaultView?.frameElement ?? null))
    );
  };

  // CSS transforms do not apply to boxless elements, table columns, or ordinary HTML inline boxes.
  const takesTransform = (el: Element, display: string): boolean => {
    if (["contents", "table-column", "table-column-group"].includes(display)) {
      return false;
    }
    const view = el.ownerDocument.defaultView ?? window;
    return (
      display !== "inline" ||
      !(el instanceof view.HTMLElement) ||
      el.matches(
        "img, video, canvas, iframe, embed, object, input, audio, select, textarea, button",
      )
    );
  };

  const transformSuppressesPaint = (
    node: Element,
    { transform, scale, display }: CSSStyleDeclaration,
  ): boolean => {
    if (transform === "none" && scale === "none") {
      return false;
    }
    // A singular transform suppresses the entire subtree, including paint outside a zero-size box.
    const singular =
      scale.split(/\s+/).some((axis) => Number.parseFloat(axis) === 0) ||
      (transform !== "none" && Number.isNaN(new DOMMatrixReadOnly(transform).inverse().m11));
    return singular && takesTransform(node, display);
  };

  const hasPaintableTransform = (el: Element): boolean => {
    for (let node: Element | null = el; node; node = composedParent(node)) {
      if (transformSuppressesPaint(node, computedStyleOf(node))) {
        return false;
      }
    }
    return true;
  };

  // A decoration on an empty box has no text run to draw across.
  const hasTextRun = (el: Element): boolean => {
    const view = el.ownerDocument.defaultView ?? window;
    return Array.from(el.childNodes).some((node) => {
      if (node instanceof view.Element) {
        const style = computedStyleOf(node);
        // Decorations cross in-flow boxes, but stop at atomic inlines and out-of-flow children.
        return (
          !/^(inline-(block|flex|grid|table)|none|ruby-text)$/.test(style.display) &&
          style.position !== "absolute" &&
          style.position !== "fixed" &&
          style.cssFloat === "none" &&
          style.opacity !== "0" &&
          style.contentVisibility !== "hidden" &&
          !transformSuppressesPaint(node, style) &&
          hasTextRun(node)
        );
      }
      if (
        node.nodeType !== Node.TEXT_NODE ||
        !node.textContent?.trim() ||
        computedStyleOf(el).visibility !== "visible"
      ) {
        return false;
      }
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(node);
      const { width, height } = range.getBoundingClientRect();
      return width > 0 && height > 0;
    });
  };

  window.__meritPaintReader = { hasTextRun, hasPaintableTransform };
};

/** Runs in the page: installs how a snapshot reads the styles that can paint a focus cue. */
export const defineStyleReader = (): boolean => {
  const paint = window.__meritPaintReader;
  if (!paint) {
    return false;
  }

  const pickStyle = (style: CSSStyleDeclaration, pseudo: boolean): ElementStyleSnapshot => ({
    outlineStyle: style.outlineStyle,
    outlineWidth: style.outlineWidth,
    outlineColor: style.outlineColor,
    outlineOffset: style.outlineOffset,
    boxShadow: style.boxShadow,
    borderTopColor: style.borderTopColor,
    borderRightColor: style.borderRightColor,
    borderBottomColor: style.borderBottomColor,
    borderLeftColor: style.borderLeftColor,
    borderTopWidth: style.borderTopWidth,
    borderRightWidth: style.borderRightWidth,
    borderBottomWidth: style.borderBottomWidth,
    borderLeftWidth: style.borderLeftWidth,
    backgroundColor: style.backgroundColor,
    backgroundImage: style.backgroundImage,
    textDecorationLine: style.textDecorationLine,
    textDecorationThickness: style.textDecorationThickness,
    ...(pseudo ? { content: style.content, opacity: style.opacity } : {}),
  });

  const computedStyleOf = (el: Element, pseudo?: string) =>
    (el.ownerDocument.defaultView ?? window).getComputedStyle(el, pseudo);

  const styleOf = (el: Element, pseudo?: string): ElementStyleSnapshot =>
    pickStyle(computedStyleOf(el, pseudo), !!pseudo);

  const nodeIds = new WeakMap<Element, number>();
  let nextNodeId = 0;

  const isPainted = (el: Element): boolean =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true });

  const relativeOf = (el: Element): RelativeSnapshot => {
    let nodeId = nodeIds.get(el);
    if (nodeId === undefined) {
      nodeId = nextNodeId++;
      nodeIds.set(el, nodeId);
    }
    const { width, height } = el.getBoundingClientRect();
    const style = computedStyleOf(el);
    const painted = isPainted(el) && paint.hasPaintableTransform(el);
    return {
      nodeId,
      hasArea: width > 0 && height > 0,
      painted,
      style: pickStyle(style, false),
      decorationColor:
        painted && style.textDecorationLine !== "none" && paint.hasTextRun(el)
          ? style.textDecorationColor
          : undefined,
    };
  };

  window.__meritStyleReader = { styleOf, relativeOf, isPainted };
  delete window.__meritPaintReader;
  return true;
};
