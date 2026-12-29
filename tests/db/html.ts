import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// An async component inside the page is not rendered by renderToStaticMarkup, so it is awaited here.
export async function html(node: unknown): Promise<string> {
  return renderToStaticMarkup((await resolved(node)) as React.ReactElement);
}

async function resolved(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(resolved));
  if (!node || typeof node !== "object" || !("props" in node)) return node;
  const element = node as React.ReactElement<{ children?: unknown }> & { type: unknown };
  if (typeof element.type === "function" && element.type.constructor.name === "AsyncFunction") {
    return resolved(await (element.type as (props: unknown) => Promise<unknown>)(element.props));
  }
  if (!("children" in element.props)) return element;
  const children = await resolved(element.props.children);
  // Spread, because React wants keys in a list that it did not make itself.
  return createElement(element.type as string, { ...element.props, key: element.key }, ...(Array.isArray(children) ? children : [children]));
}
