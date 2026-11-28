// A tiny helper that builds DOM nodes. It NEVER uses innerHTML: text is always added
// with textContent / text nodes, so a title like "<img onerror=...>" is shown as plain
// text and can never run as code (that attack is called XSS).
//
//   el('a', { href: '/x', class: 'link' }, ['Go ', el('strong', { text: 'now' })])
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue; // skip "off" values
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, ''); // boolean attributes: disabled, hidden, checked...
    else node.setAttribute(key, String(value));
  }
  append(node, children);
  return node;
}

// Add children: DOM nodes as they are, anything else as a text node.
export function append(parent, children) {
  for (const child of [children].flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(typeof child === 'object' && child.nodeType ? child : document.createTextNode(String(child)));
  }
}

// Remove everything inside a node.
export function clear(node) {
  node.replaceChildren();
}
