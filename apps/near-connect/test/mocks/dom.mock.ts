interface FakeElement {
    tagName: string;
    className: string;
    textContent: string;
    innerHTML: string;
    style: Record<string, string>;
    children: FakeElement[];
    append: (...nodes: FakeElement[]) => void;
    appendChild: (node: FakeElement) => void;
    querySelector: (selector: string) => FakeElement | null;
    replaceChildren: (...nodes: FakeElement[]) => void;
    addEventListener: (type: string, listener: () => void) => void;
    click: () => void;
}

/**
 * Builds an element that records what the wallet puts in it.
 * @param tagName The element's tag.
 * @returns The element.
 */
const createElement = (tagName: string): FakeElement => {
    const listeners: (() => void)[] = [];
    let markup = "";
    const element: FakeElement = {
        tagName,
        className: "",
        textContent: "",
        style: {},
        children: [],
        append: (...nodes) => void element.children.push(...nodes),
        appendChild: (node) => void element.children.push(node),
        // Markup is not parsed, so an element it declares by class exists once the wallet asks for it.
        querySelector: (selector) => {
            const className = selector.slice(1);
            if (!markup.includes(`class="${className}"`)) return null;
            const found = createElement("div");
            found.className = className;
            element.children.push(found);
            return found;
        },
        get innerHTML() {
            return markup;
        },
        set innerHTML(value: string) {
            markup = value;
            element.children = [];
        },
        replaceChildren: (...nodes) => void (element.children = nodes),
        addEventListener: (type, listener) => void (type === "click" && listeners.push(listener)),
        click: () => listeners.forEach((listener) => listener()),
    };
    return element;
};

/**
 * Replaces the sandbox's document with one whose only element is the root the wallet renders into.
 * @returns The root element.
 */
export const mockDocument = (): FakeElement => {
    const root = createElement("div");
    Object.assign(globalThis, { document: { getElementById: (id: string) => (id === "root" ? root : null), createElement } });
    return root;
};

/**
 * Lists the text the user sees under an element, in document order.
 * @param element The element to read.
 * @returns The tag and text of each element that holds text, styles aside.
 */
export const shownText = (element: FakeElement): [string, string][] => {
    const own: [string, string][] = element.textContent && element.tagName !== "style" ? [[element.tagName, element.textContent]] : [];
    return [...own, ...element.children.flatMap(shownText)];
};

/**
 * Finds the buttons under an element, in document order.
 * @param element The element to search.
 * @returns The buttons.
 */
export const buttons = (element: FakeElement): FakeElement[] => [
    ...(element.tagName === "button" ? [element] : []),
    ...element.children.flatMap(buttons),
];
