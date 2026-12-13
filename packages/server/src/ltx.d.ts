// ltx ships no types; this declares only the part we use.
declare module 'ltx' {
  export interface Element {
    name: string;
    attrs: Record<string, string | undefined>;
    getName(): string;
    getChild(name: string): Element | undefined;
    getChildren(name: string): Element[];
    getChildText(name: string): string | null;
    text(): string;
    c(name: string, attrs?: Record<string, string>): Element;
    t(text: string): Element;
    up(): Element;
    cnode(child: Element): Element;
    toString(): string;
  }
  export function parse(xml: string): Element;
  export function createElement(name: string, attrs?: Record<string, string>): Element;
}
