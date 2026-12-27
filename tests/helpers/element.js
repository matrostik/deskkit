// A minimal stand-in for a DOM element.
function element(dataset = {}, id = '') {
  const fine = Math.abs(Number(dataset.step)) === 1;
  const childSpan = { textContent: '' };
  return {
    id,
    dataset, value: '50', disabled: false, hidden: false, style: { setProperty() {} },
    attributes: {},
    classList: {
      items: new Set(),
      toggle(name, force) {
        if (force === undefined) {
          if (this.items.has(name)) this.items.delete(name);
          else this.items.add(name);
        } else if (force) this.items.add(name);
        else this.items.delete(name);
      },
      add(name) { this.items.add(name); },
      contains(name) { return (name === 'step-fine' && fine) || this.items.has(name); }
    },
    listeners: {}, children: [],
    addEventListener(name, callback) { this.listeners[name] = callback; },
    setAttribute(name, val) { this.attributes[name] = val; },
    focus() {},
    click() { if (this.listeners.click) return this.listeners.click(); },
    querySelector(sel) { return sel === 'span' ? childSpan : null; },
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); }
  };
}

module.exports = { element };
